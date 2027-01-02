const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
require('dotenv').config({ quiet: true });

const rootDir = path.resolve(__dirname, '..');
const dataDir = path.join(rootDir, 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const KNOWN_PLACEHOLDER_SECRETS = new Set([
  'change-this-to-a-strong-random-secret',
  'changeme',
  'change-me',
  'your-secret-key',
  'secret',
  'jwt_secret',
  'default-secret',
  'example-secret'
]);

const isProd = process.env.NODE_ENV === 'production';

// Make Date and SQLite datetime('now','localtime') use the app time zone, even on UTC servers
const appTimeZone = resolveTimeZone();
process.env.TZ = appTimeZone;

function resolveJwtSecret() {
  const envSecret = (process.env.JWT_SECRET || '').trim();
  const lower = envSecret.toLowerCase();
  const isWeakOrPlaceholder =
    envSecret.length < 32 ||
    KNOWN_PLACEHOLDER_SECRETS.has(lower) ||
    lower.includes('change-this') ||
    lower.includes('your-secret') ||
    lower.includes('example');

  if (envSecret) {
    if (!isWeakOrPlaceholder) return envSecret;
    if (isProd) {
      throw new Error(
        'JWT_SECRET không an toàn hoặc vẫn dùng khóa mẫu. Vui lòng tạo khóa ngẫu nhiên >= 32 ký tự bằng: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"'
      );
    }
    console.warn('[TimeFlow Warning] JWT_SECRET trong .env là khóa mẫu hoặc quá ngắn (< 32 ký tự). Hệ thống sẽ bỏ qua và dùng khóa ngẫu nhiên riêng tại data/.jwt_secret.');
  }

  const secretFile = path.join(dataDir, '.jwt_secret');
  if (fs.existsSync(secretFile)) {
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (existing.length >= 32 && !KNOWN_PLACEHOLDER_SECRETS.has(existing.toLowerCase())) {
      return existing;
    }
  }
  const generated = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  return generated;
}

function resolveDefaultAdminPassword() {
  const envPwd = (process.env.DEFAULT_ADMIN_PASSWORD || '').trim();
  if (envPwd && envPwd !== 'Admin@123456') {
    return { password: envPwd, generated: false, passwordFile: null };
  }
  if (envPwd === 'Admin@123456') {
    console.warn('[TimeFlow Warning] DEFAULT_ADMIN_PASSWORD đang dùng mật khẩu mẫu dễ đoán. Khuyến nghị đổi sang mật khẩu mạnh trước khi triển khai thực tế.');
    return { password: envPwd, generated: false, passwordFile: null };
  }
  const pwdFile = path.join(dataDir, '.admin_init_password');
  if (fs.existsSync(pwdFile)) {
    const existing = fs.readFileSync(pwdFile, 'utf8').trim();
    if (existing.length >= 12) {
      return { password: existing, generated: true, passwordFile: pwdFile };
    }
  }
  const generated = crypto.randomBytes(12).toString('base64url');
  fs.writeFileSync(pwdFile, `${generated}\n`, { mode: 0o600 });
  return { password: generated, generated: true, passwordFile: pwdFile };
}

function resolveTimeZone() {
  const candidate = (process.env.APP_TZ || 'Asia/Ho_Chi_Minh').trim();
  try {
    Intl.DateTimeFormat('en-CA', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return 'Asia/Ho_Chi_Minh';
  }
}

module.exports = {
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd,
  appTimeZone,
  jwtSecret: resolveJwtSecret(),
  jwtExpiresIn: '7d',
  cookieName: 'timeflow_token',
  dbPath: process.env.DB_PATH
    ? path.resolve(rootDir, process.env.DB_PATH)
    : path.join(dataDir, 'timeflow.db'),
  // Called only when the database has no users yet
  resolveDefaultAdminPassword,
  defaultAdmin: {
    name: process.env.DEFAULT_ADMIN_NAME || 'Admin User',
    email: (process.env.DEFAULT_ADMIN_EMAIL || 'admin@timeflow.vn').toLowerCase()
  }
};
