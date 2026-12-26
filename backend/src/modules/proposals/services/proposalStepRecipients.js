const pool = require('../../../utils/db');

const parseCustomData = (value) => {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return {}; }
};

const loadActiveUsers = async () => {
  const [rows] = await pool.query("SELECT id, role, parent_id, custom_data FROM users WHERE status = 'ACTIVE'");
  return rows.map((row) => {
    const custom = parseCustomData(row.custom_data);
    return {
      id: Number(row.id),
      role: row.role,
      parentId: row.parent_id ? Number(row.parent_id) : null,
      department: custom.department || null,
      chucVu: custom.chuc_vu || null,
      customData: custom
    };
  });
};

const proposalRegion = (proposal) => {
  const proposalReviewService = require('./proposalReviewService');
  return proposalReviewService.resolveRegion(parseCustomData(proposal.custom_data).vung_mien);
};

const userCanGrade = (user, department) => {
  const gradingService = require('./proposalGradingService');
  if (user.role === 'SUPER_ADMIN') return true;
  if (!['ADMIN', 'SALES'].includes(user.role)) return false;
  if (gradingService.resolveGradingRole(user.department) === department) return true;
  // Kế hoạch 87: GĐTTKD chấm được Pháp lý (song song Back Office)
  if (department !== 'PL') return false;
  try {
    return require('./proposalReviewService').resolveRoleKey({
      role: user.role, department: user.department, chucVu: user.chucVu
    }) === 'GDTTKD';
  } catch { return false; }
};

const gradingUsers = async (proposal, departments, { requireMissingScore = true } = {}) => {
  const gradingService = require('./proposalGradingService');
  const custom = parseCustomData(proposal.custom_data);
  const legalDocsComplete = gradingService.getLegalDocsState(custom).complete;
  const requestedDepartments = new Set(departments);
  const users = await loadActiveUsers();

  return users
    .filter((user) => {
      const userDepartments = ['QH', 'PL'].filter((department) => (
        requestedDepartments.has(department) && userCanGrade(user, department)
      ));
      return userDepartments.some((department) => {
        if (department === 'PL' && !legalDocsComplete) return false;
        if (!requireMissingScore) return true;
        const score = department === 'QH' ? proposal.quy_hoach_score : proposal.phap_ly_score;
        return score === null || score === undefined;
      });
    })
    .map((user) => user.id);
};

const reviewUsers = async (proposal, roleKeys) => {
  const proposalReviewService = require('./proposalReviewService');
  const requestedRoles = new Set(roleKeys);
  const users = await loadActiveUsers();
  const allUsers = requestedRoles.has(proposalReviewService.REVIEW_ROLE.GDTTKD)
    ? (await pool.query('SELECT id, parent_id, custom_data FROM users'))[0] : [];
  const matchedIds = new Set();
  for (const user of users) {
    const roleKey = proposalReviewService.resolveRoleKey({
      role: user.role, department: user.department, chucVu: user.chucVu
    });
    if (roleKey !== proposalReviewService.REVIEW_ROLE.GDTTKD || !requestedRoles.has(roleKey)) continue;
    const reviewScope = require('./proposalReviewScope');
    const scope = await reviewScope.build({ id: user.id, department: user.department }, allUsers);
    if (reviewScope.matches(scope, proposal)) matchedIds.add(user.id);
  }

  return users
    .filter((user) => {
      if (user.role === 'SUPER_ADMIN') return true;
      if (!['ADMIN', 'SALES'].includes(user.role)) return false;
      const roleKey = proposalReviewService.resolveRoleKey({
        role: user.role,
        department: user.department,
        chucVu: user.chucVu
      });
      if (!requestedRoles.has(roleKey)) return false;
      if (roleKey === proposalReviewService.REVIEW_ROLE.GDTTKD) {
        return matchedIds.has(user.id);
      }
      return true;
    })
    .map((user) => user.id);
};

const layoutUsers = async () => {
  const designService = require('./proposalDesignService');
  const users = await loadActiveUsers();
  return users
    .filter((user) => user.role === 'SUPER_ADMIN'
      || (['ADMIN', 'SALES'].includes(user.role)
        && designService.resolveDesignRole(user.department) === designService.LAYOUT_ROLE))
    .map((user) => user.id);
};

const reportUploadUsers = async (proposal) => {
  const proposalReviewService = require('./proposalReviewService');
  const users = await loadActiveUsers();
  const reviewScope = require('./proposalReviewScope');
  const managers = users.filter((user) => ['ADMIN', 'SALES'].includes(user.role)
    && proposalReviewService.resolveRoleKey({
      role: user.role, department: user.department, chucVu: user.chucVu
    }) === proposalReviewService.REVIEW_ROLE.GDTTKD);
  const allUsers = managers.length ? (await pool.query('SELECT id, parent_id, custom_data FROM users'))[0] : [];
  const managerIds = new Set();
  for (const manager of managers) {
    const scope = await reviewScope.build({ id: manager.id, department: manager.department }, allUsers);
    if (reviewScope.matches(scope, proposal)) managerIds.add(manager.id);
  }
  const ownerId = Number(proposal.user_id) || null;
  const custom = parseCustomData(proposal.custom_data);
  const responsibleIds = [ownerId, custom.nguoi_phu_trach?.id, custom.sales_quan_ly?.id].map(Number).filter(Boolean);
  const ancestors = await Promise.all(responsibleIds.map((id) => require('../../identity/accounts/adminUser.service').getAncestorIds(id)));
  const ancestorIds = new Set([...responsibleIds, ...ancestors.flat().map(Number)]);

  return users
    .filter((user) => {
      if (user.role === 'SUPER_ADMIN') return true;
      if (['ADMIN', 'SALES'].includes(user.role)
        && require('./proposalReportService').isBackOffice(user.department)) return true;
      const roleKey = proposalReviewService.resolveRoleKey({
        role: user.role,
        department: user.department,
        chucVu: user.chucVu
      });
      if (roleKey === proposalReviewService.REVIEW_ROLE.TGD) return false;
      if (roleKey === proposalReviewService.REVIEW_ROLE.GDTTKD) return managerIds.has(user.id);
      return (ownerId && user.id === ownerId)
        || (['ADMIN', 'SALES', 'NPP'].includes(user.role) && ancestorIds.has(user.id));
    })
    .map((user) => user.id);
};

