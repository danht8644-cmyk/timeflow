const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const {
  isValidDateStr,
  isValidTimeStr,
  parseWallClockMs,
  isTaskOverdue,
  getLocalNowParts,
  normalizeSearchText,
  attachSubtasks
} = require('../utils/helpers');

const router = express.Router();

const BASE_TASK_SELECT = `
  SELECT t.*,
         u1.name AS assignee_name,
         u1.email AS assignee_email,
         u2.name AS creator_name
  FROM tasks t
  JOIN users u1 ON u1.id = t.assignee_id
  JOIN users u2 ON u2.id = t.created_by
`;

function canAccessTask(user, task) {
  if (!task) return false;
  if (user.role === 'admin') return true;
  return task.created_by === user.id || task.assignee_id === user.id;
}

function canDeleteTask(user, task) {
  if (!task) return false;
  if (user.role === 'admin') return true;
  return task.created_by === user.id;
}

function validateTaskPayload(body, existing = null) {
  const title = String(body.title ?? existing?.title ?? '').trim();
  const category = String(body.category ?? existing?.category ?? '').trim();
  const priority = body.priority ?? existing?.priority ?? 'medium';
  const status = body.status ?? existing?.status ?? 'pending';
  const startDate = String(body.start_date ?? existing?.start_date ?? '').trim();
  const endDate = String(body.end_date ?? existing?.end_date ?? '').trim();
  const startTime = String(body.start_time ?? existing?.start_time ?? '09:00').trim();
  const endTime = String(body.end_time ?? existing?.end_time ?? '17:00').trim();
  const note = String(body.note ?? existing?.note ?? '').trim();

  if (!title) return { error: 'Tên công việc không được để trống.' };
  if (!category) return { error: 'Danh mục không được để trống.' };
  if (!['high', 'medium', 'low'].includes(priority)) return { error: 'Mức ưu tiên không hợp lệ.' };
  if (!['pending', 'doing', 'done'].includes(status)) return { error: 'Trạng thái không hợp lệ.' };
  if (!isValidDateStr(startDate) || !isValidDateStr(endDate)) return { error: 'Ngày không hợp lệ (định dạng YYYY-MM-DD và phải là ngày tồn tại).' };
  if (!isValidTimeStr(startTime) || !isValidTimeStr(endTime)) return { error: 'Giờ không hợp lệ (00:00 đến 23:59).' };

  const startMs = parseWallClockMs(startDate, startTime);
  const endMs = parseWallClockMs(endDate, endTime);
  if (startMs === null || endMs === null || endMs < startMs) {
    return { error: 'Thời gian kết thúc không được nhỏ hơn thời gian bắt đầu.' };
  }

  return {
    data: { title, category, priority, status, start_date: startDate, end_date: endDate, start_time: startTime, end_time: endTime, note }
  };
}

function getTaskWithDetails(taskId) {
  const row = db.prepare(`${BASE_TASK_SELECT} WHERE t.id = ?`).get(taskId);
  if (!row) return null;
  const [task] = attachSubtasks([row]);
  return { ...task, is_overdue: isTaskOverdue(task) };
}

router.get('/categories', requireAuth, (req, res) => {
  let rows;
  if (req.user.role === 'admin') {
    rows = db.prepare('SELECT DISTINCT category FROM tasks WHERE category != \'\' ORDER BY category ASC').all();
  } else {
    rows = db.prepare(`
      SELECT DISTINCT category FROM tasks
      WHERE (created_by = ? OR assignee_id = ?) AND category != ''
      ORDER BY category ASC
    `).all(req.user.id, req.user.id);
  }
  return res.json({ categories: rows.map((r) => r.category) });
});

