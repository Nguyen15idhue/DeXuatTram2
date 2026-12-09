const detail = require('../services/proposalDetailEditReadService');
const writer = require('../services/proposalDetailEditWriteService');

const read = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (process.env.PROPOSAL_DETAIL_EDIT_ENABLED !== 'true') {
    return res.status(503).json({ success: false, message: 'Chức năng sửa chi tiết chưa được bật' });
  }
  try {
    const data = await detail.read(req.params.id);
    return res.json({ success: true, data });
  } catch (error) {
    if (error.statusCode === 400 || error.statusCode === 404) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error('[ProposalDetailEdit] Failed to load proposal:', error);
    return res.status(500).json({ success: false, message: 'Không thể tải dữ liệu đề xuất' });
  }
};

const update = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (process.env.PROPOSAL_DETAIL_EDIT_ENABLED !== 'true') {
    return res.status(503).json({ success: false, message: 'Chức năng sửa chi tiết chưa được bật' });
  }
  try {
    const data = await writer.update(req.params.id, req.body, req.user, { basicOnly: true });
    return res.json({ success: true, data, message: 'Đã lưu thông tin đề xuất' });
  } catch (error) {
    if ([400, 403, 404, 409].includes(error.statusCode)) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error('[ProposalDetailEdit] Failed to update proposal:', error);
    return res.status(500).json({ success: false, message: 'Không thể lưu thông tin đề xuất' });
  }
};

module.exports = { read, update };
