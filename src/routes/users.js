const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { requireAuth, requireAdmin, setAuthCookie } = require('../middleware/auth');
const { isValidEmail, sanitizeUser, getLocalNowParts } = require('../utils/helpers');

const router = express.Router();

router.get('/assignees', requireAuth, (req, res) => {
  if (req.user.role === 'admin') {
    const users = db.prepare(`
      SELECT id, name, email, role, is_active
      FROM users
      ORDER BY is_active DESC, role DESC, name ASC
    `).all();
    return res.json({ users: users.map(sanitizeUser) });
  }
  return res.json({ users: [req.user] });
});

router.get('/', requireAuth, requireAdmin, (req, res) => {
  const users = db.prepare(`
    SELECT u.*,
      (SELECT COUNT(*) FROM tasks t WHERE t.assignee_id = u.id) AS assigned_count,
      (SELECT COUNT(*) FROM tasks t WHERE t.assignee_id = u.id AND t.status = 'done') AS done_count
    FROM users u
    ORDER BY u.role DESC, u.created_at DESC
  `).all();

  return res.json({
    users: users.map((u) => ({
      ...sanitizeUser(u),
      assigned_count: u.assigned_count,
      done_count: u.done_count
    }))
  });
});

router.post('/', requireAuth, requireAdmin, (req, res) => {
  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const role = req.body?.role === 'admin' ? 'admin' : 'user';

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
    return res.status(409).json({ error: 'Email này đã tồn tại.' });
  }

  const nowDatetime = getLocalNowParts().datetime;
  const hash = bcrypt.hashSync(password, 10);
  const info = db.prepare(`
    INSERT INTO users (name, email, password_hash, role, is_active, token_version, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 0, ?, ?)
  `).run(name, email, hash, role, nowDatetime, nowDatetime);

  db.prepare('INSERT OR IGNORE INTO user_settings (user_id, updated_at) VALUES (?, ?)').run(info.lastInsertRowid, nowDatetime);
  const created = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ user: sanitizeUser(created) });
});

router.put('/:id', requireAuth, requireAdmin, (req, res) => {
  const userId = Number(req.params.id);
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!target) {
    return res.status(404).json({ error: 'Không tìm thấy thành viên.' });
  }

  const name = String(req.body?.name ?? target.name).trim();
  const email = String(req.body?.email ?? target.email).trim().toLowerCase();
  const role = req.body?.role ? (req.body.role === 'admin' ? 'admin' : 'user') : target.role;
  const newPassword = req.body?.password ? String(req.body.password) : '';

  if (name.length < 2) {
    return res.status(400).json({ error: 'Họ tên phải có ít nhất 2 ký tự.' });
  }
  if (!isValidEmail(email)) {
    return res.status(400).json({ error: 'Email không hợp lệ.' });
  }
  if (userId === req.user.id && role !== 'admin') {
    return res.status(400).json({ error: 'Bạn không thể tự hạ quyền Admin của chính mình.' });
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, userId);
  if (existing) {
    return res.status(409).json({ error: 'Email này đã được sử dụng.' });
  }

  const nowDatetime = getLocalNowParts().datetime;
  if (newPassword) {
    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
    }
    const hash = bcrypt.hashSync(newPassword, 10);
    db.prepare(`
      UPDATE users
      SET name = ?, email = ?, role = ?, password_hash = ?,
          token_version = token_version + 1,
          updated_at = ?
      WHERE id = ?
    `).run(name, email, role, hash, nowDatetime, userId);
  } else {
    db.prepare(`
      UPDATE users
      SET name = ?, email = ?, role = ?, updated_at = ?
      WHERE id = ?
    `).run(name, email, role, nowDatetime, userId);
  }

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  // Item 12: Re-issue cookie when Admin changes their own password so they stay signed in on this device
  if (newPassword && userId === req.user.id) {
    setAuthCookie(res, updated);
  }
  return res.json({ user: sanitizeUser(updated) });
});

router.patch('/:id/status', requireAuth, requireAdmin, (req, res) => {
  const userId = Number(req.params.id);
  if (userId === req.user.id) {
    return res.status(400).json({ error: 'Bạn không thể tự khóa tài khoản của chính mình.' });
  }
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!target) {
    return res.status(404).json({ error: 'Không tìm thấy thành viên.' });
  }
  const isActive = req.body?.is_active ? 1 : 0;
  const nowDatetime = getLocalNowParts().datetime;
  db.prepare(`
    UPDATE users
    SET is_active = ?,
        token_version = CASE WHEN ? = 0 THEN token_version + 1 ELSE token_version END,
        updated_at = ?
    WHERE id = ?
  `).run(isActive, isActive, nowDatetime, userId);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  return res.json({ user: sanitizeUser(updated) });
});

router.patch('/:id/role', requireAuth, requireAdmin, (req, res) => {
  const userId = Number(req.params.id);
  const role = req.body?.role === 'admin' ? 'admin' : 'user';
  if (userId === req.user.id && role !== 'admin') {
    return res.status(400).json({ error: 'Bạn không thể tự hạ quyền Admin của chính mình.' });
  }
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!target) {
    return res.status(404).json({ error: 'Không tìm thấy thành viên.' });
  }
  const nowDatetime = getLocalNowParts().datetime;
  db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(role, nowDatetime, userId);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  return res.json({ user: sanitizeUser(updated) });
});

module.exports = router;
