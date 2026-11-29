-- 258-add-approved-at.sql
-- Thêm cột approved_at cho station_proposals để theo dõi ngày duyệt BCĐX.
-- (contract_signed_date đã có ở charging_stations.)

SET @has_approved_at := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'station_proposals' AND COLUMN_NAME = 'approved_at'
);
SET @sql_approved_at := IF(@has_approved_at = 0,
  'ALTER TABLE station_proposals ADD COLUMN approved_at DATETIME NULL COMMENT ''Ngày chuyển sang APPROVED (duyệt BCĐX)'' AFTER reviewed_at',
  'SELECT ''cot station_proposals.approved_at da ton tai'' AS info');
PREPARE stmt_approved_at FROM @sql_approved_at;
EXECUTE stmt_approved_at;
DEALLOCATE PREPARE stmt_approved_at;

-- Backfill charging_stations.contract_signed_date cho dữ liệu cũ.
UPDATE charging_stations
   SET contract_signed_date = COALESCE(contract_signed_date, contract_effective_date, updated_at, created_at)
 WHERE contract_status = 'DONE'
   AND contract_signed_date IS NULL;

-- Backfill station_proposals.approved_at từ activity log (chính xác hơn reviewed_at).
UPDATE station_proposals p
   SET approved_at = (
         SELECT MAX(l.created_at) FROM proposal_activity_logs l
          WHERE l.proposal_id = p.id AND l.action = 'status_change' AND l.to_status = 'APPROVED'
       )
 WHERE approved_at IS NULL
   AND EXISTS (
         SELECT 1 FROM proposal_activity_logs l
          WHERE l.proposal_id = p.id AND l.action = 'status_change' AND l.to_status = 'APPROVED'
       );

-- Fallback cho dữ liệu không có activity log: dùng reviewed_at.
UPDATE station_proposals
   SET approved_at = reviewed_at
 WHERE approved_at IS NULL
   AND reviewed_at IS NOT NULL
   AND status IN ('APPROVED', 'CONTRACT_SIGNED', 'CONTRACT_FAILED', 'DEPLOYING', 'ACTIVE', 'ARCHIVED');