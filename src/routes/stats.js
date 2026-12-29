const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const {
  getLastNDates,
  getLocalNowParts,
  isTaskOverdue,
  isTaskOnTime,
  isValidDateStr
} = require('../utils/helpers');

const router = express.Router();

router.get('/dashboard', requireAuth, (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const nowParts = getLocalNowParts();
  const today = isValidDateStr(req.query.today) ? String(req.query.today) : nowParts.date;
  const dates7 = getLastNDates(7, new Date(`${today}T12:00:00Z`));

  const tasks = isAdmin
    ? db.prepare('SELECT * FROM tasks').all()
    : db.prepare('SELECT * FROM tasks WHERE created_by = ? OR assignee_id = ?').all(req.user.id, req.user.id);

  const totalTasks = tasks.length;
  const doneTasks = tasks.filter((t) => t.status === 'done').length;
  const doingTasks = tasks.filter((t) => t.status === 'doing').length;
  const pendingTasks = tasks.filter((t) => t.status === 'pending').length;
  const overdueTasks = tasks.filter((t) => isTaskOverdue(t)).length;
  const onTimeDoneTasks = tasks.filter((t) => isTaskOnTime(t)).length;

  const doneToday = tasks.filter((t) => t.status === 'done' && t.completed_at && t.completed_at.startsWith(today)).length;
  const completionRate = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
  const onTimeRate = doneTasks > 0 ? Math.round((onTimeDoneTasks / doneTasks) * 100) : 0;

  const logsTodayRows = isAdmin
    ? db.prepare(`SELECT type, SUM(duration_seconds) AS total FROM time_logs WHERE log_date = ? GROUP BY type`).all(today)
    : db.prepare(`SELECT type, SUM(duration_seconds) AS total FROM time_logs WHERE user_id = ? AND log_date = ? GROUP BY type`).all(req.user.id, today);

  let todayWorkSeconds = 0;
  let todayBreakSeconds = 0;
  for (const r of logsTodayRows) {
    if (r.type === 'work') todayWorkSeconds = r.total || 0;
    if (r.type === 'break') todayBreakSeconds = r.total || 0;
  }

  const pomodoroSessionsRow = isAdmin
    ? db.prepare(`SELECT COUNT(*) AS count FROM time_logs WHERE source = 'pomodoro' AND type = 'work'`).get()
    : db.prepare(`SELECT COUNT(*) AS count FROM time_logs WHERE user_id = ? AND source = 'pomodoro' AND type = 'work'`).get(req.user.id);

  const logs7Rows = isAdmin
    ? db.prepare(`
        SELECT log_date, type, SUM(duration_seconds) AS total
        FROM time_logs
        WHERE log_date >= ? AND log_date <= ?
        GROUP BY log_date, type
      `).all(dates7[0], dates7[dates7.length - 1])
    : db.prepare(`
        SELECT log_date, type, SUM(duration_seconds) AS total
        FROM time_logs
        WHERE user_id = ? AND log_date >= ? AND log_date <= ?
        GROUP BY log_date, type
      `).all(req.user.id, dates7[0], dates7[dates7.length - 1]);

  const workByDate = new Map();
  const breakByDate = new Map();
  for (const r of logs7Rows) {
    if (r.type === 'work') workByDate.set(r.log_date, r.total || 0);
    if (r.type === 'break') breakByDate.set(r.log_date, r.total || 0);
  }

  const dailySeries = dates7.map((d) => {
    const createdUpTo = tasks.filter((t) => (t.created_at || '').slice(0, 10) <= d).length;
    const doneOnDay = tasks.filter((t) => t.status === 'done' && (t.completed_at || '').slice(0, 10) === d).length;
    const activeOnDay = tasks.filter((t) => t.start_date <= d && t.end_date >= d && t.status !== 'done').length;
    const overdueOnDay = tasks.filter((t) => t.status !== 'done' && t.end_date < d).length;
    const doneUpTo = tasks.filter((t) => t.status === 'done' && (t.completed_at || '').slice(0, 10) <= d).length;
    const perfOnDay = createdUpTo > 0 ? Math.round((doneUpTo / createdUpTo) * 100) : 0;

    return {
      date: d,
      label: `${d.slice(8, 10)}/${d.slice(5, 7)}`,
      total: createdUpTo,
      done: doneOnDay,
      doing: activeOnDay,
      overdue: overdueOnDay,
      work_seconds: workByDate.get(d) || 0,
      break_seconds: breakByDate.get(d) || 0,
      performance: perfOnDay
    };
  });

  const priorityBreakdown = {
    high: tasks.filter((t) => t.priority === 'high').length,
    medium: tasks.filter((t) => t.priority === 'medium').length,
    low: tasks.filter((t) => t.priority === 'low').length
  };

  return res.json({
    scope: isAdmin ? 'team' : 'personal',
    summary: {
      total_tasks: totalTasks,
      done_tasks: doneTasks,
      done_today: doneToday,
      doing_tasks: doingTasks,
      pending_tasks: pendingTasks,
      overdue_tasks: overdueTasks,
      on_time_done_tasks: onTimeDoneTasks,
      completion_rate: completionRate,
      on_time_rate: onTimeRate,
      today_work_seconds: todayWorkSeconds,
      today_break_seconds: todayBreakSeconds,
      pomodoro_sessions: pomodoroSessionsRow.count || 0
    },
    priority_breakdown: priorityBreakdown,
    daily_series: dailySeries
  });
});

