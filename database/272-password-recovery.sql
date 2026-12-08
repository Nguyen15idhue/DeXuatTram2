CREATE TABLE IF NOT EXISTS auth_password_recoveries (
  id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  user_id INT NULL,
  identifier_hash BINARY(32) NOT NULL,
  token_version INT NULL,
  email_version INT NULL,
  secret_hash BINARY(32) NOT NULL,
  otp_hash BINARY(32) NULL,
  generation INT NOT NULL DEFAULT 1,
  attempts INT NOT NULL DEFAULT 0,
  state VARCHAR(20) NOT NULL,
  mail_state VARCHAR(20) NOT NULL,
  claim_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
  lease_until DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  requested_at DATETIME(3) NOT NULL,
  code_expires_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  verified_at DATETIME(3) NULL,
  proof_expires_at DATETIME(3) NULL,
  completed_at DATETIME(3) NULL,
  KEY idx_recovery_user(user_id),
  KEY idx_recovery_queue(mail_state, requested_at),
  KEY idx_recovery_lease(mail_state, lease_until),
  KEY idx_recovery_expiry(expires_at),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS auth_recovery_buckets (
  scope VARCHAR(16) CHARACTER SET ascii NOT NULL,
  subject_hash BINARY(32) NOT NULL,
  kind VARCHAR(16) CHARACTER SET ascii NOT NULL,
  bucket_start DATETIME NOT NULL,
  attempts INT NOT NULL,
  PRIMARY KEY(scope, subject_hash, kind, bucket_start),
  KEY idx_recovery_bucket_expiry(bucket_start)
) ENGINE=InnoDB;
