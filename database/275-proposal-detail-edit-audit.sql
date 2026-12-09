CREATE TABLE IF NOT EXISTS proposal_detail_edit_audits (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  proposal_id INT NOT NULL,
  actor_id INT NOT NULL,
  actor_role VARCHAR(30) NOT NULL,
  reason TEXT NULL,
  changes JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_detail_edit_proposal (proposal_id, id),
  KEY idx_detail_edit_actor (actor_id, created_at),
  CONSTRAINT fk_detail_edit_proposal FOREIGN KEY (proposal_id)
    REFERENCES station_proposals(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
