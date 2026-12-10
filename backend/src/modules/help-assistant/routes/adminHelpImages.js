const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { requireAuth, requireSuperAdmin } = require('../../../middlewares/auth');
const fileController = require('../../../controllers/fileController');
const { MAX_UPLOAD_BYTES } = require('../../../utils/uploadLimits');

const router = express.Router();
const extensions = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };
const storage = multer.diskStorage({
  destination(req, file, callback) {
    const dir = path.join(__dirname, '../../../../storage/uploads/help-images');
    fs.mkdirSync(dir, { recursive: true });
    callback(null, dir);
  },
  filename(req, file, callback) {
    callback(null, `${crypto.randomBytes(24).toString('hex')}${extensions[file.mimetype]}`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter(req, file, callback) {
    const mime = String(file.mimetype || '').toLowerCase();
    const extension = path.extname(file.originalname || '').toLowerCase();
    if (!extensions[mime] || ![extensions[mime], ...(mime === 'image/jpeg' ? ['.jpeg'] : [])].includes(extension) ||
        /\.(?:svg|html?|js|mjs|exe|php|phtml|sh|bat|cmd|msi|dll|jar|py|pl|cgi)(?:\.|$)/i.test(file.originalname || '')) {
      return callback(Object.assign(new Error('Chỉ chấp nhận ảnh JPG, PNG, GIF hoặc WebP hợp lệ'), { code: 'INVALID_HELP_IMAGE' }));
    }
    file.mimetype = mime;
    callback(null, true);
  },
});

/**
 * @swagger
 * /api/admin/help/images:
 *   post:
 *     tags: [Help Admin]
 *     summary: Upload ảnh hướng dẫn (SUPER_ADMIN)
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [file]
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *     responses:
 *       201:
 *         description: Upload thành công
 *       400:
 *         description: Ảnh không hợp lệ hoặc quá giới hạn
 */
router.post('/', requireAuth, requireSuperAdmin, upload.single('file'), fileController.upload);
router.use((err, req, res, next) => {
  if (!err) return next();
  if (err instanceof multer.MulterError || err.code === 'INVALID_HELP_IMAGE') {
    return res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'Ảnh vượt quá giới hạn' : err.message });
  }
  console.error('Help image upload error:', err);
  return res.status(500).json({ success: false, message: 'Lỗi server' });
});

module.exports = router;
