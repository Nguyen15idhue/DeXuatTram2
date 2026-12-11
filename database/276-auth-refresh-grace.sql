SET @has_previous_refresh_hash := (
  SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = DATABASE() AND table_name = 'auth_sessions'
     AND column_name = 'previous_refresh_hash'
);
SET @previous_refresh_hash_sql := IF(@has_previous_refresh_hash = 0,
  'ALTER TABLE auth_sessions ADD COLUMN previous_refresh_hash BINARY(32) NULL AFTER refresh_hash',
  'SELECT 1');
PREPARE previous_refresh_hash_stmt FROM @previous_refresh_hash_sql;
EXECUTE previous_refresh_hash_stmt;
DEALLOCATE PREPARE previous_refresh_hash_stmt;

SET @has_previous_used_at := (
  SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = DATABASE() AND table_name = 'auth_sessions'
     AND column_name = 'previous_used_at'
);
SET @previous_used_at_sql := IF(@has_previous_used_at = 0,
  'ALTER TABLE auth_sessions ADD COLUMN previous_used_at DATETIME(3) NULL AFTER previous_refresh_hash',
  'SELECT 1');
PREPARE previous_used_at_stmt FROM @previous_used_at_sql;
EXECUTE previous_used_at_stmt;
DEALLOCATE PREPARE previous_used_at_stmt;