router.get('/reports', requireAuth, (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const today = isValidDateStr(req.query.today) ? String(req.query.today) : getLocalNowParts().date;
  const range = String(req.query.range || '7d');

  let startDate = today;
  let endDate = today;

  if (range === 'today') {
    startDate = today;
    endDate = today;
  } else if (range === '7d') {
    const dates = getLastNDates(7, new Date(`${today}T12:00:00Z`));
    startDate = dates[0];
    endDate = dates[dates.length - 1];
  } else if (range === '30d') {
    const dates = getLastNDates(30, new Date(`${today}T12:00:00Z`));
    startDate = dates[0];
    endDate = dates[dates.length - 1];
  } else if (range === 'custom') {
    if (isValidDateStr(req.query.start_date)) startDate = String(req.query.start_date);
    if (isValidDateStr(req.query.end_date)) endDate = String(req.query.end_date);
    if (endDate < startDate) {
      const tmp = startDate;
      startDate = endDate;
      endDate = tmp;
    }
  }

  const tasks = isAdmin
    ? db.prepare(`
        SELECT t.*, u.name AS assignee_name, u.email AS assignee_email
        FROM tasks t
        JOIN users u ON u.id = t.assignee_id
        WHERE (t.start_date <= ? AND t.end_date >= ?)
           OR (substr(t.created_at, 1, 10) BETWEEN ? AND ?)
        ORDER BY t.end_date ASC, t.end_time ASC
      `).all(endDate, startDate, startDate, endDate)
    : db.prepare(`
        SELECT t.*, u.name AS assignee_name, u.email AS assignee_email
        FROM tasks t
        JOIN users u ON u.id = t.assignee_id
        WHERE (t.created_by = ? OR t.assignee_id = ?)
          AND ((t.start_date <= ? AND t.end_date >= ?)
               OR (substr(t.created_at, 1, 10) BETWEEN ? AND ?))
        ORDER BY t.end_date ASC, t.end_time ASC
      `).all(req.user.id, req.user.id, endDate, startDate, startDate, endDate);

  const logs = isAdmin
    ? db.prepare(`
        SELECT l.*, u.name AS user_name, t.title AS task_title
        FROM time_logs l
        JOIN users u ON u.id = l.user_id
        LEFT JOIN tasks t ON t.id = l.task_id
        WHERE l.log_date BETWEEN ? AND ?
        ORDER BY l.log_date DESC, l.created_at DESC
      `).all(startDate, endDate)
    : db.prepare(`
        SELECT l.*, u.name AS user_name, t.title AS task_title
        FROM time_logs l
        JOIN users u ON u.id = l.user_id
        LEFT JOIN tasks t ON t.id = l.task_id
        WHERE l.user_id = ? AND l.log_date BETWEEN ? AND ?
        ORDER BY l.log_date DESC, l.created_at DESC
      `).all(req.user.id, startDate, endDate);

  const tasksWithMeta = tasks.map((t) => ({
    ...t,
    is_overdue: isTaskOverdue(t),
    is_on_time: isTaskOnTime(t)
  }));

  const totalTasks = tasksWithMeta.length;
  const doneTasks = tasksWithMeta.filter((t) => t.status === 'done').length;
  const onTimeDone = tasksWithMeta.filter((t) => t.is_on_time).length;
  const overdueTasks = tasksWithMeta.filter((t) => t.is_overdue).length;

  let workSeconds = 0;
  let breakSeconds = 0;
  let pomodoroCount = 0;
  for (const l of logs) {
    if (l.type === 'work') {
      workSeconds += l.duration_seconds;
      if (l.source === 'pomodoro') pomodoroCount += 1;
    } else {
      breakSeconds += l.duration_seconds;
    }
  }

  let teamBreakdown = [];
  if (isAdmin) {
    const members = db.prepare('SELECT id, name, email, role FROM users ORDER BY name ASC').all();
    teamBreakdown = members.map((m) => {
      const mTasks = tasksWithMeta.filter((t) => t.assignee_id === m.id);
      const mDone = mTasks.filter((t) => t.status === 'done').length;
      const mOverdue = mTasks.filter((t) => t.is_overdue).length;
      const mWorkSec = logs.filter((l) => l.user_id === m.id && l.type === 'work').reduce((s, l) => s + l.duration_seconds, 0);
      return {
        user_id: m.id,
        name: m.name,
        email: m.email,
        role: m.role,
        total_tasks: mTasks.length,
        done_tasks: mDone,
        overdue_tasks: mOverdue,
        completion_rate: mTasks.length ? Math.round((mDone / mTasks.length) * 100) : 0,
        work_seconds: mWorkSec
      };
    });
  }

  return res.json({
    scope: isAdmin ? 'team' : 'personal',
    range,
    start_date: startDate,
    end_date: endDate,
    summary: {
      total_tasks: totalTasks,
      done_tasks: doneTasks,
      overdue_tasks: overdueTasks,
      completion_rate: totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 0,
      on_time_rate: doneTasks ? Math.round((onTimeDone / doneTasks) * 100) : 0,
      work_seconds: workSeconds,
      break_seconds: breakSeconds,
      pomodoro_sessions: pomodoroCount
    },
    team_breakdown: teamBreakdown,
    tasks: tasksWithMeta,
    logs
  });
});

module.exports = router;
