-- ============================================================================
-- 277-users-dept-rename-and-region.sql
-- 1) Đổi tên 2 phòng (field options + users + leads + lead_assignments + Data List
--    "MKT Lead Routing"):
--      "Phòng kinh doanh bán lẻ"  -> "Trung tâm kinh doanh bán lẻ và bán hàng dự án"
--      "Phòng kinh doanh bán buôn" -> "Trung tâm kinh doanh bán buôn"
-- 2) Thêm field "Miền" cho users (users.custom_data.vung_mien, select Bắc/Trung/Nam):
--    field_definitions + form 15 (create) + form 16 (view/edit) + view 7 (bảng users)
-- Idempotent: chạy lại lần 2 -> 0 thay đổi.
-- KHÔNG đụng: proposal_signature_configs.signer_department (snapshot lịch sử), log.
-- Backfill miền cho user cũ: backend/scripts/backfill-user-regions.js (chạy tay, riêng).
-- ============================================================================

-- Collation: leads/lead_assignments.assigned_department là utf8mb4_unicode_ci còn
-- kết nối mặc định utf8mb4_0900_ai_ci => so sánh hỗn hợp raise ERROR 1267.
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

SET @old_le  = 'Phòng kinh doanh bán lẻ';
SET @new_le  = 'Trung tâm kinh doanh bán lẻ và bán hàng dự án';
SET @old_bb  = 'Phòng kinh doanh bán buôn';
SET @new_bb  = 'Trung tâm kinh doanh bán buôn';

-- ----------------------------------------------------------------------------
-- BƯỚC 1 — Options dropdown "Phòng ban" (field_definitions users.department)
-- ----------------------------------------------------------------------------
-- 1a. Đổi tên option bán buôn (label + value cùng chuỗi, REPLACE bắt cả 2)
UPDATE field_definitions
   SET options = REPLACE(options, CONCAT('"', @old_bb, '"'), CONCAT('"', @new_bb, '"'))
 WHERE entity = 'users' AND `key` = 'department'
   AND options LIKE CONCAT('%"', @old_bb, '"%');

-- 1b. Đổi tên option bán lẻ (dev/prod có thể KHÔNG còn option này — 46 user vẫn lưu
--     giá trị cũ do reorg-gdttkd-scope.sql không đụng options → REPLACE là no-op)
UPDATE field_definitions
   SET options = REPLACE(options, CONCAT('"', @old_le, '"'), CONCAT('"', @new_le, '"'))
 WHERE entity = 'users' AND `key` = 'department'
   AND options LIKE CONCAT('%"', @old_le, '"%');

-- 1c. Nếu option bán lẻ mới vẫn chưa có (trường hợp 1b no-op) → thêm vào cuối mảng
UPDATE field_definitions
   SET options = JSON_ARRAY_APPEND(options, '$', JSON_OBJECT(
         'color', '#ea580c',
         'label', @new_le,
         'value', @new_le,
         'borderRadius', 'rounded'))
 WHERE entity = 'users' AND `key` = 'department'
   AND options NOT LIKE CONCAT('%"', @new_le, '"%');

-- ----------------------------------------------------------------------------
-- BƯỚC 2 — Dữ liệu
-- ----------------------------------------------------------------------------
-- 2a. users.custom_data.department
UPDATE users
   SET custom_data = JSON_SET(custom_data, '$.department', @new_le)
 WHERE JSON_VALID(custom_data)
   AND JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) = @old_le;

UPDATE users
   SET custom_data = JSON_SET(custom_data, '$.department', @new_bb)
 WHERE JSON_VALID(custom_data)
   AND JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) = @old_bb;

-- 2b. leads.assigned_department
UPDATE leads
   SET assigned_department = @new_le
 WHERE assigned_department = @old_le COLLATE utf8mb4_unicode_ci;

UPDATE leads
   SET assigned_department = @new_bb
 WHERE assigned_department = @old_bb COLLATE utf8mb4_unicode_ci;

-- 2c. lead_assignments.assigned_department (lịch sử — đổi tên thuần, giữ nội dung)
UPDATE lead_assignments
   SET assigned_department = @new_le
 WHERE assigned_department = @old_le COLLATE utf8mb4_unicode_ci;

UPDATE lead_assignments
   SET assigned_department = @new_bb
 WHERE assigned_department = @old_bb COLLATE utf8mb4_unicode_ci;

-- 2d. Data List "MKT Lead Routing" (rows.data.$.department)
UPDATE data_list_rows r
  JOIN data_lists l ON l.id = r.list_id
   SET r.data = JSON_SET(r.data, '$.department', @new_le)
 WHERE l.name = 'MKT Lead Routing'
   AND JSON_VALID(r.data)
   AND JSON_UNQUOTE(JSON_EXTRACT(r.data, '$.department')) = @old_le;

UPDATE data_list_rows r
  JOIN data_lists l ON l.id = r.list_id
   SET r.data = JSON_SET(r.data, '$.department', @new_bb)
 WHERE l.name = 'MKT Lead Routing'
   AND JSON_VALID(r.data)
   AND JSON_UNQUOTE(JSON_EXTRACT(r.data, '$.department')) = @old_bb;

-- ----------------------------------------------------------------------------
-- BƯỚC 3 — Field "Miền" cho users (custom_data.vung_mien)
-- ----------------------------------------------------------------------------
-- 3a. Field definition (select, options giống field vung_mien của station_proposals:
--     value Bắc/Trung/Nam, label Miền Bắc/Trung/Nam)
INSERT INTO field_definitions
    (entity, `key`, label, type, display_format, source_type, required, options,
     option_style, status, is_locked)
SELECT 'users', 'vung_mien', 'Miền', 'select', 'plain', 'json', 0,
       '[{"color": "#666666", "label": "Miền Bắc", "value": "Bắc", "borderRadius": "rounded"}, {"color": "#666666", "label": "Miền Trung", "value": "Trung", "borderRadius": "rounded"}, {"color": "#666666", "label": "Miền Nam", "value": "Nam", "borderRadius": "rounded"}]',
       '{"defaultColor": "#666666", "defaultBorderRadius": "rounded"}',
       'active', 0
  FROM DUAL
 WHERE NOT EXISTS (SELECT 1 FROM field_definitions
                    WHERE entity = 'users' AND `key` = 'vung_mien');

-- 3b. Form 15 (create) + Form 16 (view/edit) — order_index 11 (sau avatar = 10)
INSERT INTO form_fields (form_id, field_id, order_index, visible)
SELECT f.id, fd.id, 11, 1
  FROM forms f
  JOIN field_definitions fd ON fd.entity = 'users' AND fd.`key` = 'vung_mien'
 WHERE f.id IN (15, 16)
   AND NOT EXISTS (SELECT 1 FROM form_fields ff
                    WHERE ff.form_id = f.id AND ff.field_id = fd.id);

-- 3c. View 7 (bảng /admin/users) — cột cuối, order_index 8
INSERT INTO view_fields (view_id, field_id, order_index, visible, width, sortable, filterable)
SELECT 7, fd.id, 8, 1, 100, 1, 1
  FROM field_definitions fd
 WHERE fd.entity = 'users' AND fd.`key` = 'vung_mien'
   AND NOT EXISTS (SELECT 1 FROM view_fields vf
                    WHERE vf.view_id = 7 AND vf.field_id = fd.id);