router.get('/', requireAuth, (req, res) => {
  const { search = '', status = 'all', priority = 'all', category = 'all', assignee_id = 'all', date = '' } = req.query;
  const conditions = [];
  const params = [];

  if (req.user.role !== 'admin') {
    conditions.push('(t.created_by = ? OR t.assignee_id = ?)');
    params.push(req.user.id, req.user.id);
  } else if (assignee_id && assignee_id !== 'all') {
    conditions.push('t.assignee_id = ?');
    params.push(Number(assignee_id));
  }

  if (priority && priority !== 'all') {
    conditions.push('t.priority = ?');
    params.push(priority);
  }

  if (category && category !== 'all') {
    conditions.push('t.category = ?');
    params.push(category);
  }

  if (date && isValidDateStr(String(date))) {
    conditions.push('t.start_date <= ? AND t.end_date >= ?');
    params.push(String(date), String(date));
  }

  if (status && status !== 'all' && status !== 'overdue') {
    conditions.push('t.status = ?');
    params.push(status);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db.prepare(`
    ${BASE_TASK_SELECT}
    ${whereClause}
    ORDER BY
      CASE t.status WHEN 'doing' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
      t.end_date ASC,
      t.end_time ASC,
      t.id DESC
  `).all(...params);

  const now = req.query.client_now ? new Date(String(req.query.client_now)) : new Date();
  const safeNow = Number.isNaN(now.getTime()) ? new Date() : now;

  let tasks = attachSubtasks(rows).map((t) => ({
    ...t,
    is_overdue: isTaskOverdue(t, safeNow)
  }));

  // B6: Case-insensitive Unicode search for Vietnamese text (SQLite LIKE only folds ASCII)
  const searchQuery = normalizeSearchText(search);
  if (searchQuery) {
    tasks = tasks.filter((t) =>
      normalizeSearchText(t.title).includes(searchQuery) ||
      normalizeSearchText(t.category).includes(searchQuery) ||
      normalizeSearchText(t.note).includes(searchQuery) ||
      normalizeSearchText(t.assignee_name).includes(searchQuery)
    );
  }

  if (status === 'overdue') {
    tasks = tasks.filter((t) => t.is_overdue);
  }

  return res.json({ tasks });
});

router.get('/:id', requireAuth, (req, res) => {
  const task = getTaskWithDetails(Number(req.params.id));
  if (!task || !canAccessTask(req.user, task)) {
    return res.status(404).json({ error: 'Không tìm thấy công việc.' });
  }
  return res.json({ task });
});

router.post('/', requireAuth, (req, res) => {
  const { error, data } = validateTaskPayload(req.body || {});
  if (error) return res.status(400).json({ error });

  let assigneeId = req.user.id;
  if (req.user.role === 'admin' && req.body?.assignee_id) {
    const candidate = db.prepare('SELECT id FROM users WHERE id = ?').get(Number(req.body.assignee_id));
    if (!candidate) {
      return res.status(400).json({ error: 'Người thực hiện không tồn tại.' });
    }
    assigneeId = candidate.id;
  }

  const nowDatetime = getLocalNowParts().datetime;
  const completedAt = data.status === 'done' ? nowDatetime : null;
  const subtasks = Array.isArray(req.body?.subtasks) ? req.body.subtasks : [];

  const createTx = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO tasks (title, category, priority, status, start_date, end_date, start_time, end_time, note, created_by, assignee_id, completed_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.title,
      data.category,
      data.priority,
      data.status,
      data.start_date,
      data.end_date,
      data.start_time,
      data.end_time,
      data.note,
      req.user.id,
      assigneeId,
      completedAt,
      nowDatetime,
      nowDatetime
    );

    const taskId = info.lastInsertRowid;
    const insertSub = db.prepare('INSERT INTO subtasks (task_id, title, is_done, sort_order, created_at) VALUES (?, ?, ?, ?, ?)');
    subtasks.forEach((s, idx) => {
      const subTitle = String(s?.title || '').trim();
      if (subTitle) {
        insertSub.run(taskId, subTitle, s?.is_done ? 1 : 0, idx, nowDatetime);
      }
    });

    if (assigneeId !== req.user.id) {
      db.prepare(`
        INSERT INTO notifications (user_id, task_id, type, title, message, created_at)
        VALUES (?, ?, 'assigned', 'Công việc mới được giao', ?, ?)
      `).run(assigneeId, taskId, `${req.user.name} đã giao công việc “${data.title}” cho bạn (hạn ${data.end_time} ${data.end_date}).`, nowDatetime);
    }

    return taskId;
  });

  const taskId = createTx();
  return res.status(201).json({ task: getTaskWithDetails(taskId) });
});

