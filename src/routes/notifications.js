const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { ensureDueNotificationsForUser } = require('../utils/helpers');

const router = express.Router();

router.get('/', requireAuth, (req, res) => {
  const clientNow = req.query.client_now ? String(req.query.client_now) : null;
  const newlyCreated = ensureDueNotificationsForUser(req.user.id, clientNow);

  const notifications = db.prepare(`
    SELECT n.*, t.title AS task_title
    FROM notifications n
    LEFT JOIN tasks t ON t.id = n.task_id
    WHERE n.user_id = ? AND n.is_dismissed = 0
    ORDER BY n.created_at DESC, n.id DESC
    LIMIT 100
  `).all(req.user.id).map((n) => ({
    ...n,
    is_read: Boolean(n.is_read),
    is_dismissed: Boolean(n.is_dismissed)
  }));

  const unreadCount = db.prepare(
    'SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0 AND is_dismissed = 0'
  ).get(req.user.id).count;

  return res.json({
    notifications,
    unread_count: unreadCount,
    newly_created: newlyCreated
  });
});

router.patch('/read-all', requireAuth, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_dismissed = 0').run(req.user.id);
  return res.json({ message: 'Đã đánh dấu tất cả là đã đọc.' });
});

router.patch('/:id/read', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT id FROM notifications WHERE id = ? AND user_id = ? AND is_dismissed = 0').get(id, req.user.id);
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy thông báo.' });
  }
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(id);
  return res.json({ message: 'Đã đánh dấu đã đọc.' });
});

router.delete('/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT id, event_key FROM notifications WHERE id = ? AND user_id = ?').get(id, req.user.id);
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy thông báo.' });
  }
  // Soft-delete event-keyed notifications (overdue/due_soon) so they are NOT re-created on next reload (B5)
  if (existing.event_key) {
    db.prepare('UPDATE notifications SET is_dismissed = 1, is_read = 1 WHERE id = ? AND user_id = ?').run(id, req.user.id);
  } else {
    db.prepare('DELETE FROM notifications WHERE id = ? AND user_id = ?').run(id, req.user.id);
  }
  return res.json({ message: 'Đã xóa thông báo.' });
});

module.exports = router;
