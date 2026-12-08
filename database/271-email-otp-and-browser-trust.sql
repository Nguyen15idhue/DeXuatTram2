DROP PROCEDURE IF EXISTS auth_otp_add_column;
DELIMITER $$
CREATE PROCEDURE auth_otp_add_column(IN table_name_arg VARCHAR(64), IN column_name_arg VARCHAR(64), IN definition_arg VARCHAR(255))
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema=DATABASE() AND table_name=table_name_arg AND column_name=column_name_arg) THEN
    SET @otp_ddl=CONCAT('ALTER TABLE `',table_name_arg,'` ADD COLUMN `',column_name_arg,'` ',definition_arg);
    PREPARE otp_stmt FROM @otp_ddl;
    EXECUTE otp_stmt;
    DEALLOCATE PREPARE otp_stmt;
  END IF;
END$$
DELIMITER ;
CALL auth_otp_add_column('users','email_version','INT NOT NULL DEFAULT 0');
CALL auth_otp_add_column('users','email_verified_at','DATETIME(3) NULL');
CALL auth_otp_add_column('auth_sessions','browser_key_id','CHAR(32) NULL');
CALL auth_otp_add_column('auth_sessions','otp_verified_at','DATETIME(3) NULL');
CALL auth_otp_add_column('auth_sessions','auth_method','VARCHAR(32) NOT NULL DEFAULT ''PASSWORD''');
CALL auth_otp_add_column('auth_password_change_challenges','otp_verified_at','DATETIME(3) NULL');

CREATE TABLE IF NOT EXISTS auth_email_otp_policy (
  id TINYINT PRIMARY KEY,
  enabled_at DATETIME(3) NULL,
  legacy_revoked_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL
) ENGINE=InnoDB;
CALL auth_otp_add_column('auth_email_otp_policy','legacy_revoked_at','DATETIME(3) NULL');
DROP PROCEDURE auth_otp_add_column;
INSERT IGNORE INTO auth_email_otp_policy(id,created_at) VALUES(1,UTC_TIMESTAMP(3));

CREATE TABLE IF NOT EXISTS auth_login_challenges (
  id CHAR(32) PRIMARY KEY,
  user_id INT NOT NULL,
  token_version INT NOT NULL,
  email_version INT NOT NULL,
  secret_hash BINARY(32) NOT NULL,
  otp_hash BINARY(32) NOT NULL,
  generation INT NOT NULL DEFAULT 1,
  attempts INT NOT NULL DEFAULT 0,
  remember TINYINT NOT NULL DEFAULT 0,
  state VARCHAR(20) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  last_sent_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  consumed_at DATETIME(3) NULL,
  KEY idx_otp_expiry(expires_at),
  KEY idx_otp_user(user_id),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_otp_buckets (
  user_id INT NOT NULL,
  kind VARCHAR(16) NOT NULL,
  bucket_start DATETIME NOT NULL,
  attempts INT NOT NULL,
  PRIMARY KEY(user_id,kind,bucket_start),
  KEY idx_otp_bucket_expiry(bucket_start),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_browser_keys (
  id CHAR(32) PRIMARY KEY,
  secret_hash BINARY(32) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  revoked_at DATETIME(3) NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_browser_trust (
  id CHAR(32) PRIMARY KEY,
  user_id INT NOT NULL,
  browser_key_id CHAR(32) NOT NULL,
  token_version INT NOT NULL,
  email_version INT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  verified_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  revoked_at DATETIME(3) NULL,
  version INT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_browser_user(user_id,browser_key_id),
  KEY idx_trust_expiry(expires_at),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY(browser_key_id) REFERENCES auth_browser_keys(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_security_events (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  actor_id INT NULL,
  user_id INT NOT NULL,
  action VARCHAR(40) NOT NULL,
  outcome VARCHAR(32) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  KEY idx_security_event_time(created_at)
) ENGINE=InnoDB;

DROP TRIGGER IF EXISTS trg_auth_user_email_update;
DELIMITER $$
CREATE TRIGGER trg_auth_user_email_update BEFORE UPDATE ON users FOR EACH ROW
BEGIN
  IF NOT (BINARY OLD.email <=> BINARY NEW.email) THEN
    SET NEW.email_version=OLD.email_version+1;
    SET NEW.email_verified_at=NULL;
    IF NEW.token_version<=OLD.token_version THEN
      SET NEW.token_version=OLD.token_version+1;
    END IF;
  END IF;
END$$
DELIMITER ;
