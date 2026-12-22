const bcrypt = require('bcryptjs');
const adminUserService = require('./adminUser.service');
const securityAudit = require('../security/securityAuditService');

const ALLOWED_PARENT_ROLES = ['SALES', 'ADMIN', 'SUPER_ADMIN', 'NPP'];
const { isGdkv, isGdtt } = require('../../../constants/salesRanks');

async function auditAccountChanges(actorId, userId, actions) {
  let recorded = true;
  for (const action of actions) {
    if (!await securityAudit.recordBestEffort({ actorId, userId, action })) recorded = false;
  }
  return recorded ? undefined : securityAudit.AUDIT_WARNING;
}

const parseCustomData = (val) => {
  if (!val) return {};
  if (typeof val === 'object') return val;
  try { return JSON.parse(val); } catch { return {}; }
};

const isAllowedParent = (parent, childRole) => (
  parent
  && ALLOWED_PARENT_ROLES.includes(parent.role)
  && (parent.role !== 'NPP' || childRole === 'CTV')
);

exports.getAll = async (req, res) => {
  try {
    const { page = 1, limit = 10, search = '', all = '', role, status, department, chuc_vu, parent_id, date_from, date_to, date_field } = req.query;
    const scope = { role: req.user.role, userId: req.user.id, all: all === '1' };
    const result = await adminUserService.getAllUsers(search, parseInt(page), parseInt(limit), scope, {
      role, status, department, chucVu: chuc_vu, parentId: parent_id, dateFrom: date_from, dateTo: date_to, dateField: date_field
    });
    res.json({ success: true, data: result.users, pagination: result.pagination });
  } catch (error) {
    console.error('Admin get users error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

exports.getOptions = async (req, res) => {
  try {
    const pool = ['gdkv', 'gdtt', 'sales'].includes(req.query.pool) ? req.query.pool : null;
    const options = await adminUserService.getUserOptions({ role: req.user.role, userId: req.user.id }, pool);
    res.json({ success: true, data: options });
  } catch (error) {
    console.error('Get user options error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

exports.getById = async (req, res) => {
  try {
    const targetId = parseInt(req.params.id);
    let scope = null;
    if (['SALES', 'NPP'].includes(req.user.role)) {
      // Chỉ được đọc hồ sơ trong nhánh DƯỚI mình — cấp dưới không xem cấp trên.
      const branchIds = await adminUserService.getBranchIds(req.user.id);
      if (!branchIds.includes(targetId)) {
        return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
      }
      scope = 'branch';
    }
    const user = await adminUserService.findById(targetId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy user' });
    }
    if (scope) {
      user._scope = scope;
    } else if (req.user.role === 'ADMIN') {
      if (user.role === 'SUPER_ADMIN') {
        return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
      }
    }
    res.json({ success: true, data: user });
  } catch (error) {
    console.error('Admin get user error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

exports.create = async (req, res) => {
  try {
    let { full_name, email, phone, password, role, status, custom_data, parent_id } = req.body;
    const creatorRole = req.user.role;

    const validRoles = ['SUPER_ADMIN', 'ADMIN', 'SALES', 'CTV', 'NPP', 'MKT'];
    if (role && !validRoles.includes(role)) {
      return res.status(400).json({ success: false, message: 'Role không hợp lệ' });
    }

    let parentId = null;
    if (creatorRole === 'NPP') {
      if (role && role !== 'CTV') {
        return res.status(403).json({ success: false, message: 'NPP chỉ được tạo tài khoản CTV' });
      }
      role = 'CTV';
      status = 'ACTIVE';
      parentId = req.user.id;
    } else if (creatorRole === 'SALES') {
      if (role && !['CTV', 'NPP'].includes(role)) {
        return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
      }
      role = role || 'CTV';
      const creator = await adminUserService.findById(req.user.id);
      const creatorCd = parseCustomData(creator && creator.custom_data);
      if (isGdkv(creatorCd.chuc_vu, creatorCd.department)) {
        parentId = req.user.id;
      } else if (isGdtt(creatorCd.chuc_vu, creatorCd.department)) {
        if (!parent_id) {
          parentId = req.user.id;
        } else {
          const parentUser = await adminUserService.findById(Number(parent_id));
          const parentCd = parseCustomData(parentUser && parentUser.custom_data);
          const sameDept = parentCd.department && parentCd.department === creatorCd.department;
          if (!parentUser || parentUser.role !== 'SALES' || !isGdkv(parentCd.chuc_vu, parentCd.department) || !sameDept) {
            return res.status(400).json({ success: false, message: 'Cấp trên phải là GĐKV cùng phòng ban' });
          }
          parentId = parentUser.id;
        }
      } else {
        parentId = req.user.id;
      }
    } else if (creatorRole === 'ADMIN') {
      if (role === 'SUPER_ADMIN') {
        return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
      }
      role = role || 'CTV';
      if (['CTV', 'NPP', 'SALES'].includes(role) && parent_id) {
        const parentUser = await adminUserService.findById(Number(parent_id));
        if (!isAllowedParent(parentUser, role)) {
          return res.status(400).json({ success: false, message: 'Cấp trên không hợp lệ với role của user' });
        }
        parentId = parentUser.id;
      }
    } else {
      role = role || 'CTV';
      if (['CTV', 'NPP', 'SALES'].includes(role) && parent_id) {
        const parentUser = await adminUserService.findById(Number(parent_id));
        if (!isAllowedParent(parentUser, role)) {
          return res.status(400).json({ success: false, message: 'Cấp trên không hợp lệ với role của user' });
        }
        parentId = parentUser.id;
      }
    }

    const existing = await adminUserService.findByEmail(email);
    if (existing) {
      return res.status(400).json({ success: false, message: 'Email đã tồn tại' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);
    const user = await adminUserService.createUser(full_name, email, phone, hashedPassword, role, status, custom_data, parentId);
    res.status(201).json({ success: true, data: user, message: 'Tạo user thành công' });
  } catch (error) {
    console.error('Admin create user error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

exports.update = async (req, res) => {
  try {
    let { full_name, email, phone, password, role, status, custom_data, parent_id } = req.body;
    const { id } = req.params;
    const editorRole = req.user.role;
    const targetId = parseInt(id);

    const existing = await adminUserService.findSecuritySnapshot(targetId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy user' });
    }

    if (targetId === Number(req.user.id) && req.user.tokenVersion !== existing.token_version) {
      return res.status(409).json({ success: false, message: 'Tài khoản đã thay đổi. Vui lòng đăng nhập lại và thử lại' });
    }

    if (['SALES', 'NPP'].includes(editorRole)) {
      const branchIds = await adminUserService.getBranchIds(req.user.id);
      if (!branchIds.includes(targetId)) {
        return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
      }
      if (editorRole === 'NPP' && targetId !== Number(req.user.id) && existing.role !== 'CTV') {
        return res.status(403).json({ success: false, message: 'NPP chỉ được sửa hồ sơ CTV trong nhánh' });
      }
      role = existing.role;
      status = existing.status;
      parent_id = existing.parent_id;
    } else if (editorRole === 'ADMIN') {
      if (existing.role === 'SUPER_ADMIN') {
        return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
      }
      if (role === 'SUPER_ADMIN') {
        return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
      }
      if (status !== undefined && status !== existing.status) {
        if (targetId === req.user.id || existing.role === 'ADMIN') {
          return res.status(403).json({ success: false, message: 'Không được đổi trạng thái tài khoản này' });
        }
      }
      if (targetId === req.user.id) {
        role = existing.role;
      } else {
        role = role || existing.role;
      }
    } else {
      if (targetId === req.user.id && role && role !== existing.role) {
        role = existing.role;
      } else {
        role = role || existing.role;
      }
      if (targetId === req.user.id && status !== undefined && status !== existing.status) {
        return res.status(400).json({ success: false, message: 'Không thể khóa chính mình' });
      }
    }

    const emailCheck = await adminUserService.findByEmailExceptId(email, targetId);
    if (emailCheck) {
      return res.status(400).json({ success: false, message: 'Email đã tồn tại' });
    }

    const cd = custom_data !== undefined
      ? { ...parseCustomData(existing.custom_data), ...parseCustomData(custom_data) }
      : existing.custom_data;
    const finalStatus = status !== undefined ? status : existing.status;

    let parentId = undefined;
    if (parent_id !== undefined) {
      if (parent_id === null || parent_id === '' || parent_id === 0) {
        parentId = null;
      } else {
        const parentUser = await adminUserService.findById(Number(parent_id));
        if (!isAllowedParent(parentUser, role)) {
          return res.status(400).json({ success: false, message: 'Cấp trên không hợp lệ với role của user' });
        }
        const branchIds = await adminUserService.getBranchIds(targetId);
        if (branchIds.includes(Number(parentUser.id))) {
          return res.status(400).json({ success: false, message: 'Không thể gán cấp trên là chính mình hoặc cấp dưới' });
        }
        parentId = parentUser.id;
      }
    }

    let updated;
    if (password) {
      if (targetId === Number(req.user.id)) {
        return res.status(400).json({ success: false, message: 'Vui lòng dùng chức năng đổi mật khẩu và nhập mật khẩu hiện tại' });
      }
      if (typeof password !== 'string' || password.length < 6) {
        return res.status(400).json({ success: false, message: 'Mật khẩu phải có ít nhất 6 ký tự' });
      }
      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash(password, salt);
      updated = await adminUserService.updateUserWithPassword(targetId, full_name, email, phone, hashedPassword, role, finalStatus, cd, parentId, existing);
    } else {
      updated = await adminUserService.updateUser(targetId, full_name, email, phone, role, finalStatus, cd, parentId, existing);
    }
    if (!updated) return res.status(409).json({ success: false, message: 'Tài khoản đã thay đổi. Vui lòng tải lại và thử lại' });

    const auditActions = [];
    if (password) auditActions.push('password_reset');
    if (finalStatus !== existing.status) auditActions.push(finalStatus === 'LOCKED' ? 'account_locked' : 'account_unlocked');
    if (role !== existing.role) auditActions.push('role_changed');
    const auditWarning = await auditAccountChanges(req.user.id, targetId, auditActions);
    const user = await adminUserService.findById(targetId);
    res.json({ success: true, data: user, message: 'Cập nhật user thành công', ...(auditWarning ? { audit_warning: auditWarning } : {}) });
  } catch (error) {
    console.error('Admin update user error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

exports.delete = async (req, res) => {
  try {
    const { id } = req.params;
    const targetId = parseInt(id);
    const deleterRole = req.user.role;

    if (deleterRole === 'NPP') {
      return res.status(403).json({ success: false, message: 'NPP không có quyền xóa tài khoản' });
    }

    const existing = await adminUserService.findByIdWithRole(targetId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy user' });
    }

    if (targetId === req.user.id) {
      return res.status(400).json({ success: false, message: 'Không thể xóa chính mình' });
    }

    const RANK = { SUPER_ADMIN: 0, ADMIN: 1, SALES: 2, CTV: 3, NPP: 3, MKT: 3 };
    const deleterRank = RANK[deleterRole] ?? 99;
    const targetRank = RANK[existing.role] ?? 99;

    if (deleterRank >= targetRank) {
      return res.status(403).json({ success: false, message: 'Không có quyền xóa tài khoản này' });
    }

    if (deleterRole === 'SALES') {
      const full = await adminUserService.findById(targetId);
      if (!full || !['CTV', 'NPP'].includes(full.role) || full.parent_id !== req.user.id) {
        return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
      }
      await adminUserService.deleteUserWithOrphan(targetId, req.user.id);
      return res.json({ success: true, message: 'Xóa user thành công' });
    }

    const full = await adminUserService.findById(targetId);
    const newOwner = full && full.parent_id ? full.parent_id : null;
    await adminUserService.deleteUserWithOrphan(targetId, newOwner);
    res.json({ success: true, message: 'Xóa user thành công' });
  } catch (error) {
    console.error('Admin delete user error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

exports.toggleLock = async (req, res) => {
  try {
    const { id } = req.params;
    const targetId = parseInt(id);

    if (targetId === req.user.id) {
      return res.status(400).json({ success: false, message: 'Không thể khóa chính mình' });
    }

    const existing = await adminUserService.findSecuritySnapshot(targetId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy user' });
    }

    if (existing.role === 'SUPER_ADMIN' && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
    }

    const newStatus = existing.status === 'ACTIVE' ? 'LOCKED' : 'ACTIVE';
    if (!await adminUserService.updateStatus(targetId, newStatus, existing)) {
      return res.status(409).json({ success: false, message: 'Tài khoản đã thay đổi. Vui lòng tải lại và thử lại' });
    }

    const auditWarning = await auditAccountChanges(req.user.id, targetId, [newStatus === 'LOCKED' ? 'account_locked' : 'account_unlocked']);
    const lockedUser = await adminUserService.findById(targetId);
    res.json({ success: true, data: lockedUser, message: newStatus === 'LOCKED' ? 'Đã khóa tài khoản' : 'Đã mở khóa tài khoản', ...(auditWarning ? { audit_warning: auditWarning } : {}) });
  } catch (error) {
    console.error('Admin lock user error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

exports.changeRole = async (req, res) => {
  try {
    const { id } = req.params;
    const { role } = req.body;

    if (!['SUPER_ADMIN', 'ADMIN', 'SALES', 'CTV', 'NPP', 'MKT'].includes(role)) {
      return res.status(400).json({ success: false, message: 'Role không hợp lệ' });
    }

    const existing = await adminUserService.findById(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy user' });
    }

    if (role === 'SUPER_ADMIN' && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
    }

    if (existing.role === 'SUPER_ADMIN' && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
    }

    await adminUserService.updateRole(id, role);
    const auditWarning = await auditAccountChanges(req.user.id, Number(id), role === existing.role ? [] : ['role_changed']);
    const user = await adminUserService.findById(id);
    res.json({ success: true, data: user, message: 'Đổi role thành công', ...(auditWarning ? { audit_warning: auditWarning } : {}) });
  } catch (error) {
    console.error('Admin change role error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};

exports.changePassword = async (req, res) => {
  try {
    const { id } = req.params;
    const { password, old_password } = req.body;

    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ success: false, message: 'Mật khẩu phải có ít nhất 6 ký tự' });
    }

    const existing = await adminUserService.findSecuritySnapshot(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy user' });
    }

    if (existing.role === 'SUPER_ADMIN' && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
    }

    const targetId = parseInt(id);
    if (targetId === req.user.id) {
      if (typeof old_password !== 'string' || !old_password) {
        return res.status(400).json({ success: false, message: 'Vui lòng nhập mật khẩu hiện tại' });
      }
      const match = await bcrypt.compare(old_password, existing.password);
      if (!match) {
        return res.status(400).json({ success: false, message: 'Mật khẩu hiện tại không đúng' });
      }
      if (await bcrypt.compare(password, existing.password)) {
        return res.status(400).json({ success: false, message: 'Mật khẩu mới phải khác mật khẩu hiện tại' });
      }
      if (req.user.tokenVersion !== existing.token_version || existing.status !== 'ACTIVE') {
        return res.status(409).json({ success: false, message: 'Tài khoản đã thay đổi. Vui lòng đăng nhập lại và thử lại' });
      }
    }

    if (['SALES', 'NPP'].includes(req.user.role)) {
      const branchIds = await adminUserService.getBranchIds(req.user.id);
      if (!branchIds.includes(targetId)) {
        return res.status(403).json({ success: false, message: 'Không có quyền truy cập tài nguyên này' });
      }
      if (req.user.role === 'NPP' && targetId !== Number(req.user.id) && existing.role !== 'CTV') {
        return res.status(403).json({ success: false, message: 'NPP chỉ được đổi mật khẩu CTV trong nhánh' });
      }
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);
    if (!await adminUserService.updatePassword(id, hashedPassword, existing)) {
      return res.status(409).json({ success: false, message: 'Tài khoản đã thay đổi. Vui lòng tải lại và thử lại' });
    }
    console.warn(`[security] password changed target=${id} by=${req.user.id} self=${targetId === req.user.id}`);
    const auditWarning = await auditAccountChanges(req.user.id, targetId, [targetId === req.user.id ? 'password_change' : 'password_reset']);
    const user = await adminUserService.findById(id);
    res.json({ success: true, data: user, message: 'Đổi mật khẩu thành công', ...(auditWarning ? { audit_warning: auditWarning } : {}) });
  } catch (error) {
    console.error('Admin change password error:', error);
    res.status(500).json({ success: false, message: 'Lỗi server' });
  }
};
