CREATE TABLE IF NOT EXISTS auth_abuse_control (
  id TINYINT PRIMARY KEY,
  key_tag BINARY(32) NULL,
  detail_rows BIGINT UNSIGNED NOT NULL DEFAULT 0,
  hour_ms BIGINT UNSIGNED NOT NULL DEFAULT 0,
  new_subjects INT UNSIGNED NOT NULL DEFAULT 0
) ENGINE=InnoDB;
INSERT IGNORE INTO auth_abuse_control(id) VALUES(1);

CREATE TABLE IF NOT EXISTS auth_abuse_subjects (
  subject_key BINARY(32) PRIMARY KEY,
  kind VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  cycle_ms BIGINT UNSIGNED NOT NULL,
  version BIGINT UNSIGNED NOT NULL DEFAULT 1,
  failures INT UNSIGNED NOT NULL DEFAULT 0,
  pending INT UNSIGNED NOT NULL DEFAULT 0,
  blocked_until_ms BIGINT UNSIGNED NOT NULL DEFAULT 0,
  touched_ms BIGINT UNSIGNED NOT NULL,
  KEY idx_abuse_subject_cleanup(touched_ms)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_abuse_buckets (
  subject_key BINARY(32) NOT NULL,
  minute_ms BIGINT UNSIGNED NOT NULL,
  attempts INT UNSIGNED NOT NULL,
  PRIMARY KEY(subject_key, minute_ms),
  KEY idx_abuse_bucket_cleanup(minute_ms),
  FOREIGN KEY(subject_key) REFERENCES auth_abuse_subjects(subject_key)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_abuse_reservations (
  id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  subjects JSON NOT NULL,
  state VARCHAR(12) CHARACTER SET ascii NOT NULL,
  expires_ms BIGINT UNSIGNED NOT NULL,
  created_ms BIGINT UNSIGNED NOT NULL,
  KEY idx_abuse_reservation_cleanup(state, expires_ms),
  KEY idx_abuse_reservation_age(created_ms)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_abuse_mail (
  operation_key BINARY(32) PRIMARY KEY,
  created_ms BIGINT UNSIGNED NOT NULL,
  KEY idx_abuse_mail_cleanup(created_ms)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_abuse_spray (
  ip_key BINARY(32) NOT NULL,
  identity_key BINARY(32) NOT NULL,
  failed_ms BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY(ip_key, identity_key),
  KEY idx_abuse_spray_cleanup(failed_ms)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_abuse_metrics (
  hour_ms BIGINT UNSIGNED NOT NULL,
  action VARCHAR(32) CHARACTER SET ascii NOT NULL,
  outcome VARCHAR(16) CHARACTER SET ascii NOT NULL,
  attempts BIGINT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY(hour_ms, action, outcome)
) ENGINE=InnoDB;
