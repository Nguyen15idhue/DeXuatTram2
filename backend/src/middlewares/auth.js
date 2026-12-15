const jwt = require('jsonwebtoken');
const { isLeadPortalId, isLeadPortalUser, canManageAllLeads } = require('../utils/leadPortal');
const { verifyAccessToken } = require('../modules/identity/sessions/accessTokens');
const sessionService = require('../modules/identity/sessions/sessionService');
const { isSessionEnabled } = require('../modules/identity/sessions/sessionConfig');
const { getPasswordStatus } = require('../modules/identity/credentials/passwordPolicy');
const { getLegacyTransition } = require('../modules/identity/sessions/legacyTransition');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error('FATAL: JWT_SECRET is not set in environment variables');
  process.exit(1);
}

const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET;
if (ACCESS_TOKEN_SECRET && !/^[0-9a-f]{64}$/i.test(ACCESS_TOKEN_SECRET)) {
  throw new Error('ACCESS_TOKEN_SECRET phải gồm 64 ký tự hexadecimal');
}

const readToken = (req) => {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return { token: header.slice(7), fromQuery: false };
  return { token: req.query?.token, fromQuery: true };
};

const isAccessToken = (token) => typeof token === 'string' && jwt.decode(token)?.type === 'access';

const verifyIdentity = (token, fromQuery) => {
  if (isAccessToken(token)) {
    if (fromQuery || !ACCESS_TOKEN_SECRET) throw new jwt.JsonWebTokenError('Invalid access token');
    const claims = verifyAccessToken(token, ACCESS_TOKEN_SECRET);
    return { id: claims.userId, tokenVersion: claims.tokenVersion, sessionId: claims.sessionId };
  }
  return jwt.verify(token, JWT_SECRET);
};

