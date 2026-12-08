const rateLimit = require('express-rate-limit');

const toPositiveInt = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const isProduction = process.env.NODE_ENV === 'production';

const authLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_AUTH_MAX, isProduction ? 20 : 60),
  message: { success: false, message: 'Quá nhiều yêu cầu, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const sessionLoginLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_SESSION_LOGIN_MAX, isProduction ? 20 : 60),
  message: { success: false, code: 'RATE_LIMITED', message: 'Quá nhiều yêu cầu đăng nhập, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const sessionRefreshLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_SESSION_REFRESH_MAX, 600),
  message: { success: false, code: 'RATE_LIMITED', message: 'Quá nhiều yêu cầu làm mới phiên, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const sessionActivityLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_SESSION_ACTIVITY_MAX, 600),
  message: { success: false, code: 'RATE_LIMITED', message: 'Quá nhiều yêu cầu cập nhật phiên, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const sessionLogoutLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_SESSION_LOGOUT_MAX, 120),
  message: { success: false, code: 'RATE_LIMITED', message: 'Quá nhiều yêu cầu đăng xuất, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const sessionPasswordLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_SESSION_PASSWORD_MAX, isProduction ? 20 : 60),
  message: { success: false, code: 'RATE_LIMITED', message: 'Quá nhiều yêu cầu đổi mật khẩu, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const adminLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_ADMIN_MAX, isProduction ? 600 : 1200),
  message: { success: false, message: 'Quá nhiều yêu cầu admin, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const excelLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_EXCEL_MAX, isProduction ? 20 : 60),
  message: { success: false, message: 'Quá nhiều yêu cầu Excel, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const guestSubmitLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_GUEST_SUBMIT_MAX, 10),
  message: { success: false, message: 'Bạn đã gửi quá nhiều đề xuất, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const guestUploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_GUEST_UPLOAD_MAX, 20),
  message: { success: false, message: 'Bạn đã upload quá nhiều file, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const guestTrackLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_GUEST_TRACK_MAX, 60),
  message: { success: false, message: 'Tra cứu quá nhiều, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const publicDataLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_PUBLIC_DATA_MAX, 240),
  message: { success: false, message: 'Quá nhiều yêu cầu, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const geocodeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_GEOCODE_MAX, isProduction ? 60 : 120),
  message: { success: false, message: 'Quá nhiều yêu cầu tra cứu địa chỉ, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const assistantLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_ASSISTANT_MAX, 60),
  message: { success: false, message: 'Bạn đã hỏi quá nhiều, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const assistantFileLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_ASSISTANT_FILE_MAX, 20),
  message: { success: false, message: 'Bạn đã gửi quá nhiều tệp, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

const crmWebhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: toPositiveInt(process.env.RATE_LIMIT_CRM_WEBHOOK_MAX, 240),
  message: { success: false, message: 'Quá nhiều yêu cầu webhook, vui lòng thử lại sau' },
  standardHeaders: true,
  legacyHeaders: false
});

module.exports = { authLimiter, sessionLoginLimiter, sessionRefreshLimiter, sessionActivityLimiter, sessionLogoutLimiter, sessionPasswordLimiter, adminLimiter, excelLimiter, guestSubmitLimiter, guestUploadLimiter, guestTrackLimiter, publicDataLimiter, geocodeLimiter, assistantLimiter, assistantFileLimiter, crmWebhookLimiter };
