SET @has_map_onboarding_started_at := (
  SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = DATABASE() AND table_name = 'charging_stations'
     AND column_name = 'map_onboarding_started_at'
);
SET @map_onboarding_started_at_sql := IF(@has_map_onboarding_started_at = 0,
  'ALTER TABLE charging_stations ADD COLUMN map_onboarding_started_at DATETIME NULL',
  'SELECT 1');
PREPARE map_onboarding_started_at_stmt FROM @map_onboarding_started_at_sql;
EXECUTE map_onboarding_started_at_stmt;
DEALLOCATE PREPARE map_onboarding_started_at_stmt;

DROP TRIGGER IF EXISTS trg_charging_station_map_phase_insert;
DELIMITER $$
CREATE TRIGGER trg_charging_station_map_phase_insert
BEFORE INSERT ON charging_stations
FOR EACH ROW
BEGIN
  IF NEW.status = 'ONBOARDING' AND NEW.map_onboarding_started_at IS NULL THEN
    SET NEW.map_onboarding_started_at = NOW();
  END IF;
END$$
DELIMITER ;

DROP TRIGGER IF EXISTS trg_charging_station_map_phase_update;
DELIMITER $$
CREATE TRIGGER trg_charging_station_map_phase_update
BEFORE UPDATE ON charging_stations
FOR EACH ROW
BEGIN
  IF NEW.status = 'ONBOARDING' AND (
    NOT (OLD.status <=> NEW.status)
    OR NOT ((OLD.contract_status <=> 'DONE') <=> (NEW.contract_status <=> 'DONE'))
  ) THEN
    SET NEW.map_onboarding_started_at = NOW();
  END IF;
END$$
DELIMITER ;
