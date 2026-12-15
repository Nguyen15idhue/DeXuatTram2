CREATE TABLE IF NOT EXISTS auth_devices (
  id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id INT NOT NULL,
  device_key_hash BINARY(32) NULL,
  device_type ENUM('DESKTOP', 'MOBILE', 'TABLET', 'UNKNOWN') NOT NULL DEFAULT 'UNKNOWN',
  created_at DATETIME(3) NOT NULL,
  last_seen_at DATETIME(3) NOT NULL,
  revoked_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY idx_auth_devices_user_active (user_id, revoked_at, created_at),
  KEY idx_auth_devices_key (user_id, device_key_hash),
  CONSTRAINT fk_auth_devices_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS auth_device_presence (
  user_id INT NOT NULL,
  device_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  last_interaction_at DATETIME(3) NOT NULL,
  lease_until DATETIME(3) NOT NULL,
  PRIMARY KEY (user_id),
  KEY idx_auth_device_presence_lease (lease_until),
  CONSTRAINT fk_auth_device_presence_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_auth_device_presence_device FOREIGN KEY (device_id) REFERENCES auth_devices(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS auth_device_login_challenges (
  id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  challenge_hash BINARY(32) NOT NULL,
  user_id INT NOT NULL,
  token_version INT UNSIGNED NOT NULL,
  remember TINYINT(1) NOT NULL DEFAULT 0,
  device_key_hash BINARY(32) NOT NULL,
  device_type ENUM('DESKTOP', 'MOBILE', 'TABLET', 'UNKNOWN') NOT NULL DEFAULT 'UNKNOWN',
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  consumed_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY idx_auth_device_login_challenges_expiry (expires_at),
  KEY idx_auth_device_login_challenges_user (user_id, consumed_at),
  CONSTRAINT fk_auth_device_login_challenges_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_device_id := (
  SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = DATABASE() AND table_name = 'auth_sessions'
     AND column_name = 'device_id'
);
SET @device_id_sql := IF(@has_device_id = 0,
  'ALTER TABLE auth_sessions ADD COLUMN device_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER user_id',
  'SELECT 1');
PREPARE device_id_stmt FROM @device_id_sql;
EXECUTE device_id_stmt;
DEALLOCATE PREPARE device_id_stmt;

SET @has_device_id_index := (
  SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema = DATABASE() AND table_name = 'auth_sessions'
     AND index_name = 'idx_auth_sessions_device'
);
SET @device_id_index_sql := IF(@has_device_id_index = 0,
  'ALTER TABLE auth_sessions ADD KEY idx_auth_sessions_device (device_id)',
  'SELECT 1');
PREPARE device_id_index_stmt FROM @device_id_index_sql;
EXECUTE device_id_index_stmt;
DEALLOCATE PREPARE device_id_index_stmt;

SET @has_device_id_fk := (
  SELECT COUNT(*) FROM information_schema.table_constraints
   WHERE constraint_schema = DATABASE() AND table_name = 'auth_sessions'
     AND constraint_name = 'fk_auth_sessions_device'
);
SET @device_id_fk_sql := IF(@has_device_id_fk = 0,
  'ALTER TABLE auth_sessions ADD CONSTRAINT fk_auth_sessions_device FOREIGN KEY (device_id) REFERENCES auth_devices(id) ON DELETE SET NULL',
  'SELECT 1');
PREPARE device_id_fk_stmt FROM @device_id_fk_sql;
EXECUTE device_id_fk_stmt;
DEALLOCATE PREPARE device_id_fk_stmt;

CREATE TEMPORARY TABLE auth_legacy_device_map (
  user_id INT NOT NULL PRIMARY KEY,
  device_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
) ENGINE=InnoDB;

INSERT INTO auth_legacy_device_map (user_id, device_id)
SELECT user_id, LOWER(REPLACE(UUID(), '-', ''))
  FROM auth_sessions
 WHERE device_id IS NULL AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3)
 GROUP BY user_id;

INSERT INTO auth_devices (id, user_id, device_key_hash, device_type, created_at, last_seen_at)
SELECT m.device_id, m.user_id, NULL, 'UNKNOWN', UTC_TIMESTAMP(3), MAX(s.last_activity_at)
  FROM auth_legacy_device_map m
  JOIN auth_sessions s ON s.user_id = m.user_id
 WHERE s.device_id IS NULL AND s.revoked_at IS NULL AND s.expires_at > UTC_TIMESTAMP(3)
 GROUP BY m.device_id, m.user_id;

UPDATE auth_sessions s
JOIN auth_legacy_device_map m ON m.user_id = s.user_id
   SET s.device_id = m.device_id
 WHERE s.device_id IS NULL AND s.revoked_at IS NULL AND s.expires_at > UTC_TIMESTAMP(3);

INSERT INTO auth_device_presence (user_id, device_id, last_interaction_at, lease_until)
SELECT s.user_id, s.device_id, MAX(s.last_activity_at),
       DATE_ADD(MAX(s.last_activity_at), INTERVAL 10 MINUTE)
  FROM auth_sessions s
 WHERE s.device_id IS NOT NULL AND s.revoked_at IS NULL AND s.expires_at > UTC_TIMESTAMP(3)
 GROUP BY s.user_id, s.device_id
HAVING MAX(s.last_activity_at) > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 10 MINUTE)
ON DUPLICATE KEY UPDATE
  device_id = VALUES(device_id),
  last_interaction_at = VALUES(last_interaction_at),
  lease_until = VALUES(lease_until);

DROP TEMPORARY TABLE auth_legacy_device_map;
