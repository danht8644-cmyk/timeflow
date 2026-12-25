const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { requireAuth, setAuthCookie, clearAuthCookie } = require('../middleware/auth');
const { isValidEmail, sanitizeUser, getUserSettings } = require('../utils/helpers');

const router = express.Router();

router.post('/register', (req, res) => {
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
    INSERT INTO users (name, email, password_hash, role, is_active)
    VALUES (?, ?, ?, 'user', 1)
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
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  if (!email || !password) {
    return res.status(400).json({ error: 'Vui lòng nhập đầy đủ email và mật khẩu.' });
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'Email hoặc mật khẩu không chính xác.' });
  }
  if (!user.is_active) {
    return res.status(403).json({ error: 'Tài khoản của bạn đã bị khóa. Vui lòng liên hệ Admin.' });
  }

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
    SET password_hash = ?, updated_at = datetime('now', 'localtime')
    WHERE id = ?
  `).run(newHash, req.user.id);

  return res.json({ message: 'Đã đổi mật khẩu thành công.' });
});

module.exports = router;
