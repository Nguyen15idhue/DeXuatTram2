const err = (message, statusCode) => Object.assign(new Error(message), { statusCode });

exports.assertReadAccess = async ({ user, id, context, requestId }) => {
  if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
    throw err('Đề xuất không hợp lệ', 400);
  }
  switch (context) {
    case 'general': {
      const access = require('./proposalAccessService');
      const proposal = await access.loadAccessRow(id);
      if (!proposal) throw err('Không tìm thấy đề xuất', 404);
      if (!await access.canViewProposal(user, proposal)) throw err('Không có quyền xem đề xuất này', 403);
      return;
    }
    case 'grading':
      await require('./proposalGradingService').assertDetailReadAccess(id, user);
      return;
    case 'review':
      await require('./proposalReviewService').assertDetailReadAccess(id, user);
      return;
    case 'layout':
      await require('./proposalDesignService').assertDetailReadAccess({ user, id });
      return;
    case 'report':
      await require('./proposalReportService').assertDetailReadAccess({ user, id });
      return;
    case 'approval':
    case 'signature-config':
      await require('./proposalApprovalService').assertDetailReadAccess({ user, id });
      return;
    case 'signature':
      await require('./proposalSignatureService').assertDetailReadAccess({ user, id });
      return;
    case 'request': {
      if (typeof requestId !== 'string' || !/^[1-9]\d*$/.test(requestId)
        || !Number.isSafeInteger(Number(requestId))) throw err('Yêu cầu không hợp lệ', 400);
      const request = await require('./proposalRequestService').getRequestContext(requestId, user);
      if (Number(request.proposal_id) !== Number(id)) throw err('Yêu cầu không thuộc đề xuất này', 404);
      return;
    }
    default:
      throw err('Ngữ cảnh xem log không hợp lệ', 400);
  }
};
