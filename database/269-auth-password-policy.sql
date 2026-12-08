SET @has_password_changed_at := (
  SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = DATABASE() AND table_name = 'users'
     AND column_name = 'password_changed_at'
);
SET @password_changed_at_sql := IF(@has_password_changed_at = 0,
  'ALTER TABLE users ADD COLUMN password_changed_at DATETIME(3) NULL',
  'SELECT 1');
PREPARE password_changed_at_stmt FROM @password_changed_at_sql;
EXECUTE password_changed_at_stmt;
DEALLOCATE PREPARE password_changed_at_stmt;

CREATE TABLE IF NOT EXISTS auth_security_policy (
  id TINYINT NOT NULL PRIMARY KEY,
  password_policy_enabled_at DATETIME(3) NULL,
  legacy_token_cutoff_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO auth_security_policy (id, created_at) VALUES (1, UTC_TIMESTAMP(3));

DROP TRIGGER IF EXISTS trg_auth_user_password_insert;
DELIMITER $$
CREATE TRIGGER trg_auth_user_password_insert
BEFORE INSERT ON users
FOR EACH ROW
BEGIN
  SET NEW.password_changed_at = UTC_TIMESTAMP(3);
END$$
DELIMITER ;

DROP TRIGGER IF EXISTS trg_auth_user_password_update;
DELIMITER $$
CREATE TRIGGER trg_auth_user_password_update
BEFORE UPDATE ON users
FOR EACH ROW
BEGIN
  IF NOT (BINARY OLD.password <=> BINARY NEW.password) THEN
    SET NEW.password_changed_at = UTC_TIMESTAMP(3);
  END IF;
  IF (NOT (BINARY OLD.password <=> BINARY NEW.password) OR
      NOT (OLD.status <=> NEW.status)) AND
     NEW.token_version <= OLD.token_version THEN
    SET NEW.token_version = OLD.token_version + 1;
  END IF;
END$$
DELIMITER ;
