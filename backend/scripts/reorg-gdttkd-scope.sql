-- ============================================================================
-- Reorg quyền GĐTTKD: 1 GĐTTKD quản lý toàn bộ sales, không phân biệt miền
-- Phòng ban gộp: "Phòng kinh doanh bán lẻ"
-- Chạy THỦ CÔNG (không qua migrate.sh). Xem lại @params + SELECT kiểm tra
-- ở BƯỚC 1 trước khi chạy các nhóm UPDATE ở BƯỚC 2-4.
--   SET @gdttkd_id   = <id tài khoản GĐTTKD duy nhất>;
-- ============================================================================

SET @gdttkd_id  = 260;                   -- id tài khoản GĐTTKD: thanhnn.egreen@tmt-vietnam.com
SET @new_dept   = 'Phòng kinh doanh bán lẻ';
SET @old_dept_1 = 'Trung tâm KD miền Bắc';
SET @old_dept_2 = 'Trung tâm KD miền Trung';
SET @old_dept_3 = 'Trung tâm KD miền Nam';

-- ----------------------------------------------------------------------------
-- BƯỚC 1 — KIỂM TRA (chỉ SELECT, xem trước)
-- ----------------------------------------------------------------------------

-- 1a. Phải có đúng 1 tài khoản ACTIVE còn giữ chức vụ GĐTTKD
SELECT u.id, u.full_name, u.status, u.parent_id,
       JSON_UNQUOTE(JSON_EXTRACT(u.custom_data, '$.department'))  AS department,
       JSON_UNQUOTE(JSON_EXTRACT(u.custom_data, '$.chuc_vu'))     AS chuc_vu,
       JSON_UNQUOTE(JSON_EXTRACT(u.custom_data, '$.vung_mien'))   AS vung_mien
  FROM users u
 WHERE JSON_UNQUOTE(JSON_EXTRACT(u.custom_data, '$.chuc_vu')) = 'Giám đốc Trung tâm Kinh doanh'
   AND u.status = 'ACTIVE';

-- 1b. GĐKV/CTV/NPP có vấn đề về cây quản lý:
--     parent trống, parent inactive, hoặc parent còn giữ chuc_vu GĐTTKD khác GĐTTKD mới
SELECT u.id, u.full_name, u.role,
       JSON_UNQUOTE(JSON_EXTRACT(u.custom_data, '$.department')) AS department,
       u.parent_id, p.full_name AS parent_name, p.status AS parent_status,
       JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.chuc_vu')) AS parent_chuc_vu
  FROM users u
  LEFT JOIN users p ON p.id = u.parent_id
 WHERE u.status = 'ACTIVE'
   AND u.id <> @gdttkd_id
   AND u.role IN ('CTV', 'NPP', 'SALES')
   AND JSON_UNQUOTE(JSON_EXTRACT(u.custom_data, '$.chuc_vu')) = 'Giám đốc Khu vực'
   AND (u.parent_id IS NULL
        OR p.id IS NULL
        OR p.status <> 'ACTIVE'
        OR (JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.chuc_vu')) = 'Giám đốc Trung tâm Kinh doanh'
            AND p.id <> @gdttkd_id));

-- 1c. Lead còn assigned_department cũ (3 phòng miền)
SELECT assigned_department, COUNT(*) AS so_lead
  FROM leads
 WHERE deleted_at IS NULL
   AND assigned_department IN (@old_dept_1 COLLATE utf8mb4_unicode_ci, @old_dept_2 COLLATE utf8mb4_unicode_ci, @old_dept_3 COLLATE utf8mb4_unicode_ci)
 GROUP BY assigned_department;

-- 1d. Data List routing theo miền
SELECT dl.id AS list_id, dl.name, dlr.id AS row_id, dlr.data
  FROM data_lists dl
  JOIN data_list_rows dlr ON dlr.list_id = dl.id
 WHERE dl.name = 'MKT Lead Routing';

-- ----------------------------------------------------------------------------
-- BƯỚC 2 — TỔ CHỨC (users)
-- ----------------------------------------------------------------------------

