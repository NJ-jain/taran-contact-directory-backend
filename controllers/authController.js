const User = require('../models/userModel');
const Member = require('../models/memberModel');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { sendOTPEmail, sendWelcomeEmail } = require('../config/emailConfig');
const PhoneOtp = require('../models/phoneOtpModel');
const { Admin } = require('../models/adminModel');
const { signAdminToken, publicAdmin } = require('../utils/adminToken');
const { sendWhatsAppOTP } = require('../utils/whatsappService');
const { sendSmsOtp } = require('../utils/smsService');

const JWT_EXPIRATION = '24h';
const MAX_OTP_ATTEMPTS = 5;
const isDevelopment = () => process.env.NODE_ENV === 'development';
const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';
const hashOtp = (otp) => crypto.createHash('sha256').update(String(otp)).digest('hex');
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const authController = {
  // Register a new user  
  register: async (req, res) => {
    try {
      const { email, password, category, aboutUs } = req.body;

      if (!isNonEmptyString(email) || typeof password !== 'string' || !password) {
        return res.status(400).json({ success: false, message: 'Email and password are required' });
      }

      if (password.length < 8) {
        return res.status(400).json({ success: false, message: 'Password must be at least 8 characters long' });
      }

      // Check if user already exists
      const normalizedEmail = email.toLowerCase().trim();
      if (await User.exists({ email: normalizedEmail })) {
        return res.status(400).json({ success: false, message: 'User already exists with this email' });
      }

      // Hash the password with 12 rounds and create new user
      const hashedPassword = await bcrypt.hash(password, 12);
      const newUser = new User({
        email: normalizedEmail,
        password: hashedPassword,
        category: typeof category === 'string' ? category : '',
        aboutUs: typeof aboutUs === 'string' ? aboutUs : '',
        membersArray: [],
      });

      const savedUser = await newUser.save();

      if (!process.env.JWT_SECRET) {
        console.error('CRITICAL: JWT_SECRET environment variable is missing!');
        return res.status(500).json({ success: false, message: 'Server configuration error' });
      }

      const token = jwt.sign({ userId: savedUser._id }, process.env.JWT_SECRET, { expiresIn: JWT_EXPIRATION });

      // Send welcome email (safe, no cleartext password)
      try {
        await sendWelcomeEmail(normalizedEmail);
      } catch (emailError) {
        console.error('Error sending welcome email:', emailError.message);
        // Do not fail registration if email provider has an issue
      }

      res.status(201).json({
        success: true,
        message: 'User registered successfully',
        token,
        user: {
          id: savedUser._id,
          email: savedUser.email,
          category: savedUser.category
        }
      });

    } catch (error) {
      console.error('Registration error:', error);
      res.status(500).json({ success: false, message: 'Error registering user' });
    }
  },

  // Login user
  login: async (req, res) => {
    try {
      const { email, password } = req.body;

      if (!isNonEmptyString(email) || typeof password !== 'string' || !password) {
        return res.status(400).json({ success: false, message: 'Email and password are required' });
      }

      const normalizedEmail = email.toLowerCase().trim();

      // One sign-in for everyone: admins are checked first, then family accounts.
      const admin = await Admin.findOne({ email: normalizedEmail });
      if (admin && (await bcrypt.compare(password, admin.password))) {
        const adminToken = signAdminToken(admin);
        if (!adminToken) {
          return res.status(500).json({ success: false, message: 'Server configuration error' });
        }
        return res.status(200).json({
          success: true,
          message: 'Login successful',
          role: 'admin',
          token: adminToken,
          admin: publicAdmin(admin)
        });
      }

      const user = await User.findOne({ email: normalizedEmail });
      if (!user || !(await bcrypt.compare(password, user.password))) {
        return res.status(401).json({ success: false, message: 'Invalid email or password' });
      }

      if (!process.env.JWT_SECRET) {
        console.error('CRITICAL: JWT_SECRET environment variable is missing!');
        return res.status(500).json({ success: false, message: 'Server configuration error' });
      }

      const token = jwt.sign({ userId: user._id }, process.env.JWT_SECRET, { expiresIn: JWT_EXPIRATION });

      res.status(200).json({
        success: true,
        message: 'Login successful',
        role: 'user',
        token,
        user: {
          id: user._id,
          email: user.email,
          category: user.category
        }
      });

    } catch (error) {
      console.error('Login error:', error);
      res.status(500).json({ success: false, message: 'Error logging in' });
    }
  },

  // Forgot password - Send cryptographically secure OTP
  forgotPassword: async (req, res) => {
    try {
      const { email } = req.body;
      if (!isNonEmptyString(email)) {
        return res.status(400).json({ success: false, message: 'Email is required' });
      }

      const normalizedEmail = email.toLowerCase().trim();
      const user = await User.findOne({ email: normalizedEmail });
      if (!user) {
        // Return a generic success to prevent email enumeration
        return res.status(200).json({ 
          success: true, 
          message: 'If an account exists with this email, an OTP has been sent.' 
        });
      }

      // Generate cryptographically secure 6-digit OTP
      const otp = crypto.randomInt(100000, 1000000).toString();
      const otpExpires = Date.now() + 10 * 60 * 1000; // 10 minutes

      user.otp = otp;
      user.otpExpires = otpExpires;
      user.otpAttempts = 0;
      await user.save();

      // Send real OTP email via Nodemailer
      await sendOTPEmail(normalizedEmail, otp, true);

      return res.status(200).json({
        success: true,
        message: 'OTP sent successfully. Please check your email inbox to verify and reset your password.'
      });

    } catch (error) {
      console.error('Forgot password error:', error);
      // Do not expose mail-provider details to the client
      return res.status(500).json({
        success: false,
        message: 'Unable to send the verification email right now. Please try again later.'
      });
    }
  },

  // Send OTP (general purpose). Response never reveals whether the email is registered.
  sendOTP: async (req, res) => {
    try {
      const { email } = req.body;
      if (!isNonEmptyString(email)) {
        return res.status(400).json({ success: false, message: 'Email is required' });
      }

      const genericOk = { success: true, message: 'If an account exists with this email, an OTP has been sent.' };
      const normalizedEmail = email.toLowerCase().trim();
      const user = await User.findOne({ email: normalizedEmail });
      if (!user) {
        return res.status(200).json(genericOk);
      }

      const otp = crypto.randomInt(100000, 1000000).toString();
      user.otp = otp;
      user.otpExpires = Date.now() + 10 * 60 * 1000; // 10 minutes
      user.otpAttempts = 0;
      await user.save();

      let emailSent = false;
      try {
        await sendOTPEmail(normalizedEmail, otp, false);
        emailSent = true;
      } catch (err) {
        console.error('OTP email dispatch failed:', err.message);
      }

      // Only ever reveal the OTP when NODE_ENV is explicitly "development"
      if (!emailSent && isDevelopment()) {
        console.log(`[DEV] OTP for ${normalizedEmail}: ${otp}`);
        return res.status(200).json({ ...genericOk, devOtp: otp });
      }

      if (!emailSent) {
        return res.status(500).json({ success: false, message: 'Unable to deliver OTP email.' });
      }

      return res.status(200).json(genericOk);
    } catch (error) {
      console.error('Send OTP error:', error);
      return res.status(500).json({ success: false, message: 'Error sending OTP' });
    }
  },

  // Verify OTP and reset password (max 5 wrong attempts per OTP)
  verifyOTP: async (req, res) => {
    try {
      const { email, otp, newPassword } = req.body;

      if (!isNonEmptyString(email) || !isNonEmptyString(String(otp ?? ''))) {
        return res.status(400).json({ success: false, message: 'Email and OTP are required' });
      }

      const invalid = () => res.status(400).json({ success: false, message: 'Invalid or expired OTP' });
      const normalizedEmail = email.toLowerCase().trim();
      const user = await User.findOne({ email: normalizedEmail });

      if (!user || !user.otp || !user.otpExpires || user.otpExpires.getTime() < Date.now()) {
        return invalid();
      }

      if ((user.otpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
        user.otp = undefined;
        user.otpExpires = undefined;
        await user.save();
        return res.status(429).json({ success: false, message: 'Too many incorrect attempts. Please request a new OTP.' });
      }

      if (!safeEqual(String(otp).trim(), user.otp)) {
        user.otpAttempts = (user.otpAttempts || 0) + 1;
        await user.save();
        return invalid();
      }

      if (newPassword !== undefined && newPassword !== null && newPassword !== '') {
        if (typeof newPassword !== 'string' || newPassword.length < 8) {
          return res.status(400).json({ success: false, message: 'New password must be at least 8 characters long' });
        }

        user.password = await bcrypt.hash(newPassword, 12);
        user.otp = undefined;
        user.otpExpires = undefined;
        user.otpAttempts = 0;
        await user.save();

        return res.status(200).json({ success: true, message: 'OTP verified and password reset successfully' });
      }

      return res.status(200).json({ success: true, message: 'OTP verified successfully. You can now reset your password.' });
    } catch (error) {
      console.error('Verify OTP error:', error);
      res.status(500).json({ success: false, message: 'Error verifying OTP' });
    }
  },

  // Phone login step 1: send a one-time code to an approved member's phone (WhatsApp, then SMS)
  sendPhoneOTP: async (req, res) => {
    try {
      const last10 = String(req.body?.phoneNumber ?? '').replace(/\D/g, '').slice(-10);
      if (last10.length !== 10) {
        return res.status(400).json({ success: false, message: 'Please provide a valid 10-digit phone number' });
      }

      const genericOk = {
        success: true,
        message: 'If this number belongs to a verified member, a verification code has been sent.'
      };

      const member = await Member.findOne({ isApproved: true, phoneNumber: { $regex: last10 + '$' } });
      if (!member) {
        return res.status(200).json(genericOk);
      }

      const otp = crypto.randomInt(100000, 1000000).toString();
      await PhoneOtp.deleteMany({ phoneNumber: last10 });
      await PhoneOtp.create({
        phoneNumber: last10,
        otp: hashOtp(otp),
        memberId: member._id,
        userId: member.userId
      });

      let delivered = (await sendWhatsAppOTP(last10, otp)).success;
      if (!delivered) {
        delivered = (await sendSmsOtp(last10, otp, member.firstName)).success;
      }

      if (!delivered) {
        if (isDevelopment()) {
          console.log(`[DEV] Phone OTP for ${last10}: ${otp}`);
          return res.status(200).json({ ...genericOk, devOtp: otp });
        }
        await PhoneOtp.deleteMany({ phoneNumber: last10 });
        return res.status(503).json({ success: false, message: 'Unable to send a verification code right now. Please try again later.' });
      }

      return res.status(200).json(genericOk);
    } catch (error) {
      console.error('Send phone OTP error:', error);
      return res.status(500).json({ success: false, message: 'Error sending verification code' });
    }
  },

  // Phone login step 2: verify the code and issue a member session
  verifyPhoneOTP: async (req, res) => {
    try {
      const last10 = String(req.body?.phoneNumber ?? '').replace(/\D/g, '').slice(-10);
      const otp = String(req.body?.otp ?? '').trim();
      if (last10.length !== 10 || !/^\d{6}$/.test(otp)) {
        return res.status(400).json({ success: false, message: 'Phone number and 6-digit code are required' });
      }

      const invalid = () => res.status(400).json({ success: false, message: 'Invalid or expired verification code' });
      const record = await PhoneOtp.findOne({ phoneNumber: last10 });
      if (!record) return invalid();

      if (record.attempts >= MAX_OTP_ATTEMPTS) {
        await PhoneOtp.deleteOne({ _id: record._id });
        return res.status(429).json({ success: false, message: 'Too many incorrect attempts. Please request a new code.' });
      }

      if (!safeEqual(hashOtp(otp), record.otp)) {
        record.attempts += 1;
        await record.save();
        return invalid();
      }

      await PhoneOtp.deleteOne({ _id: record._id });

      const member = await Member.findOne({ _id: record.memberId, isApproved: true }).populate({
        path: 'userId',
        select: '-password -otp -otpExpires -otpAttempts -resetPasswordToken -resetPasswordExpires',
        populate: { path: 'membersArray', model: 'Member' }
      });
      if (!member) return invalid();

      if (!process.env.JWT_SECRET) {
        console.error('CRITICAL: JWT_SECRET environment variable is missing!');
        return res.status(500).json({ success: false, message: 'Server configuration error' });
      }

      const effectiveUserId = member.userId ? (member.userId._id || member.userId).toString() : member._id.toString();
      const token = jwt.sign({
        userId: effectiveUserId,
        memberId: member._id.toString(),
        phoneNumber: last10,
        role: 'member'
      }, process.env.JWT_SECRET, { expiresIn: '7d' });

      return res.status(200).json({
        success: true,
        message: 'Login successful',
        token,
        member: {
          _id: member._id,
          firstName: member.firstName,
          lastName: member.lastName,
          email: member.email,
          phoneNumber: member.phoneNumber,
          address: member.address,
          dp: member.dp,
          familyHead: member.familyHead,
          isApproved: member.isApproved,
          dob: member.dob,
          userId: member.userId?._id || member.userId
        },
        user: member.userId || { _id: effectiveUserId, membersArray: [member] }
      });
    } catch (error) {
      console.error('Verify phone OTP error:', error);
      return res.status(500).json({ success: false, message: 'Error verifying code' });
    }
  },

  // Old passwordless phone login. Disabled: knowing a phone number must not grant access.
  phoneLogin: async (req, res) => {
    return res.status(410).json({
      success: false,
      message: 'Phone login now requires a verification code. Use /api/auth/phone/send-otp then /api/auth/phone/verify-otp.'
    });
  }
};

module.exports = authController;