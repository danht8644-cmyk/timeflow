const express = require('express');
const db = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { attachSubtasks, isValidDateStr, isValidTimeStr, parseLocalDateTime } = require('../utils/helpers');

const router = express.Router();

router.get('/export', requireAuth, (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const taskRows = isAdmin
    ? db.prepare(`
        SELECT t.*, u1.email AS assignee_email, u2.email AS creator_email
        FROM tasks t
        JOIN users u1 ON u1.id = t.assignee_id
        JOIN users u2 ON u2.id = t.created_by
        ORDER BY t.id ASC
      `).all()
    : db.prepare(`
        SELECT t.*, u1.email AS assignee_email, u2.email AS creator_email
        FROM tasks t
        JOIN users u1 ON u1.id = t.assignee_id
        JOIN users u2 ON u2.id = t.created_by
        WHERE t.created_by = ? OR t.assignee_id = ?
        ORDER BY t.id ASC
      `).all(req.user.id, req.user.id);

  const tasks = attachSubtasks(taskRows);
  const timeLogs = isAdmin
    ? db.prepare(`
        SELECT l.*, u.email AS user_email
        FROM time_logs l
        JOIN users u ON u.id = l.user_id
        ORDER BY l.id ASC
      `).all()
    : db.prepare(`
        SELECT l.*, u.email AS user_email
        FROM time_logs l
        JOIN users u ON u.id = l.user_id
        WHERE l.user_id = ?
        ORDER BY l.id ASC
      `).all(req.user.id);

  const payload = {
    app: 'TimeFlow',
    version: 2,
    scope: isAdmin ? 'team' : 'personal',
    exported_at: new Date().toISOString(),
    exported_by: req.user.email,
    tasks,
    time_logs: timeLogs
  };

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="timeflow-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  return res.send(JSON.stringify(payload, null, 2));
});