// Middleware: Verify JWT token + refresh role/status từ DB (chống stale role, enforce LOCKED ngay)
const requireAuth = async (req, res, next) => {
  const { token, fromQuery } = readToken(req);

  if (!token) {
    return res.status(401).json({
      success: false,
      code: 'AUTH_REQUIRED',
      message: 'Chưa đăng nhập'
    });
  }

  let decoded;
  try {
    decoded = verifyIdentity(token, fromQuery);
  } catch (error) {
    return res.status(401).json({
      success: false,
      code: 'ACCESS_TOKEN_INVALID',
      message: 'Token không hợp lệ hoặc đã hết hạn'
    });
  }

  try {
    if (!decoded.sessionId && (require('../modules/identity/credentials/emailOtpConfig').isEmailOtpEnabled() ||
        (isSessionEnabled() && (await getLegacyTransition()).expired))) {
      return res.status(401).json({ success: false, code: 'SESSION_INVALID', message: 'Phiên đăng nhập cũ đã hết thời gian chuyển tiếp' });
    }
    if (decoded.sessionId) {
      try {
        await sessionService.assertActiveSession(decoded.sessionId, decoded.id, decoded.tokenVersion);
      } catch (error) {
        if (error instanceof sessionService.SessionError) {
          if (error.code === 'DEVICE_SESSION_CONFLICT') {
            return res.status(401).json({
              success: false,
              code: error.code,
              message: 'Phiên này đã được đăng xuất vì tài khoản đang hoạt động trên thiết bị khác.'
            });
          }
          return res.status(401).json({ success: false, code: 'SESSION_INVALID', message: 'Phiên đăng nhập đã hết hạn' });
        }
        throw error;
      }
    }
    const pool = require('../utils/db');
    const [rows] = await pool.query('SELECT id, email, role, status, token_version FROM users WHERE id = ?', [decoded.id]);
    if (rows.length === 0) {
      return res.status(401).json({
        success: false,
        message: 'Tài khoản không tồn tại'
      });
    }
    if (rows[0].status === 'LOCKED') {
      return res.status(403).json({
        success: false,
        code: 'ACCOUNT_LOCKED',
        message: 'Tài khoản đã bị khóa'
      });
    }
    if ((decoded.tokenVersion || 0) !== (rows[0].token_version || 0)) {
      return res.status(401).json({
        success: false,
        code: 'SESSION_INVALID',
        message: 'Phiên đăng nhập đã hết hạn'
      });
    }
    if (isSessionEnabled() && (await getPasswordStatus(decoded.id)).expired) {
      return res.status(403).json({ success: false, code: 'PASSWORD_CHANGE_REQUIRED', message: 'Mật khẩu đã hết hạn. Vui lòng đăng nhập để đổi mật khẩu' });
    }
    req.user = {
      id: rows[0].id,
      email: rows[0].email,
      role: rows[0].role,
      tokenVersion: rows[0].token_version || 0,
      ...(decoded.sessionId ? { sessionId: decoded.sessionId } : {})
    };
    next();
  } catch (error) {
    console.error('requireAuth DB error:', error);
    return res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

// Middleware: Check admin-level role (ADMIN hoặc SUPER_ADMIN)
const requireAdmin = (req, res, next) => {
  if (!['ADMIN', 'SUPER_ADMIN'].includes(req.user.role)) {
    return res.status(403).json({
      success: false,
      message: 'Không có quyền truy cập'
    });
  }
  next();
};

// Middleware: Check super admin role (chỉ SUPER_ADMIN - trang cấu hình)
const requireSuperAdmin = (req, res, next) => {
  if (req.user.role !== 'SUPER_ADMIN') {
    return res.status(403).json({
      success: false,
      message: 'Không có quyền truy cập tài nguyên này'
    });
  }
  next();
};

// Middleware: Roles allowed on user-management routes; controllers enforce branch/action scope.
const requireUserManager = (req, res, next) => {
  if (!['ADMIN', 'SUPER_ADMIN', 'SALES'].includes(req.user.role)) {
    return res.status(403).json({
      success: false,
      message: 'Không có quyền truy cập'
    });
  }
  next();
};

const requireUserAccountManager = (req, res, next) => {
  if (!['ADMIN', 'SUPER_ADMIN', 'SALES', 'NPP'].includes(req.user.role)) {
    return res.status(403).json({
      success: false,
      message: 'Không có quyền truy cập'
    });
  }
  next();
};

// Middleware: Check quyền quản lý đề xuất (ADMIN, SUPER_ADMIN, SALES, CTV, NPP)
const requireProposalManager = (req, res, next) => {
  if (!['ADMIN', 'SUPER_ADMIN', 'SALES', 'CTV', 'NPP'].includes(req.user.role)) {
    return res.status(403).json({
      success: false,
      message: 'Không có quyền truy cập'
    });
  }
  next();
};

const requireProposalInfoManager = (req, res, next) => {
  if (!['ADMIN', 'SUPER_ADMIN', 'SALES', 'CTV', 'NPP'].includes(req.user.role)) {
    return res.status(403).json({
      success: false,
      message: 'Không có quyền truy cập'
    });
  }
  next();
};

// Middleware: Quyen quan ly Lead/Report rieng (contract docs/8/mkt/04) — khong mo rong requireUserManager
const LEAD_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MKT', 'SALES'];

const requireLeadManager = async (req, res, next) => {
  try {
    const access = require('../modules/leads/services/leadAccessService');
    const ctx = await access.getContext(req.user);
    access.assertAccess(ctx);
    req.leadAccessGranted = true;
    next();
  } catch (error) {
    if (!error.statusCode) console.error('[LeadAccess]', error);
    res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : 'Lỗi server' });
  }
};

const requireLeadWriter = (req, res, next) => {
  if (!canManageAllLeads(req.user)) {
    return res.status(403).json({
      success: false,
      message: 'Không có quyền tạo/sửa/xóa Lead'
    });
  }
  next();
};

const isLeadPortalRequestAllowed = (req) => {
  const { method, path, query } = req;
  if (method === 'GET') {
    if (['/api/auth/me', '/api/proposals', '/api/ev-reports', '/api/map-configs'].includes(path)) return true;
    if (path === '/api/stations') return query.limit === undefined;
    if (path === '/api/views') return query.entity === 'leads';
    if (['/api/admin/excel/views', '/api/admin/excel/template'].includes(path)) return query.entity === 'leads';
    if (path === '/api/admin/excel/export/leads') return true;
    if (/^\/api\/admin\/excel\/import\/progress\/[\w-]+$/.test(path)) return true;
    return /^\/api\/admin\/leads(?:\/(?:task-counts|assignee-options|\d+(?:\/(?:journey|assignments))?))?$/.test(path);
  }
  if (method === 'POST') {
    if (['/api/auth/session/activity', '/api/auth/session/logout'].includes(path)) return true;
    if (path === '/api/admin/excel/import/preview') return query.entity === 'leads';
    if (path === '/api/admin/excel/import/confirm') return req.body?.entity === 'leads';
    return /^\/api\/admin\/leads(?:\/(?:bulk-delete|bulk-assign|\d+\/assign))?$/.test(path);
  }
  return ['PUT', 'DELETE'].includes(method) && /^\/api\/admin\/leads\/\d+$/.test(path);
};

