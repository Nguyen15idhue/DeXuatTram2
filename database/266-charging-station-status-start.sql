SET @has_status_started_at := (
  SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = DATABASE() AND table_name = 'charging_stations'
     AND column_name = 'status_started_at'
);
SET @status_started_at_sql := IF(@has_status_started_at = 0,
  'ALTER TABLE charging_stations ADD COLUMN status_started_at DATETIME NULL',
  'SELECT 1');
PREPARE status_started_at_stmt FROM @status_started_at_sql;
EXECUTE status_started_at_stmt;
DEALLOCATE PREPARE status_started_at_stmt;

DROP TRIGGER IF EXISTS trg_charging_station_status_start_insert;
DELIMITER $$
CREATE TRIGGER trg_charging_station_status_start_insert
BEFORE INSERT ON charging_stations
FOR EACH ROW
BEGIN
  IF NEW.status_started_at IS NULL THEN
    SET NEW.status_started_at = NOW();
  END IF;
END$$
DELIMITER ;

DROP TRIGGER IF EXISTS trg_charging_station_status_start_update;
DELIMITER $$
CREATE TRIGGER trg_charging_station_status_start_update
BEFORE UPDATE ON charging_stations
FOR EACH ROW
BEGIN
  IF NOT (OLD.status <=> NEW.status) THEN
    SET NEW.status_started_at = NOW();
  END IF;
END$$
DELIMITER ;