router.post('/import', requireAuth, requireAdmin, (req, res) => {
  const mode = req.body?.mode === 'overwrite' ? 'overwrite' : 'merge';
  const raw = req.body?.data;

  let tasksInput = [];
  let logsInput = [];

  if (Array.isArray(raw)) {
    tasksInput = raw;
  } else if (raw && typeof raw === 'object') {
    tasksInput = Array.isArray(raw.tasks) ? raw.tasks : [];
    logsInput = Array.isArray(raw.time_logs) ? raw.time_logs : [];
  } else {
    return res.status(400).json({ error: 'Dữ liệu JSON không hợp lệ.' });
  }

  const usersByEmail = new Map(
    db.prepare('SELECT id, email FROM users').all().map((u) => [u.email.toLowerCase(), u.id])
  );
  const userIds = new Set(db.prepare('SELECT id FROM users').all().map((u) => u.id));

  function resolveUserId(email, id, fallback) {
    if (email && usersByEmail.has(String(email).toLowerCase())) {
      return usersByEmail.get(String(email).toLowerCase());
    }
    if (id && userIds.has(Number(id))) return Number(id);
    return fallback;
  }

  const tx = db.transaction(() => {
    if (mode === 'overwrite') {
      db.prepare('DELETE FROM notifications').run();
      db.prepare('DELETE FROM time_logs').run();
      db.prepare('DELETE FROM subtasks').run();
      db.prepare('DELETE FROM tasks').run();
    }

    const oldToNewTaskId = new Map();
    let importedTasks = 0;
    let skippedTasks = 0;

    const findDup = db.prepare(`
      SELECT id FROM tasks
      WHERE title = ? AND start_date = ? AND end_date = ? AND start_time = ? AND end_time = ? AND assignee_id = ?
    `);
    const insertTask = db.prepare(`
      INSERT INTO tasks (title, category, priority, status, start_date, end_date, start_time, end_time, note, created_by, assignee_id, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertSub = db.prepare('INSERT INTO subtasks (task_id, title, is_done, sort_order) VALUES (?, ?, ?, ?)');

    for (const t of tasksInput) {
      const title = String(t?.title || t?.name || '').trim();
      const category = String(t?.category || 'Chung').trim() || 'Chung';
      const priority = ['high', 'medium', 'low'].includes(t?.priority) ? t.priority : 'medium';
      const status = ['pending', 'doing', 'done'].includes(t?.status) ? t.status : 'pending';
      const startDate = isValidDateStr(t?.start_date) ? t.start_date : (isValidDateStr(t?.start) ? t.start : new Date().toISOString().slice(0, 10));
      const endDate = isValidDateStr(t?.end_date) ? t.end_date : (isValidDateStr(t?.end) ? t.end : startDate);
      const startTime = isValidTimeStr(t?.start_time) ? t.start_time : (isValidTimeStr(t?.timeStart) ? t.timeStart : '09:00');
      const endTime = isValidTimeStr(t?.end_time) ? t.end_time : (isValidTimeStr(t?.timeEnd) ? t.timeEnd : '17:00');
      const note = String(t?.note || '').trim();

      const startDt = parseLocalDateTime(startDate, startTime);
      const endDt = parseLocalDateTime(endDate, endTime);
      if (!title || !startDt || !endDt || endDt.getTime() < startDt.getTime()) {
        skippedTasks += 1;
        continue;
      }

      const assigneeId = resolveUserId(t?.assignee_email, t?.assignee_id, req.user.id);
      const createdBy = resolveUserId(t?.creator_email, t?.created_by, req.user.id);

      if (mode === 'merge') {
        const dup = findDup.get(title, startDate, endDate, startTime, endTime, assigneeId);
        if (dup) {
          if (t?.id) oldToNewTaskId.set(Number(t.id), dup.id);
          skippedTasks += 1;
          continue;
        }
      }

      const completedAt = status === 'done' ? (t?.completed_at || new Date().toISOString().slice(0, 19).replace('T', ' ')) : null;
      const info = insertTask.run(title, category, priority, status, startDate, endDate, startTime, endTime, note, createdBy, assigneeId, completedAt);
      const newTaskId = Number(info.lastInsertRowid);
      if (t?.id) oldToNewTaskId.set(Number(t.id), newTaskId);

      if (Array.isArray(t?.subtasks)) {
        t.subtasks.forEach((s, idx) => {
          const sTitle = String(s?.title || '').trim();
          if (sTitle) {
            insertSub.run(newTaskId, sTitle, s?.is_done ? 1 : 0, idx);
          }
        });
      }
      importedTasks += 1;
    }

    let importedLogs = 0;
    const insertLog = db.prepare(`
      INSERT INTO time_logs (user_id, task_id, type, source, duration_seconds, log_date, note)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    for (const l of logsInput) {
      const duration = Math.round(Number(l?.duration_seconds) || 0);
      if (duration < 1 || duration > 86400) continue;
      const logDate = isValidDateStr(l?.log_date) ? l.log_date : new Date().toISOString().slice(0, 10);
      const type = l?.type === 'break' ? 'break' : 'work';
      const source = l?.source === 'pomodoro' ? 'pomodoro' : 'tracker';
      const userId = resolveUserId(l?.user_email, l?.user_id, req.user.id);
      const mappedTaskId = l?.task_id && oldToNewTaskId.has(Number(l.task_id)) ? oldToNewTaskId.get(Number(l.task_id)) : null;
      insertLog.run(userId, mappedTaskId, type, source, duration, logDate, String(l?.note || '').trim());
      importedLogs += 1;
    }

    return { importedTasks, skippedTasks, importedLogs };
  });

  const result = tx();
  return res.json({
    message: mode === 'overwrite'
      ? `Đã ghi đè dữ liệu: nhập ${result.importedTasks} công việc và ${result.importedLogs} phiên thời gian.`
      : `Đã gộp dữ liệu: thêm ${result.importedTasks} công việc (bỏ qua ${result.skippedTasks} trùng/lỗi) và ${result.importedLogs} phiên thời gian.`,
    ...result
  });
});

router.delete('/clear', requireAuth, requireAdmin, (req, res) => {
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM notifications').run();
    db.prepare('DELETE FROM time_logs').run();
    db.prepare('DELETE FROM subtasks').run();
    db.prepare('DELETE FROM tasks').run();
  });
  tx();
  return res.json({ message: 'Đã xóa toàn bộ dữ liệu công việc, lịch sử thời gian và thông báo.' });
});

module.exports = router;
