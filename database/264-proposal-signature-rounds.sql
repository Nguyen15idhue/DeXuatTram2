CREATE TABLE IF NOT EXISTS proposal_signature_rounds (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  proposal_id INT NOT NULL,
  back_office_note TEXT NULL,
  created_by INT NULL,
  chairman_printed TINYINT(1) NULL DEFAULT NULL,
  printed_by INT NULL,
  printed_at DATETIME NULL,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_signature_rounds_proposal (proposal_id, id),
  CONSTRAINT fk_signature_round_proposal FOREIGN KEY (proposal_id) REFERENCES station_proposals(id) ON DELETE CASCADE,
  CONSTRAINT fk_signature_round_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_signature_round_printer FOREIGN KEY (printed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
