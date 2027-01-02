const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { getUserSettings, getLocalNowParts } = require('../utils/helpers');

const router = express.Router();

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (Number.isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

router.get('/', requireAuth, (req, res) => {
  return res.json({ settings: getUserSettings(req.user.id) });
});

router.put('/', requireAuth, (req, res) => {
  const current = getUserSettings(req.user.id);
  const b = req.body || {};
  const nowDatetime = getLocalNowParts().datetime;

  const next = {
    reminder_enabled: b.reminder_enabled !== undefined ? (b.reminder_enabled ? 1 : 0) : (current.reminder_enabled ? 1 : 0),
    reminder_minutes: clampInt(b.reminder_minutes ?? current.reminder_minutes, 1, 120, 5),
    popup_enabled: b.popup_enabled !== undefined ? (b.popup_enabled ? 1 : 0) : (current.popup_enabled ? 1 : 0),
    pomodoro_work: clampInt(b.pomodoro_work ?? current.pomodoro_work, 1, 180, 25),
    pomodoro_short_break: clampInt(b.pomodoro_short_break ?? current.pomodoro_short_break, 1, 60, 5),
    pomodoro_long_break: clampInt(b.pomodoro_long_break ?? current.pomodoro_long_break, 1, 90, 15),
    pomodoro_auto_switch: b.pomodoro_auto_switch !== undefined ? (b.pomodoro_auto_switch ? 1 : 0) : (current.pomodoro_auto_switch ? 1 : 0),
    pomodoro_sound: b.pomodoro_sound !== undefined ? (b.pomodoro_sound ? 1 : 0) : (current.pomodoro_sound ? 1 : 0)
  };

  db.prepare(`
    INSERT INTO user_settings (
      user_id, reminder_enabled, reminder_minutes, popup_enabled,
      pomodoro_work, pomodoro_short_break, pomodoro_long_break,
      pomodoro_auto_switch, pomodoro_sound, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      reminder_enabled = excluded.reminder_enabled,
      reminder_minutes = excluded.reminder_minutes,
      popup_enabled = excluded.popup_enabled,
      pomodoro_work = excluded.pomodoro_work,
      pomodoro_short_break = excluded.pomodoro_short_break,
      pomodoro_long_break = excluded.pomodoro_long_break,
      pomodoro_auto_switch = excluded.pomodoro_auto_switch,
      pomodoro_sound = excluded.pomodoro_sound,
      updated_at = excluded.updated_at
  `).run(
    req.user.id,
    next.reminder_enabled,
    next.reminder_minutes,
    next.popup_enabled,
    next.pomodoro_work,
    next.pomodoro_short_break,
    next.pomodoro_long_break,
    next.pomodoro_auto_switch,
    next.pomodoro_sound,
    nowDatetime
  );

  return res.json({ settings: getUserSettings(req.user.id) });
});

module.exports = router;
