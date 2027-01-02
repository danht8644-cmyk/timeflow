const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { getLocalNowParts, isValidDateStr } = require('../utils/helpers');

const router = express.Router();

const SELECT_LOG_BY_ID = `
  SELECT l.*, u.name AS user_name, t.title AS task_title
  FROM time_logs l
  JOIN users u ON u.id = l.user_id
  LEFT JOIN tasks t ON t.id = l.task_id
  WHERE l.id = ?
`;

router.get('/', requireAuth, (req, res) => {
  const { start_date, end_date, source } = req.query;
  const conditions = [];
  const params = [];

  if (req.user.role !== 'admin') {
    conditions.push('l.user_id = ?');
    params.push(req.user.id);
  }
  if (start_date && isValidDateStr(String(start_date))) {
    conditions.push('l.log_date >= ?');
    params.push(String(start_date));
  }
  if (end_date && isValidDateStr(String(end_date))) {
    conditions.push('l.log_date <= ?');
    params.push(String(end_date));
  }
  if (source && ['pomodoro', 'tracker'].includes(String(source))) {
    conditions.push('l.source = ?');
    params.push(String(source));
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const logs = db.prepare(`
    SELECT l.*, u.name AS user_name, t.title AS task_title
    FROM time_logs l
    JOIN users u ON u.id = l.user_id
    LEFT JOIN tasks t ON t.id = l.task_id
    ${where}
    ORDER BY l.log_date DESC, l.created_at DESC
    LIMIT 200
  `).all(...params);

  return res.json({ logs });
});

router.post('/', requireAuth, (req, res) => {
  const nowParts = getLocalNowParts();
  const type = req.body?.type === 'break' ? 'break' : 'work';
  const source = req.body?.source === 'pomodoro' ? 'pomodoro' : 'tracker';
  const durationSeconds = Math.round(Number(req.body?.duration_seconds) || 0);
  const logDate = isValidDateStr(req.body?.log_date) ? req.body.log_date : nowParts.date;
  const note = String(req.body?.note || '').trim();
  const rawSessionKey = req.body?.session_key ? String(req.body.session_key).trim().slice(0, 128) : '';
  const sessionKey = rawSessionKey || null;
  const createNotification = Boolean(req.body?.notify);

  if (durationSeconds < 1 || durationSeconds > 86400) {
    return res.status(400).json({ error: 'Thời lượng phiên làm việc không hợp lệ (1 giây đến 24 giờ).' });
  }

  let taskId = null;
  let taskTitle = null;
  if (req.body?.task_id) {
    const task = db.prepare('SELECT id, title, created_by, assignee_id FROM tasks WHERE id = ?').get(Number(req.body.task_id));
    if (!task) {
      return res.status(400).json({ error: 'Công việc được chọn không tồn tại.' });
    }
    if (req.user.role !== 'admin' && task.created_by !== req.user.id && task.assignee_id !== req.user.id) {
      return res.status(403).json({ error: 'Bạn không có quyền gắn thời gian vào công việc này.' });
    }
    taskId = task.id;
    taskTitle = task.title;
  }

  // Item 3: Deduplicate concurrent saves from multiple tabs using (user_id, session_key)
  if (sessionKey) {
    const existing = db.prepare('SELECT id FROM time_logs WHERE user_id = ? AND session_key = ?').get(req.user.id, sessionKey);
    if (existing) {
      return res.json({ log: db.prepare(SELECT_LOG_BY_ID).get(existing.id), duplicate: true });
    }
  }

  const info = db.prepare(`
    INSERT OR IGNORE INTO time_logs (user_id, task_id, type, source, duration_seconds, log_date, note, session_key, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(req.user.id, taskId, type, source, durationSeconds, logDate, note, sessionKey, nowParts.datetime);

  if (info.changes === 0 && sessionKey) {
    const existing = db.prepare('SELECT id FROM time_logs WHERE user_id = ? AND session_key = ?').get(req.user.id, sessionKey);
    if (existing) {
      return res.json({ log: db.prepare(SELECT_LOG_BY_ID).get(existing.id), duplicate: true });
    }
  }

  if (source === 'pomodoro' && createNotification) {
    const mins = Math.max(1, Math.round(durationSeconds / 60));
    const title = type === 'work' ? 'Hoàn thành phiên Pomodoro' : 'Kết thúc giờ nghỉ Pomodoro';
    const msg = type === 'work'
      ? `Bạn đã hoàn thành ${mins} phút tập trung${taskTitle ? ` cho “${taskTitle}”` : ''}.`
      : `Đã hết ${mins} phút nghỉ ngơi. Sẵn sàng cho phiên làm việc tiếp theo!`;
    db.prepare(`
      INSERT INTO notifications (user_id, task_id, type, title, message, created_at)
      VALUES (?, ?, 'pomodoro', ?, ?, ?)
    `).run(req.user.id, taskId, title, msg, nowParts.datetime);
  }

  const created = db.prepare(SELECT_LOG_BY_ID).get(info.lastInsertRowid);
  return res.status(201).json({ log: created, duplicate: false });
});

router.delete('/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM time_logs WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy bản ghi thời gian.' });
  }
  if (req.user.role !== 'admin' && existing.user_id !== req.user.id) {
    return res.status(403).json({ error: 'Bạn không có quyền xóa bản ghi này.' });
  }
  db.prepare('DELETE FROM time_logs WHERE id = ?').run(id);
  return res.json({ message: 'Đã xóa bản ghi thời gian.' });
});

module.exports = router;
