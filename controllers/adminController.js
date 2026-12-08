const Member = require('../models/memberModel');
const User = require('../models/userModel');
const Admin = require('../models/adminModel');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { publicAdmin } = require('../utils/adminToken');

const { isValidEmail, passwordError } = require('../utils/validators');
const MIN_ADMIN_PASSWORD = 10;

const adminController = {
  // Method to approve or revoke a member
  approveMember: async (req, res) => {
    try {
      const memberId = req.params.memberId;
      if (!mongoose.Types.ObjectId.isValid(memberId)) {
        return res.status(400).json({ success: false, message: 'Invalid member ID' });
      }
      const member = await Member.findById(memberId);
      
      if (!member) {
        return res.status(404).json({ success: false, message: 'Member not found' });
      }

      // Toggle the isApproved value
      const updatedMember = await Member.findByIdAndUpdate(
        memberId, 
        { isApproved: !member.isApproved }, 
        { new: true }
      );

      res.status(200).json({ 
        success: true, 
        message: 'Member approval status updated successfully', 
        member: updatedMember 
      });
    } catch (error) {
      res.status(500).json({ success: false, message: 'Error updating member approval status', error: error.message });
    }
  },

  // Create a new admin. Always requires ADMIN_REGISTRATION_SECRET; refuses if it is not configured.
  createAdmin: async (req, res) => {
    try {
      const { username, email, password, adminSecretKey } = req.body;
      const keyProvided = String(adminSecretKey || req.headers['x-admin-secret-key'] || '');

      const expectedSecret = process.env.ADMIN_REGISTRATION_SECRET;
      if (!expectedSecret) {
        console.error('Admin registration attempted but ADMIN_REGISTRATION_SECRET is not configured');
        return res.status(403).json({ success: false, message: 'Admin registration is disabled' });
      }
      const a = Buffer.from(keyProvided);
      const b = Buffer.from(expectedSecret);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(403).json({
          success: false,
          message: 'Unauthorized: Valid administrative registration secret is required'
        });
      }

      if (typeof email !== 'string' || typeof password !== 'string' || !email.trim()) {
        return res.status(400).json({ success: false, message: 'Email and password are required' });
      }

      if (password.length < 8) {
        return res.status(400).json({ success: false, message: 'Password must be at least 8 characters long' });
      }

      const normalizedEmail = email.toLowerCase().trim();
      const existingAdmin = await Admin.Admin.findOne({ email: normalizedEmail });
      if (existingAdmin) {
        return res.status(400).json({ success: false, message: 'Admin with this email already exists' });
      }

      const hashedPassword = await bcrypt.hash(password, 12);
      const newAdmin = new Admin.Admin({
        username: typeof username === 'string' ? username.trim() : undefined,
        email: normalizedEmail,
        password: hashedPassword
      });
      await newAdmin.save();

      res.status(201).json({
        success: true,
        message: 'Admin created successfully',
        admin: { id: newAdmin._id, username: newAdmin.username, email: newAdmin.email }
      });
    } catch (error) {
      console.error('Error creating admin:', error);
      res.status(500).json({ success: false, message: 'Error creating admin' });
    }
  },

  // Authenticate an admin and issue secure token
  adminLogin: async (req, res) => {
    try {
      const { email, password } = req.body;
      if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
        return res.status(400).json({ success: false, message: 'Email and password are required' });
      }

      const admin = await Admin.Admin.findOne({ email: email.toLowerCase().trim() });
      // Same response for unknown email and wrong password (prevents admin enumeration)
      const isMatch = admin ? await bcrypt.compare(password, admin.password) : false;
      if (!admin || !isMatch) {
        return res.status(401).json({ success: false, message: 'Invalid credentials' });
      }

      const secret = process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET;
      if (!secret) {
        console.error('CRITICAL: Neither ADMIN_JWT_SECRET nor JWT_SECRET is configured!');
        return res.status(500).json({ success: false, message: 'Server configuration error' });
      }

      const token = jwt.sign(
        { id: admin._id, email: admin.email, role: 'admin' }, 
        secret, 
        { expiresIn: '8h' }
      );

      res.status(200).json({ 
        success: true, 
        message: 'Admin logged in successfully', 
        token,
        admin: {
          id: admin._id,
          email: admin.email,
          username: admin.username
        }
      });
    } catch (error) {
      console.error('Admin login error:', error);
      res.status(500).json({ success: false, message: 'Error logging in admin' });
    }
  },

  // Get every registered user with their members populated (admin needs to see all pending members)
  getAllUsersFromAdmin: async (req, res) => {
    try {
      const users = await User.find()
        .select('email category aboutUs banner membersArray familyHeadId approvalRequested createdAt')
        .populate({ path: 'membersArray', model: 'Member', select: '-__v' })
        .sort({ createdAt: -1 })
        .lean();

      // Users who clicked "Request approval" before the approvalRequested flag existed
      const legacy = await Admin.GlobalUserArray.findOne().lean();
      const legacyRequested = new Set((legacy?.userArray || []).map((id) => id.toString()));

      const userArray = users.map((user) => {
        const members = (user.membersArray || []).filter(Boolean);
        return {
          _id: user._id,
          email: user.email,
          category: user.category,
          aboutUs: user.aboutUs,
          banner: user.banner,
          familyHeadId: user.familyHeadId,
          createdAt: user.createdAt,
          approvalRequested: !!user.approvalRequested || legacyRequested.has(user._id.toString()),
          membersArray: members.map((m) => m._id),
          members
        };
      });

      res.status(200).json({
        success: true,
        message: 'Users fetched successfully',
        totalUsers: userArray.length,
        userArray
      });
    } catch (error) {
      console.error('Error in getAllUsersFromAdmin:', error);
      res.status(500).json({ success: false, message: 'Error fetching user array' });
    }
  },

