// Shared input rules. The frontend mirrors these in src/utils/validators.js,
// so a value that passes in the browser also passes here.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Letters from any script (English, Hindi...), combining marks, spaces, dot, apostrophe, hyphen.
const NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u;

const LIMITS = {
  nameMax: 50,
  emailMax: 254,
  addressMax: 200,
  aboutMax: 1000,
  passwordMin: 8,
  passwordMax: 128,
};

const str = (v) => (typeof v === 'string' ? v.trim() : '');

const isValidEmail = (v) => {
  const s = str(v);
  return s.length > 0 && s.length <= LIMITS.emailMax && EMAIL_RE.test(s);
};

const nameError = (v, label = 'Name') => {
  const s = str(v);
  if (!s) return `${label} is required`;
  if (s.length < 2) return `${label} must be at least 2 characters`;
  if (s.length > LIMITS.nameMax) return `${label} must be at most ${LIMITS.nameMax} characters`;
  if (!NAME_RE.test(s)) return `${label} can only contain letters, spaces, dots, apostrophes and hyphens`;
  return null;
};

// Indian mobile: 10 digits starting 6-9, optionally written with +91, 91 or 0 in front.
const isValidPhone = (v) => {
  const s = str(v);
  if (!/^[+\d\s()-]+$/.test(s)) return false;
  const digits = s.replace(/\D/g, '');
  const local = digits.length === 12 && digits.startsWith('91') ? digits.slice(2)
    : digits.length === 11 && digits.startsWith('0') ? digits.slice(1)
    : digits;
  return /^[6-9]\d{9}$/.test(local);
};

const passwordError = (v) => {
  if (typeof v !== 'string' || !v) return 'Password is required';
  if (v.length < LIMITS.passwordMin) return `Password must be at least ${LIMITS.passwordMin} characters`;
  if (v.length > LIMITS.passwordMax) return `Password must be at most ${LIMITS.passwordMax} characters`;
  if (!/[A-Za-z]/.test(v) || !/\d/.test(v)) return 'Password must contain at least one letter and one number';
  return null;
};

const dobError = (v) => {
  const s = str(v);
  if (!s) return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return 'Date of birth is not a valid date';
  if (d > new Date()) return 'Date of birth cannot be in the future';
  if (d.getFullYear() < 1900) return 'Date of birth must be after 1900';
  return null;
};

const isValidOtp = (v) => /^\d{6}$/.test(String(v ?? '').trim());

/**
 * Validates a member form. `partial` = update: only fields that were sent are checked.
 * Returns { field, message } for the first problem, or null.
 */
const memberError = (body, { partial = false } = {}) => {
  const has = (k) => body[k] !== undefined;
  if (!partial || has('firstName')) {
    const e = nameError(body.firstName, 'First name');
    if (e) return { field: 'firstName', message: e };
  }
  if (!partial || has('lastName')) {
    const e = nameError(body.lastName, 'Last name');
    if (e) return { field: 'lastName', message: e };
  }
  if (str(body.email) && !isValidEmail(body.email)) {
    return { field: 'email', message: 'Please enter a valid email address' };
  }
  if (str(body.phoneNumber) && !isValidPhone(body.phoneNumber)) {
    return { field: 'phoneNumber', message: 'Please enter a valid 10-digit mobile number' };
  }
  if (str(body.address).length > LIMITS.addressMax) {
    return { field: 'address', message: `Address must be at most ${LIMITS.addressMax} characters` };
  }
  const d = dobError(body.dob);
  if (d) return { field: 'dob', message: d };
  return null;
};

module.exports = {
  LIMITS,
  isValidEmail,
  isValidPhone,
  isValidOtp,
  nameError,
  passwordError,
  dobError,
  memberError,
};
