const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const emailService = require('./emailService');

const DATA_DIR = path.join(__dirname, '..', 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const OTPS_FILE = path.join(DATA_DIR, 'otps.json');
const USERS_DATA_DIR = path.join(DATA_DIR, 'users');

const OTP_EXPIRY_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 45 * 1000;
const OTP_MAX_ATTEMPTS = 5;

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

class AuthService {
  constructor() {
    this.ensureStorage();
    this.ensureAdminFromEnv();
  }

  getJwtSecret() {
    if (!this._fallbackSecret) {
      this._fallbackSecret = crypto.randomBytes(32).toString('hex');
    }
    return process.env.JWT_SECRET || this._fallbackSecret;
  }

  ensureStorage() {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(USERS_DATA_DIR)) fs.mkdirSync(USERS_DATA_DIR, { recursive: true });
    if (!fs.existsSync(USERS_FILE)) this.writeJsonAtomic(USERS_FILE, []);
    if (!fs.existsSync(OTPS_FILE)) this.writeJsonAtomic(OTPS_FILE, {});
  }

  readJson(filePath, fallback) {
    try {
      if (!fs.existsSync(filePath)) return fallback;
      const raw = fs.readFileSync(filePath, 'utf8');
      return raw ? JSON.parse(raw) : fallback;
    } catch (err) {
      console.error(`[Auth] Failed to read ${filePath}:`, err.message);
      return fallback;
    }
  }

  writeJsonAtomic(filePath, data) {
    const json = JSON.stringify(data, null, 2);
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmpPath, json, 'utf8');
      try {
        fs.renameSync(tmpPath, filePath);
      } catch (renameErr) {
        if (renameErr.code === 'EPERM' || renameErr.code === 'EBUSY' || renameErr.code === 'EACCES') {
          fs.writeFileSync(filePath, json, 'utf8');
          try { fs.unlinkSync(tmpPath); } catch (_) {}
        } else {
          throw renameErr;
        }
      }
    } catch (err) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      throw err;
    }
  }

  hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
  }

  verifyPassword(password, storedHash) {
    if (!storedHash || !storedHash.includes(':')) return false;
    const [salt, keyHex] = storedHash.split(':');
    const derived = crypto.scryptSync(password, salt, 64);
    const keyBuf = Buffer.from(keyHex, 'hex');
    if (derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
  }

  hashOtp(otp) {
    return crypto.createHash('sha256').update(String(otp)).digest('hex');
  }

  generateOtp() {
    return String(crypto.randomInt(100000, 1000000));
  }

  sanitizeUser(user) {
    return {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      username: user.username,
      email: user.email,
      role: user.role || 'user',
      emailVerified: Boolean(user.emailVerified),
      createdAt: user.createdAt
    };
  }

  listUsers() {
    const users = this.readJson(USERS_FILE, []);
    return users.map(u => this.sanitizeUser(u));
  }

  createUserByAdmin({ firstName = '', lastName = '', username, email = '', password, role = 'user' } = {}) {
    const cleanUser = String(username || '').trim();
    const cleanPass = String(password || '');
    const cleanFirst = String(firstName || cleanUser || 'Trader').trim();
    const cleanLast = String(lastName || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase() || `${cleanUser.toLowerCase()}@stratx.local`;

    if (cleanUser.length < 3 || !/^[a-zA-Z0-9_.-]+$/.test(cleanUser)) {
      throw new Error('Username must be at least 3 characters (letters, numbers, _, ., -)');
    }
    if (cleanPass.length < 6) {
      throw new Error('Password must be at least 6 characters');
    }

    const users = this.readJson(USERS_FILE, []);
    if (users.some(u => u.username.toLowerCase() === cleanUser.toLowerCase())) {
      const err = new Error('Username already exists');
      err.status = 409;
      throw err;
    }
    if (users.some(u => u.email.toLowerCase() === cleanEmail)) {
      const err = new Error('Email is already registered');
      err.status = 409;
      throw err;
    }

    const newUser = {
      id: 'usr_' + crypto.randomBytes(8).toString('hex'),
      firstName: cleanFirst,
      lastName: cleanLast,
      username: cleanUser,
      email: cleanEmail,
      passwordHash: this.hashPassword(cleanPass),
      role: role === 'admin' ? 'admin' : 'user',
      emailVerified: true,
      createdAt: new Date().toISOString()
    };

    users.push(newUser);
    this.writeJsonAtomic(USERS_FILE, users);
    return this.sanitizeUser(newUser);
  }

  migrateLegacyDataForUser(userId) {
    const userDir = path.join(USERS_DATA_DIR, userId);
    const markerFile = path.join(DATA_DIR, '.legacy-migrated');
    if (fs.existsSync(markerFile)) return;

    if (!fs.existsSync(userDir)) {
      fs.mkdirSync(userDir, { recursive: true });
    }

    const legacyFiles = [
      'paper-config.json',
      'paper-positions.json',
      'paper-orders.json',
      'paper-ledger.json',
      'baskets.json'
    ];

    let migratedAny = false;
    for (const file of legacyFiles) {
      const src = path.join(DATA_DIR, file);
      const dest = path.join(userDir, file);
      if (fs.existsSync(src) && !fs.existsSync(dest)) {
        fs.copyFileSync(src, dest);
        migratedAny = true;
      }
    }

    if (migratedAny) {
      fs.writeFileSync(markerFile, JSON.stringify({ migratedTo: userId, at: new Date().toISOString() }), 'utf8');
      console.log(`[Auth] Migrated legacy paper trading data to admin account (${userId}).`);
    }
  }

  ensureAdminFromEnv() {
    const adminUsername = (process.env.ADMIN_USERNAME || '').trim();
    const adminPassword = (process.env.ADMIN_PASSWORD || '').trim();
    const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();

    if (!adminUsername) return;

    const users = this.readJson(USERS_FILE, []);
    let adminUser = users.find(u => u.username.toLowerCase() === adminUsername.toLowerCase());

    if (!adminUser && adminPassword) {
      adminUser = {
        id: 'usr_' + crypto.randomBytes(8).toString('hex'),
        firstName: (process.env.ADMIN_FIRST_NAME || 'Admin').trim(),
        lastName: (process.env.ADMIN_LAST_NAME || 'Trader').trim(),
        username: adminUsername,
        email: adminEmail || `${adminUsername.toLowerCase()}@stratx.local`,
        passwordHash: this.hashPassword(adminPassword),
        role: 'admin',
        emailVerified: true,
        createdAt: new Date().toISOString()
      };
      users.push(adminUser);
      this.writeJsonAtomic(USERS_FILE, users);
      console.log(`[Auth] Initialized admin account from .env: ${adminUsername}`);
    } else if (adminUser && adminUser.role !== 'admin') {
      adminUser.role = 'admin';
      this.writeJsonAtomic(USERS_FILE, users);
    }

    if (adminUser) {
      this.migrateLegacyDataForUser(adminUser.id);
    }
  }

  signToken(user, rememberMe = false) {
    return jwt.sign(
      {
        sub: user.id,
        username: user.username,
        role: user.role || 'user'
      },
      this.getJwtSecret(),
      { expiresIn: rememberMe ? '30d' : '12h' }
    );
  }

  verifyToken(token) {
    return jwt.verify(token, this.getJwtSecret());
  }

  getUserById(userId) {
    const users = this.readJson(USERS_FILE, []);
    const user = users.find(u => u.id === userId);
    return user ? this.sanitizeUser(user) : null;
  }

  // -------------------------------------------------------------
  // Registration with Email OTP
  // -------------------------------------------------------------
  async requestRegisterOtp(payload) {
    const firstName = String(payload.firstName || '').trim();
    const lastName = String(payload.lastName || '').trim();
    const username = String(payload.username || '').trim();
    const email = String(payload.email || '').trim().toLowerCase();
    const password = String(payload.password || '');
    const confirmPassword = String(payload.confirmPassword || '');

    if (!firstName || !lastName) {
      throw createHttpError(400, 'First name and last name are required.');
    }
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
      throw createHttpError(400, 'Username must be 3–24 characters (letters, numbers, underscore only).');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw createHttpError(400, 'Please enter a valid email address.');
    }
    if (password.length < 6) {
      throw createHttpError(400, 'Password must be at least 6 characters.');
    }
    if (password !== confirmPassword) {
      throw createHttpError(400, 'Passwords do not match.');
    }

    const users = this.readJson(USERS_FILE, []);
    if (users.some(u => u.username.toLowerCase() === username.toLowerCase())) {
      throw createHttpError(409, 'Username is already taken.');
    }
    if (users.some(u => u.email.toLowerCase() === email)) {
      throw createHttpError(409, 'Email is already registered.');
    }

    const otps = this.readJson(OTPS_FILE, {});
    const otpKey = `register:${email}`;
    const existingOtp = otps[otpKey];
    if (existingOtp && (Date.now() - existingOtp.lastSentAt) < OTP_RESEND_COOLDOWN_MS) {
      const waitSec = Math.ceil((OTP_RESEND_COOLDOWN_MS - (Date.now() - existingOtp.lastSentAt)) / 1000);
      throw createHttpError(429, `Please wait ${waitSec}s before requesting another OTP.`);
    }

    const otp = this.generateOtp();
    otps[otpKey] = {
      otpHash: this.hashOtp(otp),
      expiresAt: Date.now() + OTP_EXPIRY_MS,
      attempts: 0,
      lastSentAt: Date.now(),
      pendingUser: {
        firstName,
        lastName,
        username,
        email,
        passwordHash: this.hashPassword(password)
      }
    };
    this.writeJsonAtomic(OTPS_FILE, otps);

    const mailResult = await emailService.sendOtpEmail(email, otp, 'register', firstName);
    return {
      message: mailResult.devFallback
        ? 'OTP generated (SMTP not configured — check server console for OTP).'
        : `Verification OTP sent to ${email}.`,
      email,
      devFallback: mailResult.devFallback
    };
  }

  verifyRegisterOtp({ email, otp }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanOtp = String(otp || '').trim();
    if (!cleanEmail || !/^\d{6}$/.test(cleanOtp)) {
      throw createHttpError(400, 'Valid email and 6-digit OTP are required.');
    }

    const otps = this.readJson(OTPS_FILE, {});
    const otpKey = `register:${cleanEmail}`;
    const record = otps[otpKey];

    if (!record) {
      throw createHttpError(400, 'No pending registration found for this email. Please request a new OTP.');
    }
    if (Date.now() > record.expiresAt) {
      delete otps[otpKey];
      this.writeJsonAtomic(OTPS_FILE, otps);
      throw createHttpError(400, 'OTP has expired. Please request a new OTP.');
    }
    if (record.attempts >= OTP_MAX_ATTEMPTS) {
      delete otps[otpKey];
      this.writeJsonAtomic(OTPS_FILE, otps);
      throw createHttpError(429, 'Too many invalid OTP attempts. Please register again.');
    }

    if (this.hashOtp(cleanOtp) !== record.otpHash) {
      record.attempts += 1;
      this.writeJsonAtomic(OTPS_FILE, otps);
      const remaining = OTP_MAX_ATTEMPTS - record.attempts;
      throw createHttpError(400, `Invalid OTP. ${remaining} attempt(s) remaining.`);
    }

    const users = this.readJson(USERS_FILE, []);
    const pending = record.pendingUser;
    if (users.some(u => u.username.toLowerCase() === pending.username.toLowerCase())) {
      throw createHttpError(409, 'Username is already taken.');
    }
    if (users.some(u => u.email.toLowerCase() === pending.email.toLowerCase())) {
      throw createHttpError(409, 'Email is already registered.');
    }

    const envAdmin = (process.env.ADMIN_USERNAME || '').trim().toLowerCase();
    const isAdmin = (envAdmin && pending.username.toLowerCase() === envAdmin) || users.length === 0 && !envAdmin;

    const newUser = {
      id: 'usr_' + crypto.randomBytes(8).toString('hex'),
      firstName: pending.firstName,
      lastName: pending.lastName,
      username: pending.username,
      email: pending.email,
      passwordHash: pending.passwordHash,
      role: isAdmin ? 'admin' : 'user',
      emailVerified: true,
      createdAt: new Date().toISOString()
    };

    users.push(newUser);
    this.writeJsonAtomic(USERS_FILE, users);

    delete otps[otpKey];
    this.writeJsonAtomic(OTPS_FILE, otps);

    if (isAdmin) {
      this.migrateLegacyDataForUser(newUser.id);
    }

    const token = this.signToken(newUser, false);
    return {
      message: 'Email verified and account created successfully.',
      token,
      user: this.sanitizeUser(newUser)
    };
  }

  // -------------------------------------------------------------
  // Login
  // -------------------------------------------------------------
  login({ username, password, rememberMe = false }) {
    const identifier = String(username || '').trim();
    const pass = String(password || '');

    if (!identifier || !pass) {
      throw createHttpError(400, 'Username and password are required.');
    }

    const users = this.readJson(USERS_FILE, []);
    const user = users.find(
      u => u.username.toLowerCase() === identifier.toLowerCase() || u.email.toLowerCase() === identifier.toLowerCase()
    );

    if (!user) {
      throw createHttpError(404, 'User not registered. Please create an account first.');
    }
    if (!user.emailVerified) {
      throw createHttpError(403, 'Email not verified. Please complete registration first.');
    }
    if (!this.verifyPassword(pass, user.passwordHash)) {
      throw createHttpError(401, 'Invalid username or password.');
    }

    const token = this.signToken(user, Boolean(rememberMe));
    return {
      message: 'Login successful.',
      token,
      rememberMe: Boolean(rememberMe),
      user: this.sanitizeUser(user)
    };
  }

  // -------------------------------------------------------------
  // Forgot Password with Email OTP
  // -------------------------------------------------------------
  async requestPasswordResetOtp(email) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw createHttpError(400, 'Please enter a valid email address.');
    }

    const users = this.readJson(USERS_FILE, []);
    const user = users.find(u => u.email.toLowerCase() === cleanEmail);
    if (!user) {
      throw createHttpError(404, 'Email not registered. No account found with this email.');
    }

    const otps = this.readJson(OTPS_FILE, {});
    const otpKey = `reset:${cleanEmail}`;
    const existingOtp = otps[otpKey];
    if (existingOtp && (Date.now() - existingOtp.lastSentAt) < OTP_RESEND_COOLDOWN_MS) {
      const waitSec = Math.ceil((OTP_RESEND_COOLDOWN_MS - (Date.now() - existingOtp.lastSentAt)) / 1000);
      throw createHttpError(429, `Please wait ${waitSec}s before requesting another OTP.`);
    }

    const otp = this.generateOtp();
    otps[otpKey] = {
      otpHash: this.hashOtp(otp),
      expiresAt: Date.now() + OTP_EXPIRY_MS,
      attempts: 0,
      lastSentAt: Date.now()
    };
    this.writeJsonAtomic(OTPS_FILE, otps);

    const mailResult = await emailService.sendOtpEmail(cleanEmail, otp, 'reset', user.firstName);
    return {
      message: mailResult.devFallback
        ? 'Reset OTP generated (SMTP not configured — check server console for OTP).'
        : `Password reset OTP sent to ${cleanEmail}.`,
      email: cleanEmail,
      devFallback: mailResult.devFallback
    };
  }

  verifyAndResetPassword({ email, otp, newPassword, confirmPassword }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanOtp = String(otp || '').trim();
    const pass = String(newPassword || '');
    const confirm = String(confirmPassword || '');

    if (!cleanEmail || !/^\d{6}$/.test(cleanOtp)) {
      throw createHttpError(400, 'Valid email and 6-digit OTP are required.');
    }
    if (pass.length < 6) {
      throw createHttpError(400, 'New password must be at least 6 characters.');
    }
    if (pass !== confirm) {
      throw createHttpError(400, 'Passwords do not match.');
    }

    const otps = this.readJson(OTPS_FILE, {});
    const otpKey = `reset:${cleanEmail}`;
    const record = otps[otpKey];

    if (!record) {
      throw createHttpError(400, 'No password reset request found. Please request an OTP first.');
    }
    if (Date.now() > record.expiresAt) {
      delete otps[otpKey];
      this.writeJsonAtomic(OTPS_FILE, otps);
      throw createHttpError(400, 'OTP has expired. Please request a new OTP.');
    }
    if (record.attempts >= OTP_MAX_ATTEMPTS) {
      delete otps[otpKey];
      this.writeJsonAtomic(OTPS_FILE, otps);
      throw createHttpError(429, 'Too many invalid OTP attempts. Please request a new OTP.');
    }
    if (this.hashOtp(cleanOtp) !== record.otpHash) {
      record.attempts += 1;
      this.writeJsonAtomic(OTPS_FILE, otps);
      const remaining = OTP_MAX_ATTEMPTS - record.attempts;
      throw createHttpError(400, `Invalid OTP. ${remaining} attempt(s) remaining.`);
    }

    const users = this.readJson(USERS_FILE, []);
    const user = users.find(u => u.email.toLowerCase() === cleanEmail);
    if (!user) {
      throw createHttpError(404, 'Email not registered.');
    }

    user.passwordHash = this.hashPassword(pass);
    user.updatedAt = new Date().toISOString();
    this.writeJsonAtomic(USERS_FILE, users);

    delete otps[otpKey];
    this.writeJsonAtomic(OTPS_FILE, otps);

    return { message: 'Password reset successful. You can now sign in.' };
  }
}

const authService = new AuthService();

function requireAuth(req, res, next) {
  let token = '';
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (req.query && req.query.token) {
    token = String(req.query.token).trim();
  }

  if (!token) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }

  try {
    const payload = authService.verifyToken(token);
    const user = authService.getUserById(payload.sub);
    if (!user) {
      return res.status(401).json({ error: 'Account no longer exists. Please sign in again.' });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin privileges required.' });
  }
  next();
}

module.exports = {
  authService,
  requireAuth,
  requireAdmin
};
