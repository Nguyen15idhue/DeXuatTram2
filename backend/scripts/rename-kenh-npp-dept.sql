-- ============================================================================
-- rename-kenh-npp-dept.sql
-- Đổi department của user kênh NPP: "Kênh Nhà phân phối" -> "Phòng kinh doanh bán buôn"
-- Lý do: dropdown options của field "Phòng ban" (users) đã rename trước đó sang
--        "Phòng kinh doanh bán buôn" nhưng 13 user còn lưu giá trị cũ =>
--        cột "Phòng ban đề xuất" (owner_department, tính live từ user) vẫn hiện tên cũ.
-- Cách chạy:
--   docker exec -i station-mysql mysql -u root -p<pass> station_management \
--     --default-character-set=utf8mb4 < backend/scripts/rename-kenh-npp-dept.sql
-- Ảnh hưởng: chỉ bảng `users` (khác bảng: 0 dòng). Backup đã lấy trước khi chạy.
-- ============================================================================

-- Collation: several columns (leads/lead_assignments.assigned_department) are
-- utf8mb4_unicode_ci while the default connection is utf8mb4_0900_ai_ci =>
-- plain comparisons raise ERROR 1267. Align the session collation first.
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

SET @old_dept = 'Kênh Nhà phân phối';
SET @new_dept = 'Phòng kinh doanh bán buôn';

-- ----------------------------------------------------------------------------
-- BƯỚC 1 — Kiểm tra trước khi sửa (mong đợi: users_kenh = 13, 0 ở bảng khác)
-- ----------------------------------------------------------------------------
SELECT 'users' AS bang, COUNT(*) AS so_dong
  FROM users
 WHERE JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) = @old_dept;

SELECT 'leads.assigned_department' AS bang, COUNT(*) AS so_dong
  FROM leads WHERE assigned_department = @old_dept;

SELECT 'lead_assignments' AS bang, COUNT(*) AS so_dong
  FROM lead_assignments WHERE assigned_department = @old_dept;

SELECT 'data_list_rows' AS bang, COUNT(*) AS so_dong
  FROM data_list_rows WHERE data LIKE CONCAT('%', @old_dept, '%');

SELECT 'station_proposals.custom_data' AS bang, COUNT(*) AS so_dong
  FROM station_proposals WHERE custom_data LIKE CONCAT('%', @old_dept, '%');

SELECT id, full_name, role, status,
       JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) AS dept_cu
  FROM users
 WHERE JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) = @old_dept
 ORDER BY id;

-- ----------------------------------------------------------------------------
-- BƯỚC 2 — Đổi department (mọi status, mọi role)
-- ----------------------------------------------------------------------------
UPDATE users
   SET custom_data = JSON_SET(custom_data, '$.department', @new_dept)
 WHERE JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) = @old_dept;

-- ----------------------------------------------------------------------------
-- BƯỚC 3 — Kiểm tra sau (mong đợi: users_moi = 13, users_con_cuu = 0)
-- ----------------------------------------------------------------------------
SELECT COUNT(*) AS users_moi
  FROM users
 WHERE JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) = @new_dept;

SELECT COUNT(*) AS users_con_cuu
  FROM users
 WHERE JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) = @old_dept;

SELECT id, full_name, role, status,
       JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) AS dept_moi
  FROM users
 WHERE JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) = @new_dept
 ORDER BY id;