// ---- Role management: admins managing other admins (all routes behind adminAuth) ----

  // The signed-in admin
  getMe: async (req, res) => {
    try {
      const admin = await Admin.Admin.findById(req.adminId).lean();
      if (!admin) return res.status(404).json({ success: false, message: 'Admin not found' });
      res.status(200).json({ success: true, admin: publicAdmin(admin) });
    } catch (error) {
      console.error('getMe error:', error);
      res.status(500).json({ success: false, message: 'Error fetching admin' });
    }
  },

  listAdmins: async (req, res) => {
    try {
      const admins = await Admin.Admin.find({}, { password: 0 }).sort({ _id: 1 }).lean();
      res.status(200).json({ success: true, admins: admins.map(publicAdmin) });
    } catch (error) {
      console.error('listAdmins error:', error);
      res.status(500).json({ success: false, message: 'Error fetching admins' });
    }
  },

  addAdmin: async (req, res) => {
    try {
      const { email, password, username } = req.body || {};
      if (!isValidEmail(email)) {
        return res.status(400).json({ success: false, field: 'email', message: 'A valid email is required' });
      }
      if (typeof password !== 'string' || password.length < MIN_ADMIN_PASSWORD) {
        return res.status(400).json({ success: false, field: 'password', message: `Password must be at least ${MIN_ADMIN_PASSWORD} characters` });
      }
      const pwError = passwordError(password);
      if (pwError) {
        return res.status(400).json({ success: false, field: 'password', message: pwError });
      }
      const normalizedEmail = email.toLowerCase().trim();
      if (await Admin.Admin.exists({ email: normalizedEmail })) {
        return res.status(400).json({ success: false, field: 'email', code: 'EMAIL_EXISTS', message: 'An admin with this email already exists' });
      }
      const creator = await Admin.Admin.findById(req.adminId).lean();
      const admin = await Admin.Admin.create({
        email: normalizedEmail,
        username: typeof username === 'string' ? username.trim().slice(0, 80) : '',
        password: await bcrypt.hash(password, 12),
        createdBy: creator?.email,
      });
      res.status(201).json({ success: true, message: 'Admin added', admin: publicAdmin(admin.toObject()) });
    } catch (error) {
      console.error('addAdmin error:', error);
      res.status(500).json({ success: false, message: 'Error adding admin' });
    }
  },

  removeAdmin: async (req, res) => {
    try {
      const { adminId } = req.params;
      if (!mongoose.Types.ObjectId.isValid(adminId)) {
        return res.status(400).json({ success: false, message: 'Invalid admin ID' });
      }
      if (String(adminId) === String(req.adminId)) {
        return res.status(400).json({ success: false, message: 'You cannot remove your own admin access' });
      }
      if ((await Admin.Admin.countDocuments()) <= 1) {
        return res.status(400).json({ success: false, message: 'At least one admin must remain' });
      }
      const removed = await Admin.Admin.findByIdAndDelete(adminId);
      if (!removed) return res.status(404).json({ success: false, message: 'Admin not found' });
      res.status(200).json({ success: true, message: 'Admin removed' });
    } catch (error) {
      console.error('removeAdmin error:', error);
      res.status(500).json({ success: false, message: 'Error removing admin' });
    }
  },

  // Method to get all members for a specific user
  getUserMembers: async (req, res) => {
    try {
      const userId = req.params.userId;
      if (!mongoose.Types.ObjectId.isValid(userId)) {
        return res.status(400).json({ success: false, message: 'Invalid user ID' });
      }

      const user = await User.findById(userId)
        .populate({
          path: 'membersArray',
          model: 'Member',
          select: '-__v'
        });
      
      if (!user) {
        return res.status(404).json({ 
          success: false, 
          message: 'User not found' 
        });
      }

      res.status(200).json({ 
        success: true, 
        message: 'User members fetched successfully', 
        totalMembers: user.membersArray.length, 
        members: user.membersArray 
      });

    } catch (error) {
      console.error('Error in getUserMembers:', error);
      res.status(500).json({ 
        success: false, 
        message: 'Error fetching user members', 
        error: error.message 
      });
    }
  }
};

module.exports = adminController;