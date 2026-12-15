const express = require('express');
const { requireAuth } = require('../../../middlewares/auth');
const devices = require('./deviceService');

function createDeviceRoutes({ origin }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.get('Origin') !== origin || req.get('X-TMT-Session') !== '1') {
      return res.status(403).json({ success: false, code: 'INVALID_ORIGIN', message: 'Yêu cầu không hợp lệ' });
    }
    return next();
  }, requireAuth);

  router.get('/', async (req, res) => {
    try {
      return res.json({ success: true, data: { devices: await devices.listDevices(req.user.id) } });
    } catch (error) {
      if (error instanceof devices.DeviceError) {
        return res.status(error.status).json({ success: false, code: error.code, message: error.message });
      }
      console.error('[AuthDevices] Không thể tải danh sách thiết bị:', error.name);
      return res.status(500).json({ success: false, message: 'Không thể tải danh sách thiết bị' });
    }
  });

  router.post('/:deviceId/revoke', async (req, res) => {
    try {
      await devices.revokeDevice(req.user.id, req.params.deviceId);
      return res.json({ success: true });
    } catch (error) {
      if (error instanceof devices.DeviceError) {
        return res.status(error.status).json({ success: false, code: error.code, message: error.message });
      }
      console.error('[AuthDevices] Không thể đăng xuất thiết bị:', error.name);
      return res.status(500).json({ success: false, message: 'Không thể đăng xuất thiết bị' });
    }
  });

  return router;
}

module.exports = createDeviceRoutes;