router.put('/:id', requireAuth, (req, res) => {
  const taskId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!existing || !canAccessTask(req.user, existing)) {
    return res.status(404).json({ error: 'Không tìm thấy công việc hoặc bạn không có quyền sửa.' });
  }

  const isEditor = canDeleteTask(req.user, existing); // Admin or creator
  const { error, data } = validateTaskPayload(req.body || {}, existing);
  if (error) return res.status(400).json({ error });

  // Item 6: Assignee (not Admin, not creator) can ONLY change status and toggle existing subtask completion
  if (!isEditor) {
    const triesToChangeDetails =
      data.title !== existing.title ||
      data.category !== existing.category ||
      data.priority !== existing.priority ||
      data.start_date !== existing.start_date ||
      data.end_date !== existing.end_date ||
      data.start_time !== existing.start_time ||
      data.end_time !== existing.end_time ||
      data.note !== existing.note ||
      (req.body?.assignee_id !== undefined && Number(req.body.assignee_id) !== existing.assignee_id);

    if (triesToChangeDetails) {
      return res.status(403).json({
        error: 'Người được giao chỉ có thể cập nhật trạng thái và đánh dấu công việc con.'
      });
    }

    if (Array.isArray(req.body?.subtasks)) {
      const existingSubs = db.prepare('SELECT id, title FROM subtasks WHERE task_id = ? ORDER BY sort_order ASC, id ASC').all(taskId);
      const incomingSubs = req.body.subtasks.filter((s) => String(s?.title || '').trim());
      if (incomingSubs.length !== existingSubs.length) {
        return res.status(403).json({ error: 'Người được giao không được thêm hoặc xóa công việc con.' });
      }
      for (let i = 0; i < existingSubs.length; i += 1) {
        if (String(incomingSubs[i].title).trim() !== existingSubs[i].title) {
          return res.status(403).json({ error: 'Người được giao không được đổi tên công việc con.' });
        }
      }
    }
  }

  let assigneeId = existing.assignee_id;
  if (req.user.role === 'admin' && req.body?.assignee_id !== undefined) {
    const candidate = db.prepare('SELECT id FROM users WHERE id = ?').get(Number(req.body.assignee_id));
    if (!candidate) {
      return res.status(400).json({ error: 'Người thực hiện không tồn tại.' });
    }
    assigneeId = candidate.id;
  }

  const nowDatetime = getLocalNowParts().datetime;
  let completedAt = existing.completed_at;
  if (data.status === 'done' && existing.status !== 'done') {
    completedAt = nowDatetime;
  } else if (data.status !== 'done') {
    completedAt = null;
  }

  const updateTx = db.transaction(() => {
    db.prepare(`
      UPDATE tasks
      SET title = ?, category = ?, priority = ?, status = ?,
          start_date = ?, end_date = ?, start_time = ?, end_time = ?,
          note = ?, assignee_id = ?, completed_at = ?,
          updated_at = ?
      WHERE id = ?
    `).run(
      data.title,
      data.category,
      data.priority,
      data.status,
      data.start_date,
      data.end_date,
      data.start_time,
      data.end_time,
      data.note,
      assigneeId,
      completedAt,
      nowDatetime,
      taskId
    );

    if (Array.isArray(req.body?.subtasks)) {
      if (isEditor) {
        db.prepare('DELETE FROM subtasks WHERE task_id = ?').run(taskId);
        const insertSub = db.prepare('INSERT INTO subtasks (task_id, title, is_done, sort_order, created_at) VALUES (?, ?, ?, ?, ?)');
        req.body.subtasks.forEach((s, idx) => {
          const subTitle = String(s?.title || '').trim();
          if (subTitle) {
            insertSub.run(taskId, subTitle, s?.is_done ? 1 : 0, idx, nowDatetime);
          }
        });
      } else {
        const existingSubs = db.prepare('SELECT id FROM subtasks WHERE task_id = ? ORDER BY sort_order ASC, id ASC').all(taskId);
        const incomingSubs = req.body.subtasks.filter((s) => String(s?.title || '').trim());
        const updateSub = db.prepare('UPDATE subtasks SET is_done = ? WHERE id = ? AND task_id = ?');
        existingSubs.forEach((sub, idx) => {
          updateSub.run(incomingSubs[idx]?.is_done ? 1 : 0, sub.id, taskId);
        });
      }
    }

    if (assigneeId !== existing.assignee_id && assigneeId !== req.user.id) {
      db.prepare(`
        INSERT INTO notifications (user_id, task_id, type, title, message, created_at)
        VALUES (?, ?, 'assigned', 'Bạn được giao công việc', ?, ?)
      `).run(assigneeId, taskId, `${req.user.name} đã chuyển giao công việc “${data.title}” cho bạn.`, nowDatetime);
    }
  });

  updateTx();
  return res.json({ task: getTaskWithDetails(taskId) });
});

