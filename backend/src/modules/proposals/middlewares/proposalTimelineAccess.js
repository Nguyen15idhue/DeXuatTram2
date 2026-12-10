const {
  requireProposalInfoManager, requireUserManager, requireProposalReportManager
} = require('../../../middlewares/auth');

const gates = new Map([
  ['general', requireProposalInfoManager],
  ['grading', requireProposalInfoManager],
  ['review', requireUserManager],
  ['layout', requireUserManager],
  ['report', requireProposalReportManager],
  ['approval', requireUserManager],
  ['signature', requireProposalInfoManager],
  ['request', requireProposalInfoManager],
  ['signature-config', requireUserManager]
]);

module.exports = (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (req.query.context === undefined) return requireProposalInfoManager(req, res, next);
  const gate = gates.get(req.query.context);
  if (!gate) return res.status(400).json({ success: false, message: 'Ngữ cảnh xem log không hợp lệ' });
  return gate(req, res, next);
};
