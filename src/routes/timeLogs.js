const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { getLocalNowParts, isValidDateStr } = require('../utils/helpers');

const router = express.Router();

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
  const type = req.body?.type === 'break' ? 'break' : 'work';
  const source = req.body?.source === 'pomodoro' ? 'pomodoro' : 'tracker';
  const durationSeconds = Math.round(Number(req.body?.duration_seconds) || 0);
  const logDate = isValidDateStr(req.body?.log_date) ? req.body.log_date : getLocalNowParts().date;
  const note = String(req.body?.note || '').trim();
  const createNotification = Boolean(req.body?.notify);

  if (durationSeconds < 1 || durationSeconds > 86400) {
    return res.status(400).json({ error: 'Thời lượng phiên làm việc không hợp lệ.' });
  }

  const clientId = typeof req.body?.client_id === 'string' ? req.body.client_id.slice(0, 80) || null : null;
  if (clientId) {
    const saved = db.prepare('SELECT * FROM time_logs WHERE user_id = ? AND client_id = ?').get(req.user.id, clientId);
    if (saved) return res.json({ log: saved, duplicate: true });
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

  const info = db.prepare(`
    INSERT INTO time_logs (user_id, task_id, type, source, duration_seconds, log_date, note, client_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(req.user.id, taskId, type, source, durationSeconds, logDate, note, clientId);

  if (source === 'pomodoro' && createNotification) {
    const mins = Math.max(1, Math.round(durationSeconds / 60));
    const title = type === 'work' ? 'Hoàn thành phiên Pomodoro' : 'Kết thúc giờ nghỉ Pomodoro';
    const msg = type === 'work'
      ? `Bạn đã hoàn thành ${mins} phút tập trung${taskTitle ? ` cho “${taskTitle}”` : ''}.`
      : `Đã hết ${mins} phút nghỉ ngơi. Sẵn sàng cho phiên làm việc tiếp theo!`;
    db.prepare(`
      INSERT INTO notifications (user_id, task_id, type, title, message)
      VALUES (?, ?, 'pomodoro', ?, ?)
    `).run(req.user.id, taskId, title, msg);
  }

  const created = db.prepare(`
    SELECT l.*, u.name AS user_name, t.title AS task_title
    FROM time_logs l
    JOIN users u ON u.id = l.user_id
    LEFT JOIN tasks t ON t.id = l.task_id
    WHERE l.id = ?
  `).get(info.lastInsertRowid);

  return res.status(201).json({ log: created });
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
