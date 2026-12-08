const jwt = require('jsonwebtoken');

const ADMIN_TOKEN_EXPIRATION = '8h';

// Admin tokens are signed with ADMIN_JWT_SECRET (falls back to JWT_SECRET) and always carry role 'admin'.
// Returns null if no secret is configured.
const signAdminToken = (admin) => {
  const secret = process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    console.error('CRITICAL: Neither ADMIN_JWT_SECRET nor JWT_SECRET is configured!');
    return null;
  }
  return jwt.sign({ id: admin._id, email: admin.email, role: 'admin' }, secret, { expiresIn: ADMIN_TOKEN_EXPIRATION });
};

const publicAdmin = (admin) => ({
  id: admin._id,
  email: admin.email,
  username: admin.username || '',
  createdAt: admin.createdAt || (admin._id.getTimestamp ? admin._id.getTimestamp() : undefined),
  createdBy: admin.createdBy || null,
});

module.exports = { signAdminToken, publicAdmin };
