const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const config = require('./config');

const dbDir = path.dirname(config.dbPath);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

function formatNowInAppTz() {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: config.appTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const map = {};
  for (const part of fmt.formatToParts(new Date())) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}:${map.second}`;
}

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
      is_active INTEGER NOT NULL DEFAULT 1,
      token_version INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id INTEGER PRIMARY KEY,
      reminder_enabled INTEGER NOT NULL DEFAULT 1,
      reminder_minutes INTEGER NOT NULL DEFAULT 5,
      popup_enabled INTEGER NOT NULL DEFAULT 1,
      pomodoro_work INTEGER NOT NULL DEFAULT 25,
      pomodoro_short_break INTEGER NOT NULL DEFAULT 5,
      pomodoro_long_break INTEGER NOT NULL DEFAULT 15,
      pomodoro_auto_switch INTEGER NOT NULL DEFAULT 1,
      pomodoro_sound INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'doing', 'done')),
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_by INTEGER NOT NULL,
      assignee_id INTEGER NOT NULL,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (assignee_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS subtasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      is_done INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS time_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      task_id INTEGER,
      type TEXT NOT NULL CHECK (type IN ('work', 'break')),
      source TEXT NOT NULL DEFAULT 'tracker' CHECK (source IN ('pomodoro', 'tracker')),
      duration_seconds INTEGER NOT NULL CHECK (duration_seconds > 0),
      log_date TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      session_key TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      task_id INTEGER,
      type TEXT NOT NULL DEFAULT 'info' CHECK (type IN ('assigned', 'due_soon', 'overdue', 'pomodoro', 'system', 'info')),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      event_key TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      is_dismissed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_created_by ON tasks(created_by);
    CREATE INDEX IF NOT EXISTS idx_tasks_dates ON tasks(start_date, end_date);
    CREATE INDEX IF NOT EXISTS idx_subtasks_task ON subtasks(task_id);
    CREATE INDEX IF NOT EXISTS idx_time_logs_user_date ON time_logs(user_id, log_date);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_event ON notifications(user_id, event_key) WHERE event_key IS NOT NULL;
  `);

  // Safe migrations for existing databases
  const userCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  if (!userCols.has('token_version')) {
    db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;');
  }
  const notifCols = new Set(db.prepare('PRAGMA table_info(notifications)').all().map((c) => c.name));
  if (!notifCols.has('is_dismissed')) {
    db.exec('ALTER TABLE notifications ADD COLUMN is_dismissed INTEGER NOT NULL DEFAULT 0;');
  }
  const timeLogCols = new Set(db.prepare('PRAGMA table_info(time_logs)').all().map((c) => c.name));
  if (!timeLogCols.has('session_key')) {
    db.exec('ALTER TABLE time_logs ADD COLUMN session_key TEXT;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_dismissed ON notifications(user_id, is_dismissed, is_read);');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_time_logs_user_session ON time_logs(user_id, session_key) WHERE session_key IS NOT NULL;');

  const nowStr = formatNowInAppTz();
  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;

  if (userCount === 0) {
    // Only generate/write initial admin password when the database has NO users yet (item 1)
    let adminPassword = config.defaultAdmin.envPassword;
    let passwordFile = null;

    if (!adminPassword) {
      adminPassword = crypto.randomBytes(12).toString('base64url');
      passwordFile = path.join(path.dirname(config.dbPath), '.admin_init_password');
      fs.writeFileSync(passwordFile, `${adminPassword}\n`, { mode: 0o600 });
    } else if (adminPassword === 'Admin@123456') {
      console.warn('[TimeFlow Security Warning] DEFAULT_ADMIN_PASSWORD đang dùng mật khẩu mẫu dễ đoán. Hãy đổi ngay trong Hồ sơ sau khi đăng nhập!');
    }

    const hash = bcrypt.hashSync(adminPassword, 10);
    const info = db.prepare(`
      INSERT INTO users (name, email, password_hash, role, is_active, token_version, created_at, updated_at)
      VALUES (?, ?, ?, 'admin', 1, 0, ?, ?)
    `).run(config.defaultAdmin.name, config.defaultAdmin.email, hash, nowStr, nowStr);

    db.prepare('INSERT OR IGNORE INTO user_settings (user_id, updated_at) VALUES (?, ?)').run(info.lastInsertRowid, nowStr);
    if (passwordFile) {
      console.log(`[TimeFlow Init] Đã tạo Admin (${config.defaultAdmin.email}). Mật khẩu khởi tạo được lưu tại: ${passwordFile}`);
    } else {
      console.log(`[TimeFlow Init] Đã tạo Admin (${config.defaultAdmin.email}) theo DEFAULT_ADMIN_PASSWORD trong .env.`);
    }
  } else {
    // Warn loudly if any existing Admin account still uses the old weak default password (item 1)
    const admins = db.prepare("SELECT id, email, password_hash FROM users WHERE role = 'admin'").all();
    for (const admin of admins) {
      if (bcrypt.compareSync('Admin@123456', admin.password_hash)) {
        console.warn(
          `[TimeFlow Security Warning] Tài khoản Admin "${admin.email}" vẫn đang dùng mật khẩu mặc định cũ dễ đoán! Vui lòng đăng nhập vào Hồ sơ và đổi mật khẩu mạnh ngay.`
        );
      }
    }
  }
}

initDb();

module.exports = db;
