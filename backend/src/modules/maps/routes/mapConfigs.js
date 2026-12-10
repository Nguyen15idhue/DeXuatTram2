const express = require('express');
const router = express.Router();
const { requireAuth, requireSuperAdmin } = require('../../../middlewares/auth');
const mapConfigController = require('../controllers/mapConfigController');

/**
 * @swagger
 * /api/map-configs/tile-providers:
 *   get:
 *     tags: [Map Config]
 *     summary: Danh sách tile providers có sẵn
 *     description: Trả về danh sách các tile provider miễn phí đã tích hợp
 *     responses:
 *       200:
 *         description: Thành công
 */
router.get('/tile-providers', mapConfigController.getTileProviders);

/**
 * @swagger
 * /api/map-configs:
 *   get:
 *     tags: [Map Config]
 *     summary: Lấy cấu hình bản đồ
 *     description: Lấy config theo entity (stations mặc định). Trả kèm `renderer`, `tile_mode`, `default_mode` và `layers_config`; ẩn `api_key`/secret trong `tile_url` khi proxy.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: entity
 *         schema:
 *           type: string
 *           default: stations
 *     responses:
 *       200:
 *         description: Thành công
 */
router.get('/', mapConfigController.getConfig);

/**
 * @swagger
 * /api/map-configs/admin:
 *   get:
 *     tags: [Map Config]
 *     summary: Lấy cấu hình bản đồ đầy đủ (gồm API key) cho admin
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: entity
 *         schema:
 *           type: string
 *           default: stations
 *     responses:
 *       200:
 *         description: Thành công
 *       401:
 *         description: Chưa đăng nhập
 */
router.get('/admin', requireAuth, requireSuperAdmin, mapConfigController.getAdminConfig);

/**
 * @swagger
 * /api/map-configs:
 *   post:
 *     tags: [Map Config]
 *     summary: Tạo cấu hình bản đồ mới
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       201:
 *         description: Tạo thành công
 */
router.post('/', requireAuth, requireSuperAdmin, mapConfigController.createConfig);

/**
 * @swagger
 * /api/map-configs/{id}:
 *   put:
 *     tags: [Map Config]
  *     summary: Cập nhật cấu hình bản đồ
  *     description: Chỉ nhận các cột trong allow-list (name, tile_provider_id, style_url, renderer, tile_mode, retina, default_mode, layers_config, show_cluster, cluster_radius 20-150, cluster_max_zoom 8-20...). Cột lạ bị bỏ qua. `layers_config` là JSON mảng layer.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Cập nhật thành công
 */
router.put('/:id', requireAuth, requireSuperAdmin, mapConfigController.updateConfig);

/**
 * @swagger
 * /api/map-configs/{id}:
 *   delete:
 *     tags: [Map Config]
 *     summary: Xoá cấu hình bản đồ
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Xoá thành công
 */
router.delete('/:id', requireAuth, requireSuperAdmin, mapConfigController.deleteConfig);

module.exports = router;
