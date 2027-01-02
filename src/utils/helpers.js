const db = require('../db');
const config = require('../config');

function pad(n) {
  return String(n).padStart(2, '0');
}

function getTzParts(dateObj = new Date(), timeZone = config.appTimeZone) {
  const safeDate = dateObj instanceof Date && !Number.isNaN(dateObj.getTime()) ? dateObj : new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const map = {};
  for (const part of fmt.formatToParts(safeDate)) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  const date = `${map.year}-${map.month}-${map.day}`;
  const time = `${hour}:${map.minute}`;
  const datetime = `${date} ${time}:${map.second}`;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(hour),
    minute: Number(map.minute),
    second: Number(map.second),
    date,
    time,
    datetime
  };
}

function getLocalNowParts(dateObj = new Date()) {
  return getTzParts(dateObj, config.appTimeZone);
}

// Parse wall-clock date/time as UTC epoch ms so comparisons are completely immune to host OS timezone (UTC vs UTC+7).
function parseWallClockMs(dateStr, timeStr = '00:00') {
  if (!isValidDateStr(dateStr)) return null;
  const safeTime = isValidTimeStr(timeStr) ? timeStr : '00:00';
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = safeTime.split(':').map(Number);
  return Date.UTC(y, m - 1, d, hh, mm, 0, 0);
}

function parseLocalDateTime(dateStr, timeStr = '00:00') {
  const ms = parseWallClockMs(dateStr, timeStr);
  if (ms === null) return null;
  return new Date(ms);
}

function getNowWallClockMs(referenceDate = new Date()) {
  const p = getLocalNowParts(referenceDate);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
}

function isValidDateStr(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function isValidTimeStr(value) {
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) return false;
  const [hh, mm] = value.split(':').map(Number);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

function isTaskOverdue(task, nowDate = new Date()) {
  if (!task || task.status === 'done') return false;
  const endMs = parseWallClockMs(task.end_date, task.end_time || '23:59');
  if (endMs === null) return false;
  const nowMs = nowDate instanceof Date ? getNowWallClockMs(nowDate) : getNowWallClockMs(new Date());
  return endMs < nowMs;
}

function isTaskOnTime(task) {
  if (!task || task.status !== 'done') return false;
  const endMs = parseWallClockMs(task.end_date, task.end_time || '23:59');
  if (endMs === null) return false;
  if (!task.completed_at) return true;
  const normalized = String(task.completed_at).replace('T', ' ').slice(0, 16);
  const [d, t] = normalized.split(' ');
  const completedMs = parseWallClockMs(d, t || '00:00');
  if (completedMs === null) return true;
  return completedMs <= endMs;
}

function getLastNDates(n, referenceDate = new Date()) {
  const base = referenceDate instanceof Date && !Number.isNaN(referenceDate.getTime())
    ? referenceDate
    : new Date();
  const result = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() - i));
    result.push(`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`);
  }
  return result;
}

function normalizeSearchText(str) {
  return String(str ?? '').toLocaleLowerCase('vi-VN').trim();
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
  const nowDatetime = getLocalNowParts().datetime;
  db.prepare('INSERT OR IGNORE INTO user_settings (user_id, updated_at) VALUES (?, ?)').run(userId, nowDatetime);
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
  const parsed = clientNowIso ? new Date(clientNowIso) : new Date();
  const nowDate = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const nowMs = getNowWallClockMs(nowDate);
  const nowDatetime = getLocalNowParts(nowDate).datetime;

  const settings = getUserSettings(userId);
  const tasks = db.prepare(`
    SELECT id, title, end_date, end_time, status
    FROM tasks
    WHERE (assignee_id = ? OR created_by = ?)
      AND status != 'done'
  `).all(userId, userId);

  const insertNotif = db.prepare(`
    INSERT OR IGNORE INTO notifications (user_id, task_id, type, title, message, event_key, is_read, is_dismissed, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)
  `);

  const created = [];
  const leadMs = Math.max(1, Number(settings.reminder_minutes) || 5) * 60 * 1000;

  for (const task of tasks) {
    const endMs = parseWallClockMs(task.end_date, task.end_time || '23:59');
    if (endMs === null) continue;
    const diffMs = endMs - nowMs;

    if (diffMs < 0) {
      const eventKey = `overdue:${task.id}:${task.end_date}:${task.end_time}`;
      const info = insertNotif.run(
        userId,
        task.id,
        'overdue',
        'Công việc quá hạn',
        `“${task.title}” đã quá hạn lúc ${task.end_time} ngày ${task.end_date}.`,
        eventKey,
        nowDatetime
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
        eventKey,
        nowDatetime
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
  parseWallClockMs,
  parseLocalDateTime,
  isValidDateStr,
  isValidTimeStr,
  isValidEmail,
  isTaskOverdue,
  isTaskOnTime,
  getLastNDates,
  normalizeSearchText,
  sanitizeUser,
  getUserSettings,
  ensureDueNotificationsForUser,
  attachSubtasks
};
