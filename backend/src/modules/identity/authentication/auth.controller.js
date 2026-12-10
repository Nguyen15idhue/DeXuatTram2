const authService = require('./auth.service');
const { isLeadPortalUser } = require('../../../utils/leadPortal');
const abuse = require('../security/authAbuseService');
const protection = require('../security/authAbuse.middleware');

exports.register = async (req, res) => {
  if (require('../sessions/sessionConfig').isSessionEnabled()) {
    return res.status(403).json({ success: false, code: 'LEGACY_AUTH_DISABLED', message: 'Vui lòng tải lại trang để đăng ký bằng phiên mới' });
  }
  if (abuse.config() && (typeof req.body.email !== 'string' || req.body.email.length > 320 ||
      typeof req.body.password !== 'string' || req.body.password.length > 1024)) {
    return res.status(400).json({ success: false, message: 'Thông tin đăng ký không hợp lệ' });
  }
  try { return await protection.registration(req, () => register(req, res)); }
  catch (error) {
    if (abuse.respond(res, error)) return;
    console.error('[Auth] REGISTER_FAILED', error.code || error.name);
    return res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

async function register(req, res) {
  try {
    const { full_name, email, phone, password } = req.body;

    const existing = await authService.findByEmail(email);
    if (existing) {
      return res.status(400).json({
        success: false,
        message: 'Email đã được sử dụng'
      });
    }

    const result = await authService.createUser(full_name, email, phone, password);
    const token = authService.generateToken(result.id, email, 'CTV');

    res.status(201).json({
      success: true,
      message: 'Đăng ký thành công',
      data: {
        user: {
          id: result.id,
          full_name,
          email,
          phone,
          role: 'CTV',
          status: 'ACTIVE'
        },
        token
      }
    });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
}

exports.login = async (req, res) => {
  try {
    if (require('../credentials/emailOtpConfig').isEmailOtpEnabled()) {
      return res.status(403).json({ success: false, code: 'LEGACY_AUTH_DISABLED', message: 'Vui lòng tải lại trang và đăng nhập bằng OTP email.' });
    }
    const identifier = req.body.email || req.body.identifier || req.body.phone || '';
    const { remember } = req.body;
    if (abuse.config() && (typeof identifier !== 'string' || identifier.length > 320 ||
        typeof req.body.password !== 'string' || req.body.password.length > 1024 ||
        (remember !== undefined && typeof remember !== 'boolean'))) {
      return res.status(400).json({ success: false, message: 'Thông tin đăng nhập không hợp lệ' });
    }

    const user = await authService.findByEmailOrPhone(identifier);
    if (!abuse.config() && user?.status === 'LOCKED') {
      return res.status(403).json({ success: false, message: 'Tài khoản đã bị khóa' });
    }
    const checked = await protection.verifyPassword(req, user);
    if (!checked.valid) {
      return res.status(400).json({
        success: false,
        message: 'Email/Số điện thoại hoặc mật khẩu không đúng'
      });
    }

    if (user.status === 'LOCKED') {
      return res.status(403).json({
        success: false,
        message: 'Tài khoản đã bị khóa'
      });
    }

    const loginCd = parseCustomData(user.custom_data);
    const avatar = loginCd.avatar || null;

    const { isSessionEnabled } = require('../sessions/sessionConfig');
    if (isSessionEnabled()) {
      const { getPasswordStatus } = require('../credentials/passwordPolicy');
      if ((await getPasswordStatus(user.id)).expired) {
        return res.status(403).json({ success: false, code: 'PASSWORD_CHANGE_REQUIRED', message: 'Vui lòng tải lại trang và đăng nhập để đổi mật khẩu hết hạn' });
      }
    }
    const token = await authService.generateLegacyToken(user.id, user.email, user.role, user.token_version || 0, !!remember);
    await abuse.clearPair(undefined, user.id, req.ip);

    void require('../security/securityAuditService').recordBestEffort({
      actorId: user.id, userId: user.id, action: 'login_success',
    }).catch(error => console.error('[SecurityAudit] Lỗi sự kiện đăng nhập:', error.name));
    res.json({
      success: true,
      message: 'Đăng nhập thành công',
      data: {
        user: {
          id: user.id,
          full_name: user.full_name,
          email: user.email,
          phone: user.phone,
          role: user.role,
          status: user.status,
          parent_id: user.parent_id || null,
          department: loginCd.department || null,
          chuc_vu: loginCd.chuc_vu || null,
          avatar,
          lead_portal: isLeadPortalUser(user)
        },
        token
      }
    });
  } catch (error) {
    if (abuse.respond(res, error)) return;
    if (error.code === 'LEGACY_AUTH_DISABLED') {
      return res.status(403).json({ success: false, code: error.code, message: error.message });
    }
    console.error('Login error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

const parseCustomData = (val) => {
  if (!val) return {};
  if (typeof val === 'object') return val;
  try { return JSON.parse(val); } catch { return {}; }
};

exports.getMe = async (req, res) => {
  try {
    const user = await authService.findById(req.user.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy user'
      });
    }

    const cd = parseCustomData(user.custom_data);
    const avatar = cd.avatar || null;

    res.json({
      success: true,
      data: { user: { ...user, department: cd.department || null, chuc_vu: cd.chuc_vu || null, avatar, custom_data: undefined, lead_portal: isLeadPortalUser(user) } }
    });
  } catch (error) {
    console.error('Get me error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

exports.updateProfile = async (req, res) => {
  const wantsPassword = req.body?.new_password !== undefined && req.body.new_password !== null && req.body.new_password !== '';
  if (!wantsPassword || !abuse.config()) return updateProfile(req, res);
  try {
    await abuse.consume([abuse.rate('password_user', req.user.id, 20, 5 * abuse.MINUTE)]);
    return await abuse.work(false, () => updateProfile(req, res));
  } catch (error) {
    if (abuse.respond(res, error)) return;
    console.error('[Auth] PROFILE_PASSWORD_FAILED', error.code || error.name);
    return res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

async function updateProfile(req, res) {
  try {
    const { full_name, phone, current_password, new_password, avatar } = req.body;

    const user = await authService.findByIdFull(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy user' });
    }

    let customData = parseCustomData(user.custom_data);

    if (avatar !== undefined) {
      customData.avatar = avatar;
    }

    const wantsPassword = new_password !== undefined && new_password !== null && new_password !== '';
    let auditWarning;
    if (wantsPassword) {
      if (typeof current_password !== 'string' || !current_password) {
        return res.status(400).json({ success: false, message: 'Vui lòng nhập mật khẩu hiện tại' });
      }
      const isPasswordValid = await authService.comparePassword(current_password, user.password);
      if (!isPasswordValid) {
        return res.status(400).json({ success: false, message: 'Mật khẩu hiện tại không đúng' });
      }
      if (typeof new_password !== 'string' || new_password.length < 6 || new_password.length > 1024) {
        return res.status(400).json({ success: false, message: 'Mật khẩu mới phải có ít nhất 6 ký tự' });
      }
      if (await authService.comparePassword(new_password, user.password)) {
        return res.status(400).json({ success: false, message: 'Mật khẩu mới phải khác mật khẩu hiện tại' });
      }
      const updated = await authService.updatePassword(
        req.user.id, full_name || user.full_name, phone !== undefined ? phone : user.phone,
        new_password, user.password, req.user.tokenVersion, avatar !== undefined ? customData : undefined
      );
      if (!updated) return res.status(409).json({ success: false, message: 'Tài khoản đã thay đổi. Vui lòng đăng nhập lại và thử lại' });
      const audit = require('../security/securityAuditService');
      if (!await audit.recordBestEffort({ actorId: req.user.id, userId: req.user.id, action: 'password_change' })) {
        auditWarning = audit.AUDIT_WARNING;
      }
    } else {
      if (!full_name) {
        return res.status(400).json({ success: false, message: 'Họ tên là bắt buộc' });
      }
      await authService.updateProfile(req.user.id, full_name, phone, customData);
    }

    const updated = await authService.findById(req.user.id);

    const updatedCd = parseCustomData(updated.custom_data);
    const updatedAvatar = updatedCd.avatar || null;

    res.json({ success: true, data: { ...updated, avatar: updatedAvatar, custom_data: undefined }, message: 'Cập nhật hồ sơ thành công', ...(auditWarning ? { audit_warning: auditWarning } : {}) });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
}
