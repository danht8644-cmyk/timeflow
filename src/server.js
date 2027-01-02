const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const config = require('./config');
require('./db'); // Ensure schema and default admin seed are initialized

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const taskRoutes = require('./routes/tasks');
const timeLogRoutes = require('./routes/timeLogs');
const statsRoutes = require('./routes/stats');
const notificationRoutes = require('./routes/notifications');
const settingsRoutes = require('./routes/settings');
const storageRoutes = require('./routes/storage');

const app = express();

if (config.trustProxy) {
  app.set('trust proxy', config.trustProxy);
}

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', app: 'TimeFlow', time: new Date().toISOString() });
});

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/time-logs', timeLogRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/storage', storageRoutes);

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint không tồn tại.' });
});

const publicDir = path.resolve(__dirname, '../public');
app.use(express.static(publicDir));

// Express 5 compatible SPA fallback
app.use((req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

app.use((err, req, res, next) => {
  console.error('[TimeFlow Error]', err);
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Dữ liệu JSON gửi lên không đúng định dạng.' });
  }
  return res.status(500).json({ error: 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại.' });
});

app.listen(config.port, () => {
  console.log(`TimeFlow server đang chạy tại http://localhost:${config.port}`);
  console.log(`SQLite database: ${config.dbPath}`);
  console.log(`Múi giờ ứng dụng: ${config.appTimeZone}`);
});
