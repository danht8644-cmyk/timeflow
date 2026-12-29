const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('../db');
const { sanitizeUser } = require('../utils/helpers');

function setAuthCookie(res, user) {
  const token = jwt.sign(
    { sub: user.id, role: user.role, tv: Number(user.token_version || 0) },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  );
  res.cookie(config.cookieName, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
}

function clearAuthCookie(res) {
  res.clearCookie(config.cookieName, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd
  });
}

function requireAuth(req, res, next) {
  const token = req.cookies?.[config.cookieName];
  if (!token) {
    return res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục.' });
  }

  try {
    const payload = jwt.verify(token, config.jwtSecret);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
    if (!user) {
      clearAuthCookie(res);
      return res.status(401).json({ error: 'Tài khoản không tồn tại.' });
    }
    if (!user.is_active) {
      clearAuthCookie(res);
      return res.status(403).json({ error: 'Tài khoản của bạn đã bị khóa.' });
    }
    if (Number(payload.tv ?? 0) !== Number(user.token_version ?? 0)) {
      clearAuthCookie(res);
      return res.status(401).json({ error: 'Phiên đăng nhập đã bị thu hồi do đổi mật khẩu hoặc cập nhật bảo mật.' });
    }
    req.user = sanitizeUser(user);
    return next();
  } catch {
    clearAuthCookie(res);
    return res.status(401).json({ error: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Chỉ quản trị viên (Admin) mới có quyền thực hiện thao tác này.' });
  }
  return next();
}

module.exports = {
  setAuthCookie,
  clearAuthCookie,
  requireAuth,
  requireAdmin
};
