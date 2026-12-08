const User = require('../models/userModel');
const Member = require('../models/memberModel');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { sendOTPEmail, sendWelcomeEmail, sendPasswordResetEmail } = require('../config/emailConfig');
const { isValidEmail, isValidOtp, passwordError } = require('../utils/validators');
const PhoneOtp = require('../models/phoneOtpModel');
const { Admin } = require('../models/adminModel');
const { signAdminToken, publicAdmin } = require('../utils/adminToken');
const { sendWhatsAppOTP } = require('../utils/whatsappService');
const { sendSmsOtp } = require('../utils/smsService');

const JWT_EXPIRATION = '24h';
const MAX_OTP_ATTEMPTS = 5;
const RESET_MINUTES = 30;
const RESET_RESEND_SECONDS = 60;
const isDevelopment = () => process.env.NODE_ENV === 'development';
const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';
const hashOtp = (otp) => crypto.createHash('sha256').update(String(otp)).digest('hex');
const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const maskEmail = (email) => email.replace(/^(.)(.*)(.@.*)$/, (m, a, mid, b) => a + '*'.repeat(Math.min(mid.length, 6)) + b);
const clearResetState = (user) => {
  user.otp = undefined;
  user.otpExpires = undefined;
  user.otpAttempts = 0;
  user.resetPasswordToken = undefined;
  user.resetPasswordExpires = undefined;
};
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

      if (!isValidEmail(email)) {
        return res.status(400).json({ success: false, field: 'email', message: 'Please enter a valid email address' });
      }
      const pwError = passwordError(password);
      if (pwError) {
        return res.status(400).json({ success: false, field: 'password', message: pwError });
      }
      if (category !== undefined && (typeof category !== 'string' || !/^[a-z0-9_]{0,40}$/.test(category))) {
        return res.status(400).json({ success: false, field: 'category', message: 'Please choose an area from the list' });
      }
      if (aboutUs !== undefined && (typeof aboutUs !== 'string' || aboutUs.length > 1000)) {
        return res.status(400).json({ success: false, field: 'aboutUs', message: 'About us must be at most 1000 characters' });
      }

      // Check if user already exists
      const normalizedEmail = email.toLowerCase().trim();
      if (await User.exists({ email: normalizedEmail })) {
        return res.status(400).json({ success: false, field: 'email', code: 'EMAIL_EXISTS', message: 'An account already exists with this email' });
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
      if (!isValidEmail(email)) {
        return res.status(400).json({ success: false, field: 'email', message: 'Please enter a valid email address' });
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

  // Forgot password: emails a one-click reset link and a 6-digit code (both expire in RESET_MINUTES).
  // The reply is the same whether or not the email is registered, so it cannot be used to find accounts.
  forgotPassword: async (req, res) => {
    try {
      const { email } = req.body;
      if (!isValidEmail(email)) {
        return res.status(400).json({ success: false, field: 'email', message: 'Please enter a valid email address' });
      }

      const genericOk = {
        success: true,
        message: 'If an account exists with this email, a password reset link has been sent.'
      };
      const normalizedEmail = email.toLowerCase().trim();
      const user = await User.findOne({ email: normalizedEmail });
      if (!user) {
        return res.status(200).json(genericOk);
      }

      // At most one email per minute per account
      const lastSentAt = user.resetPasswordExpires ? user.resetPasswordExpires.getTime() - RESET_MINUTES * 60 * 1000 : 0;
      if (Date.now() - lastSentAt < RESET_RESEND_SECONDS * 1000) {
        return res.status(200).json(genericOk);
      }

      const token = crypto.randomBytes(32).toString('hex');
      const code = crypto.randomInt(100000, 1000000).toString();
      const expires = new Date(Date.now() + RESET_MINUTES * 60 * 1000);

      // Only hashes are stored: a database leak does not expose working links or codes.
      user.resetPasswordToken = hashToken(token);
      user.resetPasswordExpires = expires;
      user.otp = hashOtp(code);
      user.otpExpires = expires;
      user.otpAttempts = 0;
      await user.save();

      try {
        await sendPasswordResetEmail(normalizedEmail, { token, code, minutes: RESET_MINUTES });
      } catch (mailError) {
        if (isDevelopment()) {
          console.log(`[DEV] Reset link for ${normalizedEmail}: ${process.env.FRONTEND_URL || 'http://localhost:3000'}/reset-password?token=${token} (code ${code})`);
        }
        // Let the user retry straight away instead of waiting for the resend limit
        user.resetPasswordExpires = new Date(Date.now() - 1000);
        await user.save();
        return res.status(502).json({
          success: false,
          code: 'EMAIL_FAILED',
          message: 'We could not send the reset email right now. Please try again in a few minutes.'
        });
      }

      return res.status(200).json(genericOk);
    } catch (error) {
      console.error('Forgot password error:', error);
      return res.status(500).json({ success: false, message: 'Something went wrong. Please try again later.' });
    }
  },

  // Is this reset link still valid? Used by the reset page before showing the form.
  checkResetToken: async (req, res) => {
    try {
      const token = String(req.body?.token ?? '');
      if (!/^[a-f0-9]{64}$/.test(token)) {
        return res.status(400).json({ success: false, code: 'TOKEN_INVALID', message: 'This reset link is invalid or has expired.' });
      }
      const user = await User.findOne({
        resetPasswordToken: hashToken(token),
        resetPasswordExpires: { $gt: new Date() }
      }).select('email');
      if (!user) {
        return res.status(400).json({ success: false, code: 'TOKEN_INVALID', message: 'This reset link is invalid or has expired.' });
      }
      return res.status(200).json({ success: true, email: maskEmail(user.email) });
    } catch (error) {
      console.error('Check reset token error:', error);
      return res.status(500).json({ success: false, message: 'Something went wrong. Please try again later.' });
    }
  },

  // Set a new password from the emailed link (single use).
  resetPasswordWithToken: async (req, res) => {
    try {
      const token = String(req.body?.token ?? '');
      const { newPassword } = req.body;

      const pwError = passwordError(newPassword);
      if (pwError) {
        return res.status(400).json({ success: false, field: 'newPassword', message: pwError });
      }
      if (!/^[a-f0-9]{64}$/.test(token)) {
        return res.status(400).json({ success: false, code: 'TOKEN_INVALID', message: 'This reset link is invalid or has expired.' });
      }

      const user = await User.findOne({
        resetPasswordToken: hashToken(token),
        resetPasswordExpires: { $gt: new Date() }
      });
      if (!user) {
        return res.status(400).json({ success: false, code: 'TOKEN_INVALID', message: 'This reset link is invalid or has expired.' });
      }

      user.password = await bcrypt.hash(newPassword, 12);
      clearResetState(user);
      await user.save();

      return res.status(200).json({ success: true, message: 'Your password has been changed. You can now sign in.' });
    } catch (error) {
      console.error('Reset password error:', error);
      return res.status(500).json({ success: false, message: 'Something went wrong. Please try again later.' });
    }
  },

  // Send OTP (general purpose). Response never reveals whether the email is registered.
  sendOTP: async (req, res) => {
    try {
      const { email } = req.body;
      if (!isValidEmail(email)) {
        return res.status(400).json({ success: false, field: 'email', message: 'Please enter a valid email address' });
      }

      const genericOk = { success: true, message: 'If an account exists with this email, an OTP has been sent.' };
      const normalizedEmail = email.toLowerCase().trim();
      const user = await User.findOne({ email: normalizedEmail });
      if (!user) {
        return res.status(200).json(genericOk);
      }

      const otp = crypto.randomInt(100000, 1000000).toString();
      user.otp = hashOtp(otp);
      user.otpExpires = Date.now() + 10 * 60 * 1000; // 10 minutes
      user.otpAttempts = 0;
      await user.save();

      let emailSent = false;
      try {
        await sendOTPEmail(normalizedEmail, otp);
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
        return res.status(502).json({ success: false, code: 'EMAIL_FAILED', message: 'Unable to deliver OTP email.' });
      }

      return res.status(200).json(genericOk);
    } catch (error) {
      console.error('Send OTP error:', error);
      return res.status(500).json({ success: false, message: 'Error sending OTP' });
    }
  },

  // Verify the emailed code and (optionally) set a new password. Max 5 wrong attempts per code.
  verifyOTP: async (req, res) => {
    try {
      const { email, otp, newPassword } = req.body;

      if (!isValidEmail(email)) {
        return res.status(400).json({ success: false, field: 'email', message: 'Please enter a valid email address' });
      }
      if (!isValidOtp(otp)) {
        return res.status(400).json({ success: false, field: 'otp', message: 'Please enter the 6-digit code from the email' });
      }
      const settingPassword = newPassword !== undefined && newPassword !== null && newPassword !== '';
      if (settingPassword) {
        const pwError = passwordError(newPassword);
        if (pwError) {
          return res.status(400).json({ success: false, field: 'newPassword', message: pwError });
        }
      }

      const invalid = () => res.status(400).json({ success: false, field: 'otp', code: 'OTP_INVALID', message: 'Invalid or expired code' });
      const normalizedEmail = email.toLowerCase().trim();
      const user = await User.findOne({ email: normalizedEmail });

      if (!user || !user.otp || !user.otpExpires || user.otpExpires.getTime() < Date.now()) {
        return invalid();
      }

      if ((user.otpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
        clearResetState(user);
        await user.save();
        return res.status(429).json({ success: false, field: 'otp', code: 'OTP_LOCKED', message: 'Too many incorrect attempts. Please request a new code.' });
      }

      if (!safeEqual(hashOtp(String(otp).trim()), user.otp)) {
        user.otpAttempts = (user.otpAttempts || 0) + 1;
        await user.save();
        return invalid();
      }

      if (settingPassword) {
        user.password = await bcrypt.hash(newPassword, 12);
        clearResetState(user);
        await user.save();
        return res.status(200).json({ success: true, message: 'Your password has been changed. You can now sign in.' });
      }

      return res.status(200).json({ success: true, message: 'Code verified. You can now reset your password.' });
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