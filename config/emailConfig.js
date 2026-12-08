const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');

// How mail is sent
// 1. Gmail API over HTTPS (port 443), used when GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET /
//    GMAIL_REFRESH_TOKEN are set. Works on hosts that block SMTP ports, like Render's free plan.
// 2. SMTP with a Gmail App Password (EMAIL_USER + GOOGLE_APP_PASSWORD), only where SMTP is allowed.

const BRAND = {
  name: 'Taran Directory',
  nameHi: 'तारण निर्देशिका',
  green: '#164638',
  greenDark: '#12392e',
  greenSoft: '#eef7f3',
  gold: '#d99a1e',
};

const appUrl = () =>
  (process.env.APP_URL || process.env.FRONTEND_URL || 'http://localhost:3000').split(',')[0].trim().replace(/\/$/, '');

const fromAddress = () => `"${BRAND.name}" <${process.env.EMAIL_USER}>`;

const hasGmailApi = () =>
  !!(process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET && process.env.GMAIL_REFRESH_TOKEN && process.env.EMAIL_USER);
const hasSmtp = () => !!(process.env.EMAIL_USER && process.env.GOOGLE_APP_PASSWORD);

// ---- Gmail API -------------------------------------------------------------

let cachedAccessToken = null; // { token, expiresAt }

const getGmailAccessToken = async () => {
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60_000) {
    return cachedAccessToken.token;
  }
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: process.env.GMAIL_CLIENT_ID,
      client_secret: process.env.GMAIL_CLIENT_SECRET,
      refresh_token: process.env.GMAIL_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    // invalid_grant = refresh token expired or revoked: a new one must be generated.
    const err = new Error(`Gmail token refresh failed: ${data.error || res.status}`);
    err.code = 'GMAIL_AUTH';
    throw err;
  }
  cachedAccessToken = { token: data.access_token, expiresAt: Date.now() + (data.expires_in || 3600) * 1000 };
  return data.access_token;
};

const sendViaGmailApi = async (mail) => {
  const raw = await new MailComposer(mail).compile().build();
  const accessToken = await getGmailAccessToken();
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: raw.toString('base64url') }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) cachedAccessToken = null;
    const err = new Error(`Gmail API send failed: ${res.status} ${data.error?.message || ''}`.trim());
    err.code = 'GMAIL_SEND';
    throw err;
  }
  return { messageId: data.id };
};

// ---- SMTP fallback ---------------------------------------------------------

const createTransporter = () => {
  if (!hasSmtp()) {
    throw new Error('Email is not configured: set the GMAIL_* OAuth values or GOOGLE_APP_PASSWORD.');
  }
  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.EMAIL_USER, pass: process.env.GOOGLE_APP_PASSWORD.replace(/\s+/g, '') },
  });
};

// ---- Public API ------------------------------------------------------------

const sendEmail = async (to, subject, html, text) => {
  const mail = { from: fromAddress(), to, subject, html, text };
  try {
    const info = hasGmailApi() ? await sendViaGmailApi(mail) : await createTransporter().sendMail(mail);
    console.log('Email sent:', info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error('Error sending email:', error.code || '', error.message);
    throw error;
  }
};

// Shared bilingual layout: English first, Hindi below, one call-to-action button.
const layout = ({ preheader, titleEn, titleHi, bodyEn, bodyHi, button, after = '' }) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titleEn}</title></head>
<body style="margin:0;padding:0;background:#f4f6f4;font-family:'Segoe UI',Roboto,Helvetica,Arial,'Noto Sans Devanagari','Mangal',sans-serif;color:#1f2933;">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;">${preheader}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f4;padding:24px 12px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e3e8e5;">
  <tr><td style="background:${BRAND.green};padding:22px 28px;border-bottom:4px solid ${BRAND.gold};">
    <div style="font-size:20px;font-weight:700;color:#ffffff;">${BRAND.name}</div>
    <div style="font-size:14px;color:#cfe5da;margin-top:2px;">${BRAND.nameHi}</div>
  </td></tr>
  <tr><td style="padding:28px 28px 8px;">
    <h1 style="margin:0 0 4px;font-size:22px;color:${BRAND.greenDark};">${titleEn}</h1>
    <div style="font-size:17px;color:${BRAND.green};font-weight:600;margin-bottom:16px;">${titleHi}</div>
    <p style="margin:0 0 12px;font-size:15px;line-height:1.6;">${bodyEn}</p>
    <p style="margin:0 0 4px;font-size:15px;line-height:1.7;color:#3e4c47;">${bodyHi}</p>
  </td></tr>
  ${button ? `<tr><td align="center" style="padding:20px 28px 8px;">
    <a href="${button.href}" style="display:inline-block;background:${BRAND.green};color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;padding:14px 28px;border-radius:10px;">${button.label}</a>
  </td></tr>` : ''}
  ${after}
  <tr><td style="padding:20px 28px 26px;border-top:1px solid #eef1ef;font-size:12px;line-height:1.6;color:#6b7a74;">
    If you did not ask for this, you can ignore this email: your account stays safe.<br>
    यदि आपने यह अनुरोध नहीं किया है, तो इस ईमेल को अनदेखा करें: आपका खाता सुरक्षित है।<br><br>
    &copy; ${new Date().getFullYear()} ${BRAND.name}
  </td></tr>