const restrictLeadPortal = (req, res, next) => {
  if (isSessionEnabled() && req.method === 'POST' && req.path === '/api/auth/session/logout') return next();
  const { token, fromQuery } = readToken(req);
  if (typeof token !== 'string') return next();
  let identity;
  try {
    identity = verifyIdentity(token, fromQuery);
  } catch {
    return next();
  }
  if (!isLeadPortalId(identity?.id)) return next();
  return requireAuth(req, res, () => {
    if (!isLeadPortalUser(req.user) || !isLeadPortalRequestAllowed(req)) {
      return res.status(403).json({ success: false, message: 'Tài khoản này chỉ có quyền sử dụng Khách hàng và Bản đồ' });
    }
    return next();
  });
};

const requireReportViewer = (req, res, next) => {
  if (!LEAD_ROLES.includes(req.user.role)) {
    return res.status(403).json({
      success: false,
      message: 'Không có quyền truy cập'
    });
  }
  next();
};

const requireReportConfigurator = (req, res, next) => {
  if (req.user.role !== 'SUPER_ADMIN') {
    return res.status(403).json({
      success: false,
      message: 'Không có quyền truy cập tài nguyên này'
    });
  }
  next();
};

const CHARGING_STATION_VIEWER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'SALES', 'CTV', 'NPP'];
const CHARGING_STATION_EDITOR_ROLES = ['SUPER_ADMIN', 'ADMIN'];

const requireChargingStationViewer = (req, res, next) => {
  if (!CHARGING_STATION_VIEWER_ROLES.includes(req.user.role)) {
    return res.status(403).json({
      success: false,
      message: 'Không có quyền truy cập'
    });
  }
  next();
};

const requireChargingStationManager = async (req, res, next) => {
  try {
    await require('../modules/charging-stations/services/chargingStationAccessService').assertFullControl(req.user);
    next();
  } catch (error) {
    if (error.statusCode === 403) return res.status(403).json({ success: false, message: error.message });
    console.error('[ChargingStation] Kiểm tra quyền:', error);
    return res.status(500).json({ success: false, message: 'Không thể kiểm tra quyền ON trạm' });
  }
};

const requireChargingStationEditor = (req, res, next) => {
  if (!CHARGING_STATION_EDITOR_ROLES.includes(req.user.role)) {
    return res.status(403).json({
      success: false,
      message: 'Không có quyền thao tác ON trạm'
    });
  }
  next();
};

// Optional auth: attach user if token exists, otherwise continue
const optionalAuth = (req, res, next) => {
  const { token } = readToken(req);
  if (token && isAccessToken(token)) return requireAuth(req, res, next);
  if (token) {
    try {
      jwt.verify(token, JWT_SECRET);
    } catch (error) {
      return next();
    }
    return requireAuth(req, res, next);
  }
  next();
};

// Middleware: Quyền quản lý Lập tờ trình BCĐX (SUPER_ADMIN, ADMIN, SALES, NPP) — không CTV.
const requireProposalReportManager = (req, res, next) => {
  if (!['ADMIN', 'SUPER_ADMIN', 'SALES', 'NPP'].includes(req.user.role)) {
    return res.status(403).json({
      success: false,
      message: 'Không có quyền truy cập'
    });
  }
  next();
};

// Middleware: Quyền quản lý Kho (SUPER_ADMIN, ADMIN, Back Office).
// Back Office = role SALES/ADMIN với department chứa "back office"/"backoffice".
const requireWarehouseManager = async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Chưa đăng nhập' });
    }
    if (['SUPER_ADMIN', 'ADMIN'].includes(req.user.role)) return next();
    if (req.user.role === 'SALES') {
      const pool = require('../utils/db');
      const [rows] = await pool.query('SELECT custom_data FROM users WHERE id = ? LIMIT 1', [req.user.id]);
      const cd = rows.length && rows[0].custom_data
        ? (typeof rows[0].custom_data === 'string' ? JSON.parse(rows[0].custom_data) : rows[0].custom_data)
        : {};
      const dept = String(cd?.department || '').toLowerCase();
      if (dept.includes('back office') || dept.includes('backoffice')) return next();
    }
    return res.status(403).json({ success: false, message: 'Không có quyền truy cập' });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

module.exports = {
  requireAuth,
  requireAdmin,
  requireSuperAdmin,
  requireUserManager,
  requireUserAccountManager,
  requireProposalManager,
  requireProposalInfoManager,
  requireProposalReportManager,
  requireLeadManager,
  requireLeadWriter,
  restrictLeadPortal,
  requireReportViewer,
  requireReportConfigurator,
  requireChargingStationViewer,
  requireChargingStationManager,
  requireWarehouseManager,
  optionalAuth,
  JWT_SECRET
};
