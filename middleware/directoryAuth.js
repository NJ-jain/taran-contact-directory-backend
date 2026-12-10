const jwt = require('jsonwebtoken');
const { Admin } = require('../models/adminModel');

// The directory (names, photos, phones, emails, addresses) is visible only to
// signed-in people: a family account (user token) or an admin (admin token).
// A user token must carry userId or memberId; an admin token must carry
// role 'admin' and belong to an admin that still exists.

const readToken = (value) => {
  if (!value) return null;
  const token = value.startsWith('Bearer ') ? value.slice(7).trim() : value.trim();
  return token || null;
};

const directoryAuth = async (req, res, next) => {
  const userToken = readToken(req.header('Authorization'));
  const adminToken = readToken(req.header('AdminAuthorization')) || userToken;

  if (!userToken && !adminToken) {
    return res.status(401).json({ success: false, message: 'Please sign in to view the directory' });
  }

  // 1. Family account
  if (userToken && process.env.JWT_SECRET) {
    try {
      const claims = jwt.verify(userToken, process.env.JWT_SECRET);
      if (claims.role !== 'admin' && (claims.userId || claims.memberId)) {
        req.userId = claims.userId;
        req.memberId = claims.memberId;
        return next();
      }
    } catch {
      /* not a valid user token: try it as an admin token below */
    }
  }

  // 2. Admin
  const adminSecret = process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET;
  if (adminToken && adminSecret) {
    try {
      const claims = jwt.verify(adminToken, adminSecret);
      if (claims.role === 'admin' && claims.id && (await Admin.exists({ _id: claims.id }))) {
        req.adminId = claims.id;
        return next();
      }
    } catch {
      /* fall through */
    }
  }

  return res.status(401).json({ success: false, message: 'Session expired, please sign in again' });
};

module.exports = directoryAuth;
