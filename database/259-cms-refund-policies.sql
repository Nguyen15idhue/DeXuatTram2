CREATE TABLE IF NOT EXISTS refund_vehicle_models (
  model_id BIGINT UNSIGNED PRIMARY KEY,
  brand_id BIGINT UNSIGNED NOT NULL,
  brand_name VARCHAR(255) NOT NULL,
  model_name VARCHAR(255) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS refund_policies (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  starts_at DATETIME(3) NOT NULL,
  ends_at DATETIME(3) NOT NULL,
  rate DECIMAL(7,4) NOT NULL,
  max_amount DECIMAL(18,0) NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  previous_id BIGINT UNSIGNED NULL,
  created_by INT NOT NULL,
  updated_by INT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX idx_refund_policy_dates (starts_at, ends_at),
  CONSTRAINT fk_refund_policy_previous FOREIGN KEY (previous_id) REFERENCES refund_policies(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS refund_policy_models (
  policy_id BIGINT UNSIGNED NOT NULL,
  model_id BIGINT UNSIGNED NOT NULL,
  brand_name VARCHAR(255) NOT NULL,
  model_name VARCHAR(255) NOT NULL,
  PRIMARY KEY (policy_id, model_id),
  INDEX idx_refund_model_policy (model_id, policy_id),
  CONSTRAINT fk_refund_policy_model_policy FOREIGN KEY (policy_id) REFERENCES refund_policies(id),
  CONSTRAINT fk_refund_policy_model_model FOREIGN KEY (model_id) REFERENCES refund_vehicle_models(model_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS refund_policy_audit (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  policy_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(30) NOT NULL,
  actor_id INT NOT NULL,
  snapshot JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_refund_policy_audit (policy_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS refund_sessions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  cms_transaction_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  cms_user_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  model_id BIGINT UNSIGNED NOT NULL,
  ended_at DATETIME(3) NOT NULL,
  total_cost DECIMAL(18,4) NOT NULL,
  status ENUM('PROCESSING','ELIGIBLE','NOT_ELIGIBLE') NOT NULL,
  policy_id BIGINT UNSIGNED NULL,
  policy_snapshot JSON NULL,
  refund_amount DECIMAL(18,0) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_refund_session_cms_transaction (cms_transaction_id),
  CONSTRAINT fk_refund_session_policy FOREIGN KEY (policy_id) REFERENCES refund_policies(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS refund_outbox (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  session_id BIGINT UNSIGNED NOT NULL,
  idempotency_key CHAR(64) NOT NULL,
  status ENUM('BLOCKED') NOT NULL DEFAULT 'BLOCKED',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_refund_outbox_session (session_id),
  UNIQUE KEY uq_refund_outbox_key (idempotency_key),
  CONSTRAINT fk_refund_outbox_session FOREIGN KEY (session_id) REFERENCES refund_sessions(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
