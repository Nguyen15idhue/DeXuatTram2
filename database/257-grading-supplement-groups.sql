SET @column_exists := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposal_requests'
    AND COLUMN_NAME = 'grading_supplement_parts'
);
SET @sql := IF(@column_exists = 0,
  'ALTER TABLE proposal_requests ADD COLUMN grading_supplement_parts JSON NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @column_exists := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposal_requests'
    AND COLUMN_NAME = 'grading_supplement_version'
);
SET @sql := IF(@column_exists = 0,
  'ALTER TABLE proposal_requests ADD COLUMN grading_supplement_version INT UNSIGNED NOT NULL DEFAULT 0',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
