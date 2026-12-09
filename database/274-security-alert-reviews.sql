CREATE TABLE IF NOT EXISTS security_alert_reviews (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_id BIGINT NOT NULL,
  version INT UNSIGNED NOT NULL,
  state VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  actor_id INT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  UNIQUE KEY uq_security_alert_version (event_id, version),
  CONSTRAINT fk_security_alert_event FOREIGN KEY (event_id)
    REFERENCES auth_security_events(id) ON DELETE CASCADE
) ENGINE=InnoDB;
