SET @exists := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='proposal_signature_rounds' AND COLUMN_NAME='signing_completed_at');
SET @sql := IF(@exists=0,
  'ALTER TABLE proposal_signature_rounds ADD COLUMN signing_completed_at DATETIME NULL',
  'SELECT ''signing_completed_at already exists'' AS info');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @exists := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='proposal_signature_rounds' AND COLUMN_NAME='completion_source');
SET @sql := IF(@exists=0,
  'ALTER TABLE proposal_signature_rounds ADD COLUMN completion_source VARCHAR(16) NULL',
  'SELECT ''completion_source already exists'' AS info');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @exists := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='proposal_signature_rounds' AND COLUMN_NAME='chairman_uploaded_at');
SET @sql := IF(@exists=0,
  'ALTER TABLE proposal_signature_rounds ADD COLUMN chairman_uploaded_at DATETIME NULL',
  'SELECT ''chairman_uploaded_at already exists'' AS info');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
