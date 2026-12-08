const jwt = require('jsonwebtoken');
const { Admin } = require('../models/adminModel');

// Admin tokens are signed with ADMIN_JWT_SECRET (falls back to JWT_SECRET).
// Because the fallback means user and admin tokens can share a secret, every
// admin token MUST carry role === 'admin' AND belong to an admin that still exists.
const adminAuth = async (req, res, next) => {
  try {
    const authHeader = req.header('AdminAuthorization') ||
                       req.header('adminauthorization') ||
                       req.header('Authorization');

    if (!authHeader) {
      return res.status(401).json({ success: false, message: 'Admin authorization header missing, access denied' });
    }

    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader.trim();
    if (!token) {
      return res.status(401).json({ success: false, message: 'No admin authentication token, access denied' });
    }

    const secret = process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET;
    if (!secret) {
      console.error('CRITICAL: Neither ADMIN_JWT_SECRET nor JWT_SECRET is configured!');
      return res.status(500).json({ success: false, message: 'Server configuration error' });
    }

    const decoded = jwt.verify(token, secret);
    if (decoded.role !== 'admin' || !decoded.id) {
      return res.status(403).json({ success: false, message: 'Admin privileges required' });
    }

    const adminExists = await Admin.exists({ _id: decoded.id });
    if (!adminExists) {
      return res.status(403).json({ success: false, message: 'Admin privileges required' });
    }

    req.adminId = decoded.id;
    next();
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Admin authentication failed or token expired' });
  }
};

module.exports = adminAuth;
