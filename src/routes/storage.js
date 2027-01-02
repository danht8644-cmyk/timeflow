const express = require('express');
const db = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { attachSubtasks, isValidDateStr, isValidTimeStr, parseWallClockMs, getLocalNowParts } = require('../utils/helpers');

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

  const today = getLocalNowParts().date;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="timeflow-backup-${today}.json"`);
  return res.send(JSON.stringify(payload, null, 2));
});

function validateImportStructure(raw) {
  if (Array.isArray(raw)) {
    const looksLikeTasks = raw.every((item) => item && typeof item === 'object' && (item.title || item.name));
    if (!looksLikeTasks) {
      return { error: 'Mảng JSON không đúng cấu trúc danh sách công việc TimeFlow.' };
    }
    return { tasksInput: raw, logsInput: [] };
  }
  if (!raw || typeof raw !== 'object') {
    return { error: 'Dữ liệu JSON không hợp lệ.' };
  }
  const hasTasksArray = Array.isArray(raw.tasks);
  const hasLogsArray = Array.isArray(raw.time_logs);
  if (!hasTasksArray && !hasLogsArray) {
    return { error: 'File JSON không đúng định dạng sao lưu TimeFlow (thiếu mảng "tasks" hoặc "time_logs").' };
  }
  if (raw.app && raw.app !== 'TimeFlow') {
    return { error: 'File JSON không phải bản sao lưu của TimeFlow.' };
  }
  return {
    tasksInput: hasTasksArray ? raw.tasks : [],
    logsInput: hasLogsArray ? raw.time_logs : []
  };
}

router.post('/import', requireAuth, requireAdmin, (req, res) => {
  const mode = req.body?.mode === 'overwrite' ? 'overwrite' : 'merge';
  const raw = req.body?.data;

  // A2: Strictly validate structure BEFORE starting any destructive transaction
  const parsed = validateImportStructure(raw);
  if (parsed.error) {
    return res.status(400).json({ error: parsed.error });
  }
  const { tasksInput, logsInput } = parsed;

  const todayDefault = getLocalNowParts().date;
  const nowDatetime = getLocalNowParts().datetime;

  const normalizedTasks = [];
  let skippedTasks = 0;
  for (const t of tasksInput) {
    if (!t || typeof t !== 'object') {
      skippedTasks += 1;
      continue;
    }
    const title = String(t.title || t.name || '').trim();
    const category = String(t.category || 'Chung').trim() || 'Chung';
    const priority = ['high', 'medium', 'low'].includes(t.priority) ? t.priority : 'medium';
    const status = ['pending', 'doing', 'done'].includes(t.status) ? t.status : 'pending';
    const startDate = isValidDateStr(t.start_date) ? t.start_date : (isValidDateStr(t.start) ? t.start : todayDefault);
    const endDate = isValidDateStr(t.end_date) ? t.end_date : (isValidDateStr(t.end) ? t.end : startDate);
    const startTime = isValidTimeStr(t.start_time) ? t.start_time : (isValidTimeStr(t.timeStart) ? t.timeStart : '09:00');
    const endTime = isValidTimeStr(t.end_time) ? t.end_time : (isValidTimeStr(t.timeEnd) ? t.timeEnd : '17:00');
    const note = String(t.note || '').trim();

    const startMs = parseWallClockMs(startDate, startTime);
    const endMs = parseWallClockMs(endDate, endTime);
    if (!title || startMs === null || endMs === null || endMs < startMs) {
      skippedTasks += 1;
      continue;
    }
    normalizedTasks.push({
      rawId: t.id,
      title,
      category,
      priority,
      status,
      startDate,
      endDate,
      startTime,
      endTime,
      note,
      assigneeEmail: t.assignee_email,
      assigneeId: t.assignee_id,
      creatorEmail: t.creator_email,
      creatorId: t.created_by,
      completedAt: status === 'done' ? (t.completed_at || nowDatetime) : null,
      subtasks: Array.isArray(t.subtasks) ? t.subtasks : []
    });
  }

  // Item 5: Overwrite mode must contain at least one valid task so empty backup files never wipe data
  if (mode === 'overwrite' && normalizedTasks.length === 0) {
    return res.status(400).json({
      error: 'Chế độ Ghi đè yêu cầu ít nhất 1 công việc hợp lệ trong file. Nếu muốn xóa toàn bộ dữ liệu, hãy dùng nút “Xóa dữ liệu”.'
    });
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

    const findDupTask = db.prepare(`
      SELECT id FROM tasks
      WHERE title = ? AND start_date = ? AND end_date = ? AND start_time = ? AND end_time = ? AND assignee_id = ?
    `);
    const insertTask = db.prepare(`
      INSERT INTO tasks (title, category, priority, status, start_date, end_date, start_time, end_time, note, created_by, assignee_id, completed_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertSub = db.prepare('INSERT INTO subtasks (task_id, title, is_done, sort_order, created_at) VALUES (?, ?, ?, ?, ?)');

    for (const t of normalizedTasks) {
      const assigneeId = resolveUserId(t.assigneeEmail, t.assigneeId, req.user.id);
      const createdBy = resolveUserId(t.creatorEmail, t.creatorId, req.user.id);

      if (mode === 'merge') {
        const dup = findDupTask.get(t.title, t.startDate, t.endDate, t.startTime, t.endTime, assigneeId);
        if (dup) {
          if (t.rawId) oldToNewTaskId.set(Number(t.rawId), dup.id);
          skippedTasks += 1;
          continue;
        }
      }

      const info = insertTask.run(
        t.title, t.category, t.priority, t.status,
        t.startDate, t.endDate, t.startTime, t.endTime,
        t.note, createdBy, assigneeId, t.completedAt,
        nowDatetime, nowDatetime
      );
      const newTaskId = Number(info.lastInsertRowid);
      if (t.rawId) oldToNewTaskId.set(Number(t.rawId), newTaskId);

      t.subtasks.forEach((s, idx) => {
        const sTitle = String(s?.title || '').trim();
        if (sTitle) {
          insertSub.run(newTaskId, sTitle, s?.is_done ? 1 : 0, idx, nowDatetime);
        }
      });
      importedTasks += 1;
    }

    let importedLogs = 0;
    let skippedLogs = 0;
    // A4: Deduplicate time_logs in merge mode (comparing created_at when available, plus full key)
    const findDupLog = db.prepare(`
      SELECT id FROM time_logs
      WHERE user_id = ?
        AND COALESCE(task_id, -1) = COALESCE(?, -1)
        AND type = ?
        AND source = ?
        AND duration_seconds = ?
        AND log_date = ?
        AND note = ?
        AND created_at = ?
    `);
    const findDupLogNoTs = db.prepare(`
      SELECT id FROM time_logs
      WHERE user_id = ?
        AND COALESCE(task_id, -1) = COALESCE(?, -1)
        AND type = ?
        AND source = ?
        AND duration_seconds = ?
        AND log_date = ?
        AND note = ?
    `);
    const insertLog = db.prepare(`
      INSERT INTO time_logs (user_id, task_id, type, source, duration_seconds, log_date, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const l of logsInput) {
      const duration = Math.round(Number(l?.duration_seconds) || 0);
      if (duration < 1 || duration > 86400) {
        skippedLogs += 1;
        continue;
      }
      const logDate = isValidDateStr(l?.log_date) ? l.log_date : todayDefault;
      const type = l?.type === 'break' ? 'break' : 'work';
      const source = l?.source === 'pomodoro' ? 'pomodoro' : 'tracker';
      const userId = resolveUserId(l?.user_email, l?.user_id, req.user.id);
      const mappedTaskId = l?.task_id && oldToNewTaskId.has(Number(l.task_id)) ? oldToNewTaskId.get(Number(l.task_id)) : null;
      const note = String(l?.note || '').trim();
      const createdAt = typeof l?.created_at === 'string' && l.created_at.trim() ? l.created_at.trim() : null;

      if (mode === 'merge') {
        const dup = createdAt
          ? findDupLog.get(userId, mappedTaskId, type, source, duration, logDate, note, createdAt)
          : findDupLogNoTs.get(userId, mappedTaskId, type, source, duration, logDate, note);
        if (dup) {
          skippedLogs += 1;
          continue;
        }
      }

      insertLog.run(userId, mappedTaskId, type, source, duration, logDate, note, createdAt || nowDatetime);
      importedLogs += 1;
    }

    return { importedTasks, skippedTasks, importedLogs, skippedLogs };
  });

  const result = tx();
  return res.json({
    message: mode === 'overwrite'
      ? `Đã ghi đè dữ liệu: nhập ${result.importedTasks} công việc và ${result.importedLogs} phiên thời gian.`
      : `Đã gộp dữ liệu: thêm ${result.importedTasks} công việc (bỏ qua ${result.skippedTasks} trùng/lỗi) và ${result.importedLogs} phiên thời gian (bỏ qua ${result.skippedLogs} trùng/lỗi).`,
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
