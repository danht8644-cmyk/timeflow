const db = require('../db');

function pad(n) {
  return String(n).padStart(2, '0');
}

function getLocalNowParts(dateObj = new Date()) {
  const date = `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())}`;
  const time = `${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}`;
  const datetime = `${date} ${time}:${pad(dateObj.getSeconds())}`;
  return { date, time, datetime };
}

function parseLocalDateTime(dateStr, timeStr = '00:00') {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const dateParts = dateStr.split('-').map(Number);
  const timeParts = (timeStr || '00:00').split(':').map(Number);
  if (dateParts.length !== 3 || dateParts.some(Number.isNaN)) return null;
  const [y, m, d] = dateParts;
  const hh = Number.isNaN(timeParts[0]) ? 0 : timeParts[0];
  const mm = Number.isNaN(timeParts[1]) ? 0 : timeParts[1];
  return new Date(y, m - 1, d, hh, mm, 0, 0);
}

function isValidDateStr(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isValidTimeStr(value) {
  return typeof value === 'string' && /^\d{2}:\d{2}$/.test(value);
}

function isTaskOverdue(task, nowDate = new Date()) {
  if (!task || task.status === 'done') return false;
  const endDt = parseLocalDateTime(task.end_date, task.end_time || '23:59');
  if (!endDt) return false;
  return endDt.getTime() < nowDate.getTime();
}

function isTaskOnTime(task) {
  if (!task || task.status !== 'done') return false;
  const endDt = parseLocalDateTime(task.end_date, task.end_time || '23:59');
  if (!endDt) return false;
  if (!task.completed_at) return true;
  const normalized = task.completed_at.replace('T', ' ').slice(0, 16);
  const [d, t] = normalized.split(' ');
  const completedDt = parseLocalDateTime(d, t || '00:00');
  if (!completedDt) return true;
  return completedDt.getTime() <= endDt.getTime();
}

function getLastNDates(n, referenceDate = new Date()) {
  const result = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate() - i);
    result.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  }
  return result;
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    is_active: Boolean(user.is_active),
    created_at: user.created_at,
    updated_at: user.updated_at
  };
}

function getUserSettings(userId) {
  db.prepare('INSERT OR IGNORE INTO user_settings (user_id) VALUES (?)').run(userId);
  const row = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId);
  return {
    reminder_enabled: Boolean(row.reminder_enabled),
    reminder_minutes: row.reminder_minutes,
    popup_enabled: Boolean(row.popup_enabled),
    pomodoro_work: row.pomodoro_work,
    pomodoro_short_break: row.pomodoro_short_break,
    pomodoro_long_break: row.pomodoro_long_break,
    pomodoro_auto_switch: Boolean(row.pomodoro_auto_switch),
    pomodoro_sound: Boolean(row.pomodoro_sound)
  };
}

function ensureDueNotificationsForUser(userId, clientNowIso = null) {
  const now = clientNowIso ? new Date(clientNowIso) : new Date();
  if (Number.isNaN(now.getTime())) return [];

  const settings = getUserSettings(userId);
  const tasks = db.prepare(`
    SELECT id, title, end_date, end_time, status
    FROM tasks
    WHERE (assignee_id = ? OR created_by = ?)
      AND status != 'done'
  `).all(userId, userId);

  const insertNotif = db.prepare(`
    INSERT OR IGNORE INTO notifications (user_id, task_id, type, title, message, event_key)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const created = [];
  const leadMs = Math.max(1, Number(settings.reminder_minutes) || 5) * 60 * 1000;

  for (const task of tasks) {
    const endDt = parseLocalDateTime(task.end_date, task.end_time || '23:59');
    if (!endDt) continue;
    const diffMs = endDt.getTime() - now.getTime();

    if (diffMs < 0) {
      const eventKey = `overdue:${task.id}:${task.end_date}:${task.end_time}`;
      const info = insertNotif.run(
        userId,
        task.id,
        'overdue',
        'Công việc quá hạn',
        `“${task.title}” đã quá hạn lúc ${task.end_time} ngày ${task.end_date}.`,
        eventKey
      );
      if (info.changes > 0) {
        created.push({ id: info.lastInsertRowid, type: 'overdue', title: 'Công việc quá hạn', task_id: task.id });
      }
    } else if (settings.reminder_enabled && diffMs <= leadMs) {
      const minsLeft = Math.max(1, Math.ceil(diffMs / 60000));
      const eventKey = `due_soon:${task.id}:${task.end_date}:${task.end_time}`;
      const info = insertNotif.run(
        userId,
        task.id,
        'due_soon',
        'Công việc sắp đến hạn',
        `“${task.title}” sẽ đến hạn trong khoảng ${minsLeft} phút (${task.end_time} ngày ${task.end_date}).`,
        eventKey
      );
      if (info.changes > 0) {
        created.push({ id: info.lastInsertRowid, type: 'due_soon', title: 'Công việc sắp đến hạn', task_id: task.id });
      }
    }
  }

  return created;
}

function attachSubtasks(tasks) {
  if (!tasks.length) return tasks;
  const ids = tasks.map((t) => t.id);
  const placeholders = ids.map(() => '?').join(',');
  const subtasks = db.prepare(`
    SELECT * FROM subtasks
    WHERE task_id IN (${placeholders})
    ORDER BY sort_order ASC, id ASC
  `).all(...ids);

  const byTask = new Map();
  for (const s of subtasks) {
    if (!byTask.has(s.task_id)) byTask.set(s.task_id, []);
    byTask.get(s.task_id).push({
      id: s.id,
      task_id: s.task_id,
      title: s.title,
      is_done: Boolean(s.is_done),
      sort_order: s.sort_order
    });
  }

  return tasks.map((t) => ({
    ...t,
    subtasks: byTask.get(t.id) || []
  }));
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

module.exports = {
  getLocalNowParts,
  parseLocalDateTime,
  isValidDateStr,
  isValidTimeStr,
  isValidEmail,
  isTaskOverdue,
  isTaskOnTime,
  getLastNDates,
  sanitizeUser,
  getUserSettings,
  ensureDueNotificationsForUser,
  attachSubtasks
};