-- 2a. Tài khoản GĐTTKD: phòng ban mới + XÓA vung_mien
--     (vung_mien còn giá trị sẽ âm thầm bật lại lọc miền ở permission scope)
UPDATE users
   SET custom_data = JSON_SET(
         JSON_REMOVE(custom_data, '$.vung_mien'),
         '$.department', @new_dept,
         '$.chuc_vu', 'Giám đốc Trung tâm Kinh doanh')
 WHERE id = @gdttkd_id
   AND JSON_VALID(custom_data)
   AND (JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) <> @new_dept
        OR JSON_EXTRACT(custom_data, '$.vung_mien') IS NOT NULL
        OR JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.chuc_vu')) <> 'Giám đốc Trung tâm Kinh doanh');

-- 2b. Gộp mọi nhân sự còn ở 3 phòng miền cũ vào phòng mới
--     (CTV/NPP/GĐKV/lead... chỉ đổi DEPARTMENT, không đổi parent_id)
UPDATE users
   SET custom_data = JSON_SET(custom_data, '$.department', @new_dept)
 WHERE JSON_VALID(custom_data)
   AND status = 'ACTIVE'
   AND id <> @gdttkd_id
   AND JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department'))
         IN (@old_dept_1, @old_dept_2, @old_dept_3);

-- 2c. Con của tài khoản còn giữ chuc_vu GĐTTKD (khác GĐTTKD mới) → trỏ về GĐTTKD mới
UPDATE users u
  JOIN users p ON p.id = u.parent_id
   SET u.parent_id = @gdttkd_id
 WHERE u.status = 'ACTIVE'
   AND u.id <> @gdttkd_id
   AND p.id <> @gdttkd_id
   AND JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.chuc_vu')) = 'Giám đốc Trung tâm Kinh doanh';

-- ----------------------------------------------------------------------------
-- BƯỚC 3 — LEAD: gộp assigned_department cũ → phòng mới
--     (lead_assignments.assigned_department là lịch sử — KHÔNG sửa)
-- ----------------------------------------------------------------------------
UPDATE leads
   SET assigned_department = @new_dept
 WHERE deleted_at IS NULL
   AND assigned_department IN (@old_dept_1 COLLATE utf8mb4_unicode_ci, @old_dept_2 COLLATE utf8mb4_unicode_ci, @old_dept_3 COLLATE utf8mb4_unicode_ci);

-- ----------------------------------------------------------------------------
-- BƯỚC 4 — DATA LIST "MKT Lead Routing": mọi dòng → phòng mới
-- ----------------------------------------------------------------------------
UPDATE data_list_rows dlr
   JOIN data_lists dl ON dl.id = dlr.list_id
   SET dlr.data = JSON_SET(dlr.data, '$.department', @new_dept)
 WHERE dl.name = 'MKT Lead Routing'
   AND JSON_VALID(dlr.data)
   AND JSON_UNQUOTE(JSON_EXTRACT(dlr.data, '$.department')) <> @new_dept;

-- ----------------------------------------------------------------------------
-- BƯỚC 5 — KIỂM TRA LẠI sau khi chạy
-- ----------------------------------------------------------------------------
-- 5a. Đúng 1 GĐTTKD, không còn vung_mien
SELECT id, full_name,
       JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) AS department,
       JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.vung_mien'))  AS vung_mien
  FROM users
 WHERE JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.chuc_vu')) = 'Giám đốc Trung tâm Kinh doanh'
   AND status = 'ACTIVE';

-- 5b. Không còn lead nào ở phòng miền cũ
SELECT COUNT(*) AS con_lai FROM leads
 WHERE deleted_at IS NULL
   AND assigned_department IN (@old_dept_1 COLLATE utf8mb4_unicode_ci, @old_dept_2 COLLATE utf8mb4_unicode_ci, @old_dept_3 COLLATE utf8mb4_unicode_ci);

-- 5c. Routing data list đã trỏ phòng mới
SELECT dlr.data FROM data_lists dl
  JOIN data_list_rows dlr ON dlr.list_id = dl.id
 WHERE dl.name = 'MKT Lead Routing';
