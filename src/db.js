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
  db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_dismissed ON notifications(user_id, is_dismissed, is_read);');

  // One saved record per timer session, even if several tabs report it
  const logCols = new Set(db.prepare('PRAGMA table_info(time_logs)').all().map((c) => c.name));
  if (!logCols.has('client_id')) {
    db.exec('ALTER TABLE time_logs ADD COLUMN client_id TEXT;');
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_time_logs_client ON time_logs(user_id, client_id) WHERE client_id IS NOT NULL;');

  // Random id of this database: tokens issued for an older (wiped) database are rejected
  db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
  db.prepare("INSERT OR IGNORE INTO app_meta (key, value) VALUES ('instance_id', ?)").run(crypto.randomUUID());

  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (userCount === 0) {
    const admin = config.resolveDefaultAdminPassword();
    const hash = bcrypt.hashSync(admin.password, 10);
    const info = db.prepare(`
      INSERT INTO users (name, email, password_hash, role, is_active, token_version)
      VALUES (?, ?, ?, 'admin', 1, 0)
    `).run(config.defaultAdmin.name, config.defaultAdmin.email, hash);

    db.prepare(`INSERT OR IGNORE INTO user_settings (user_id) VALUES (?)`).run(info.lastInsertRowid);
    if (admin.generated) {
      console.log(`[TimeFlow Init] Đã tạo Admin (${config.defaultAdmin.email}). Mật khẩu khởi tạo được lưu tại: ${admin.passwordFile}`);
    } else {
      console.log(`[TimeFlow Init] Đã tạo Admin (${config.defaultAdmin.email}) theo DEFAULT_ADMIN_PASSWORD trong biến môi trường.`);
    }
  } else {
    const admins = db.prepare("SELECT email, password_hash FROM users WHERE role = 'admin'").all();
    for (const a of admins) {
      if (bcrypt.compareSync('Admin@123456', a.password_hash)) {
        console.warn(`[TimeFlow Warning] Tài khoản ${a.email} vẫn dùng mật khẩu mặc định. Hãy đổi mật khẩu ngay trong mục Hồ sơ.`);
      }
    }
  }
}

initDb();

module.exports = db;
