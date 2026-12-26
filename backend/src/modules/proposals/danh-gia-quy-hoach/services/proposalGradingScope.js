const grading = require('../../services/proposalGradingService');
const adminProposals = require('../../services/adminProposalService');

module.exports = async (user) => {
  if (!user) return { role: null };
  if (user.role === 'SUPER_ADMIN') {
    return { all: true, role: user.role, userId: user.id, gradeRole: grading.BOTH_ROLE };
  }
  const { department, chucVu } = await grading.getUserGradingProfile(user.id);
  const gradeRole = grading.resolveEffectiveGradingRole({
    role: user.role, department, chucVu
  });
  if (user.role === 'ADMIN' || gradeRole) {
    return { all: true, role: user.role, userId: user.id, gradeRole, department };
  }
  if (user.role === 'SALES') {
    const branchIds = await adminProposals.getBranchUserIds(user.id);
    return { role: 'SALES', branchIds, userId: user.id, gradeRole: null };
  }
  if (user.role === 'CTV' || user.role === 'NPP') {
    return { role: user.role, userId: user.id, gradeRole: null };
  }
  return { role: user.role, gradeRole: null };
};
