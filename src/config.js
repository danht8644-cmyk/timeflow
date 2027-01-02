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

function resolveTimeZone() {
  const candidate = (process.env.APP_TZ || process.env.TZ || 'Asia/Ho_Chi_Minh').trim();
  try {
    Intl.DateTimeFormat('en-CA', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return 'Asia/Ho_Chi_Minh';
  }
}

function resolveTrustProxy() {
  const raw = (process.env.TRUST_PROXY || '').trim().toLowerCase();
  if (!raw || raw === 'false' || raw === '0' || raw === 'no') return false;
  if (raw === 'true' || raw === 'yes') return 1;
  const num = Number(raw);
  if (!Number.isNaN(num) && Number.isInteger(num) && num >= 0) return num;
  return raw;
}

module.exports = {
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd,
  dataDir,
  appTimeZone: resolveTimeZone(),
  trustProxy: resolveTrustProxy(),
  jwtSecret: resolveJwtSecret(),
  jwtExpiresIn: '7d',
  cookieName: 'timeflow_token',
  dbPath: process.env.DB_PATH
    ? path.resolve(rootDir, process.env.DB_PATH)
    : path.join(dataDir, 'timeflow.db'),
  defaultAdmin: {
    name: process.env.DEFAULT_ADMIN_NAME || 'Admin User',
    email: (process.env.DEFAULT_ADMIN_EMAIL || 'admin@timeflow.vn').toLowerCase(),
    envPassword: (process.env.DEFAULT_ADMIN_PASSWORD || '').trim()
  }
};