</table>
</td></tr></table>
</body></html>`;

/**
 * Password reset email: one button that opens the reset page, where the user
 * picks a new password. The link works once and expires after `minutes`.
 */
const sendPasswordResetEmail = async (email, { token, minutes }) => {
  const resetUrl = `${appUrl()}/reset-password?token=${encodeURIComponent(token)}`;
  const linkFallback = `<tr><td style="padding:12px 28px 4px;font-size:12px;line-height:1.6;color:#6b7a74;">
    Button not working? Copy this link into your browser / बटन काम न करे तो यह लिंक ब्राउज़र में खोलें:<br>
    <a href="${resetUrl}" style="color:${BRAND.green};word-break:break-all;">${resetUrl}</a>
  </td></tr>`;

  const html = layout({
    preheader: `Reset your Taran Directory password. The link expires in ${minutes} minutes.`,
    titleEn: 'Reset your password',
    titleHi: 'अपना पासवर्ड बदलें',
    bodyEn: `We received a request to reset the password for <strong>${email}</strong>. Click the button below to choose a new password. This link expires in <strong>${minutes} minutes</strong> and can be used once.`,
    bodyHi: `हमें <strong>${email}</strong> के पासवर्ड को बदलने का अनुरोध मिला है। नया पासवर्ड बनाने के लिए नीचे दिए बटन पर क्लिक करें। यह लिंक <strong>${minutes} मिनट</strong> में समाप्त हो जाएगा और केवल एक बार काम करेगा।`,
    button: { href: resetUrl, label: 'Set new password / नया पासवर्ड बनाएँ' },
    after: linkFallback,
  });

  const text = [
    'Reset your Taran Directory password / अपना पासवर्ड बदलें',
    '',
    `Open this link to choose a new password (expires in ${minutes} minutes):`,
    resetUrl,
    '',
    'If you did not ask for this, ignore this email.',
    'यदि आपने यह अनुरोध नहीं किया है, तो इस ईमेल को अनदेखा करें।',
  ].join('\n');

  return sendEmail(email, 'Reset your password / पासवर्ड बदलें – Taran Directory', html, text);
};

// Welcome email (never contains the password).
const sendWelcomeEmail = async (email) => {
  const html = layout({
    preheader: 'Your Taran Directory account is ready.',
    titleEn: 'Welcome to Taran Directory',
    titleHi: 'तारण निर्देशिका में आपका स्वागत है',
    bodyEn: `Your account <strong>${email}</strong> has been created. Sign in to add your family members; they appear in the directory after an admin approves them.`,
    bodyHi: `आपका खाता <strong>${email}</strong> बन गया है। लॉगिन करके अपने परिवार के सदस्य जोड़ें; एडमिन की स्वीकृति के बाद वे निर्देशिका में दिखेंगे।`,
    button: { href: `${appUrl()}/login`, label: 'Sign in / लॉगिन करें' },
  });
  return sendEmail(email, 'Welcome to Taran Directory / स्वागत है', html, `Welcome! Sign in at ${appUrl()}/login`);
};

module.exports = {
  sendEmail,
  sendPasswordResetEmail,
  sendWelcomeEmail,
  createTransporter,
  getGmailAccessToken,
};