router.patch('/:id/status', requireAuth, (req, res) => {
  const taskId = Number(req.params.id);
  const status = String(req.body?.status || '');
  if (!['pending', 'doing', 'done'].includes(status)) {
    return res.status(400).json({ error: 'Trạng thái không hợp lệ.' });
  }
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!existing || !canAccessTask(req.user, existing)) {
    return res.status(404).json({ error: 'Không tìm thấy công việc.' });
  }

  const nowDatetime = getLocalNowParts().datetime;
  let completedAt = existing.completed_at;
  if (status === 'done' && existing.status !== 'done') {
    completedAt = nowDatetime;
  } else if (status !== 'done') {
    completedAt = null;
  }

  db.prepare(`
    UPDATE tasks SET status = ?, completed_at = ?, updated_at = ?
    WHERE id = ?
  `).run(status, completedAt, nowDatetime, taskId);

  return res.json({ task: getTaskWithDetails(taskId) });
});

router.delete('/:id', requireAuth, (req, res) => {
  const taskId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!existing || !canAccessTask(req.user, existing)) {
    return res.status(404).json({ error: 'Không tìm thấy công việc.' });
  }
  if (!canDeleteTask(req.user, existing)) {
    return res.status(403).json({ error: 'Chỉ người tạo công việc hoặc Admin mới có quyền xóa công việc này.' });
  }
  db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
  return res.json({ message: 'Đã xóa công việc.' });
});

// Subtask quick endpoints
router.post('/:id/subtasks', requireAuth, (req, res) => {
  const taskId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!existing || !canAccessTask(req.user, existing)) {
    return res.status(404).json({ error: 'Không tìm thấy công việc.' });
  }
  if (!canDeleteTask(req.user, existing)) {
    return res.status(403).json({ error: 'Chỉ người tạo công việc hoặc Admin mới được thêm công việc con.' });
  }
  const title = String(req.body?.title || '').trim();
  if (!title) {
    return res.status(400).json({ error: 'Tên công việc con không được để trống.' });
  }
  const nowDatetime = getLocalNowParts().datetime;
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM subtasks WHERE task_id = ?').get(taskId).m;
  const info = db.prepare('INSERT INTO subtasks (task_id, title, is_done, sort_order, created_at) VALUES (?, ?, 0, ?, ?)').run(taskId, title, maxOrder + 1, nowDatetime);
  return res.status(201).json({
    subtask: { id: info.lastInsertRowid, task_id: taskId, title, is_done: false, sort_order: maxOrder + 1 }
  });
});

router.patch('/:id/subtasks/:subId', requireAuth, (req, res) => {
  const taskId = Number(req.params.id);
  const subId = Number(req.params.subId);
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!existing || !canAccessTask(req.user, existing)) {
    return res.status(404).json({ error: 'Không tìm thấy công việc.' });
  }
  const sub = db.prepare('SELECT * FROM subtasks WHERE id = ? AND task_id = ?').get(subId, taskId);
  if (!sub) {
    return res.status(404).json({ error: 'Không tìm thấy công việc con.' });
  }
  if (!canDeleteTask(req.user, existing) && req.body?.title !== undefined && String(req.body.title).trim() !== sub.title) {
    return res.status(403).json({ error: 'Người được giao không được đổi tên công việc con.' });
  }
  const isDone = req.body?.is_done !== undefined ? (req.body.is_done ? 1 : 0) : sub.is_done;
  const title = req.body?.title !== undefined ? String(req.body.title).trim() || sub.title : sub.title;
  db.prepare('UPDATE subtasks SET is_done = ?, title = ? WHERE id = ?').run(isDone, title, subId);
  return res.json({ task: getTaskWithDetails(taskId) });
});

router.delete('/:id/subtasks/:subId', requireAuth, (req, res) => {
  const taskId = Number(req.params.id);
  const subId = Number(req.params.subId);
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!existing || !canAccessTask(req.user, existing)) {
    return res.status(404).json({ error: 'Không tìm thấy công việc.' });
  }
  if (!canDeleteTask(req.user, existing)) {
    return res.status(403).json({ error: 'Chỉ người tạo công việc hoặc Admin mới được xóa công việc con.' });
  }
  db.prepare('DELETE FROM subtasks WHERE id = ? AND task_id = ?').run(subId, taskId);
  return res.json({ task: getTaskWithDetails(taskId) });
});

module.exports = router;
