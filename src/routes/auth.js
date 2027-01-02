const net = require('net');
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { requireAuth, setAuthCookie, clearAuthCookie } = require('../middleware/auth');
const { isValidEmail, sanitizeUser, getUserSettings } = require('../utils/helpers');

const router = express.Router();

// Simple in-memory rate limiting for brute-force protection (A3)
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const REGISTER_WINDOW_MS = 15 * 60 * 1000;
const REGISTER_MAX_ATTEMPTS = 20;

const loginAttempts = new Map();
const registerAttempts = new Map();

// Render sits behind Cloudflare, which overwrites CF-Connecting-IP with the visitor's address.
// Elsewhere the header is ignored because a client could forge it.
function clientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (process.env.RENDER && typeof cf === 'string' && net.isIP(cf)) return cf;
  return req.ip || 'unknown';
}

function pruneOldEntries(store, windowMs) {
  const now = Date.now();
  for (const [key, entry] of store.entries()) {
    if (now - entry.windowStart > windowMs) {
      store.delete(key);
    }
  }
}

function getRateState(store, key, windowMs) {
  const now = Date.now();
  const entry = store.get(key);
  if (!entry || now - entry.windowStart > windowMs) {
    return { count: 0, windowStart: now, resetInSec: Math.ceil(windowMs / 1000) };
  }
  return {
    count: entry.count,
    windowStart: entry.windowStart,
    resetInSec: Math.max(1, Math.ceil((windowMs - (now - entry.windowStart)) / 1000))
  };
}

function recordAttempt(store, key, windowMs) {
  const state = getRateState(store, key, windowMs);
  store.set(key, { count: state.count + 1, windowStart: state.windowStart });
}

router.post('/register', (req, res) => {
  pruneOldEntries(registerAttempts, REGISTER_WINDOW_MS);
  const ipKey = `ip:${clientIp(req)}`;
  const regState = getRateState(registerAttempts, ipKey, REGISTER_WINDOW_MS);
  if (regState.count >= REGISTER_MAX_ATTEMPTS) {
    res.setHeader('Retry-After', String(regState.resetInSec));
    return res.status(429).json({
      error: `Quá nhiều yêu cầu đăng ký. Vui lòng thử lại sau ${Math.ceil(regState.resetInSec / 60)} phút.`
    });
  }
  recordAttempt(registerAttempts, ipKey, REGISTER_WINDOW_MS);

  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  if (name.length < 2) {
    return res.status(400).json({ error: 'Họ tên phải có ít nhất 2 ký tự.' });
  }
  if (!isValidEmail(email)) {
    return res.status(400).json({ error: 'Email không hợp lệ.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Mật khẩu phải có ít nhất 6 ký tự.' });
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    return res.status(409).json({ error: 'Email này đã được sử dụng.' });
  }

  const passwordHash = bcrypt.hashSync(password, 10);
  const info = db.prepare(`
    INSERT INTO users (name, email, password_hash, role, is_active, token_version)
    VALUES (?, ?, ?, 'user', 1, 0)
  `).run(name, email, passwordHash);

  db.prepare('INSERT OR IGNORE INTO user_settings (user_id) VALUES (?)').run(info.lastInsertRowid);

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  setAuthCookie(res, user);

  return res.status(201).json({
    user: sanitizeUser(user),
    settings: getUserSettings(user.id)
  });
});

router.post('/login', (req, res) => {
  pruneOldEntries(loginAttempts, LOGIN_WINDOW_MS);
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const ipKey = `ip:${clientIp(req)}`;
  const pairKey = `ip_email:${clientIp(req)}:${email}`;

  const ipState = getRateState(loginAttempts, ipKey, LOGIN_WINDOW_MS);
  const pairState = getRateState(loginAttempts, pairKey, LOGIN_WINDOW_MS);
  if (pairState.count >= LOGIN_MAX_FAILURES || ipState.count >= LOGIN_MAX_FAILURES * 3) {
    const retrySec = Math.max(pairState.resetInSec, ipState.resetInSec);
    res.setHeader('Retry-After', String(retrySec));
    return res.status(429).json({
      error: `Bạn đã đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ${Math.ceil(retrySec / 60)} phút.`
    });
  }

  if (!email || !password) {
    return res.status(400).json({ error: 'Vui lòng nhập đầy đủ email và mật khẩu.' });
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    recordAttempt(loginAttempts, ipKey, LOGIN_WINDOW_MS);
    recordAttempt(loginAttempts, pairKey, LOGIN_WINDOW_MS);
    return res.status(401).json({ error: 'Email hoặc mật khẩu không chính xác.' });
  }
  if (!user.is_active) {
    return res.status(403).json({ error: 'Tài khoản của bạn đã bị khóa. Vui lòng liên hệ Admin.' });
  }

  loginAttempts.delete(pairKey);
  setAuthCookie(res, user);
  return res.json({
    user: sanitizeUser(user),
    settings: getUserSettings(user.id)
  });
});

router.post('/logout', (req, res) => {
  clearAuthCookie(res);
  return res.json({ message: 'Đã đăng xuất.' });
});

router.get('/me', requireAuth, (req, res) => {
  return res.json({
    user: req.user,
    settings: getUserSettings(req.user.id)
  });
});

router.put('/profile', requireAuth, (req, res) => {
  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();

  if (name.length < 2) {
    return res.status(400).json({ error: 'Họ tên phải có ít nhất 2 ký tự.' });
  }
  if (!isValidEmail(email)) {
    return res.status(400).json({ error: 'Email không hợp lệ.' });
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, req.user.id);
  if (existing) {
    return res.status(409).json({ error: 'Email này đã được sử dụng bởi tài khoản khác.' });
  }

  db.prepare(`
    UPDATE users
    SET name = ?, email = ?, updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(name, email, req.user.id);

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  return res.json({ user: sanitizeUser(updated) });
});

router.put('/password', requireAuth, (req, res) => {
  const currentPassword = String(req.body?.current_password || '');
  const newPassword = String(req.body?.new_password || '');

  if (newPassword.length < 6) {
    return res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(currentPassword, user.password_hash)) {
    return res.status(400).json({ error: 'Mật khẩu hiện tại không đúng.' });
  }

  const newHash = bcrypt.hashSync(newPassword, 10);
  db.prepare(`
    UPDATE users
    SET password_hash = ?,
        token_version = token_version + 1,
        updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(newHash, req.user.id);

  // Re-issue cookie for the current device so other old sessions are logged out (C2)
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  setAuthCookie(res, updated);

  return res.json({ message: 'Đã đổi mật khẩu thành công. Các thiết bị khác đã được đăng xuất.' });
});

module.exports = router;