const reportReviewUsers = async () => {
  const reportService = require('./proposalReportService');
  const users = await loadActiveUsers();
  return users
    .filter((user) => user.role === 'SUPER_ADMIN'
      || (['ADMIN', 'SALES'].includes(user.role)
        && reportService.isBackOffice(user.department)))
    .map((user) => user.id);
};

const resolveGradingTasks = async (status, proposal) => {
  const taskDepartments = new Map();
  const [supplements] = await pool.query(
    "SELECT grading_supplement_parts FROM proposal_requests WHERE proposal_id = ? AND request_type = 'SUPPLEMENT' AND status = 'OPEN'",
    [proposal.id]
  );
  const gradingSupplement = require('./gradingSupplement');
  const scoreByDepartment = {
    QH: proposal.quy_hoach_score,
    PL: proposal.phap_ly_score
  };

  if (status === 'RE_GRADING') {
    const [requests] = await pool.query(
      `SELECT target_department, target_title FROM proposal_requests
       WHERE proposal_id = ? AND request_type = 'RE_GRADE' AND status = 'OPEN'`,
      [proposal.id]
    );
    requests.forEach((request) => {
      const department = String(request.target_department || '').trim().toUpperCase();
      const title = String(request.target_title || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      if (department === 'QH' || title.includes('quy hoach') || title.includes('hai phong')) taskDepartments.set('QH', 'regrade');
      if (department === 'PL' || title.includes('phap ly') || title.includes('hai phong')) taskDepartments.set('PL', 'regrade');
    });
  }

  if (['GRADING', 'GDTTKD_EVALUATING', 'RE_GDTTKD_EVALUATING', 'RE_GRADING'].includes(status)) {
    ['QH', 'PL'].forEach((department) => {
      if (scoreByDepartment[department] === null || scoreByDepartment[department] === undefined) {
        if (!taskDepartments.has(department)) taskDepartments.set(department, 'grading');
      }
    });
  }

  const taskLabels = {
    QH: 'Quy hoạch',
    PL: 'Back Office (Pháp lý)'
  };
  const tasks = [];
  for (const [department, taskType] of taskDepartments) {
    if (gradingSupplement.isBlocked(supplements, department)) continue;
    const userIds = await gradingUsers(proposal, [department], {
      requireMissingScore: taskType !== 'regrade'
    });
    if (userIds.length === 0) continue;
    tasks.push({
      department,
      departmentLabel: taskLabels[department],
      type: taskType,
      userIds,
      title: taskType === 'regrade'
        ? `Đề xuất cần chấm điểm lại – Phòng ${taskLabels[department]}`
        : `Đề xuất cần hoàn tất chấm điểm – Phòng ${taskLabels[department]}`
    });
  }
  return tasks;
};

const resolveStepRecipients = async (status, proposal) => {
  switch (status) {
    case 'PENDING':
    case 'REJECTED':
    case 'INFOR_WAITING':
      return proposal.user_id ? [Number(proposal.user_id)] : [];
    case 'GRADING':
    case 'RE_GRADING':
      return [];
    case 'GDTTKD_EVALUATING':
    case 'RE_GDTTKD_EVALUATING':
      return reviewUsers(proposal, [require('./proposalReviewService').REVIEW_ROLE.GDTTKD]);
    case 'TGD_REVIEW':
      return reviewUsers(proposal, [require('./proposalReviewService').REVIEW_ROLE.TGD]);
    case 'DESIGNING':
      return layoutUsers();
    case 'PROPOSAL_REPORT_CREATING':
    case 'PROPOSAL_REPORT_RE_CREATING':
    case 'PROPOSAL_REPORT_UPDATING':
      return reportUploadUsers(proposal);
    case 'PROPOSAL_REPORT_REVIEWING':
      return reportReviewUsers();
    default:
      return [];
  }
};

exports.STEP_RECIPIENT_STATUSES = [
  'PENDING', 'REJECTED', 'GRADING', 'GDTTKD_EVALUATING', 'RE_GDTTKD_EVALUATING',
  'RE_GRADING', 'TGD_REVIEW', 'DESIGNING', 'INFOR_WAITING',
  'PROPOSAL_REPORT_CREATING', 'PROPOSAL_REPORT_RE_CREATING',
  'PROPOSAL_REPORT_REVIEWING', 'PROPOSAL_REPORT_UPDATING'
];

exports.resolveStepRecipients = async (status, proposal) => {
  const ids = await resolveStepRecipients(status, proposal);
  return [...new Set(ids.map(Number).filter(Boolean))];
};

exports.resolveGradingTasks = resolveGradingTasks;
exports.proposalRegion = proposalRegion;
