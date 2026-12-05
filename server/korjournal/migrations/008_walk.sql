-- Promenad som klipptes bort i slutet av resan (meter): föraren gick från bilen med telefonen,
-- och resan avslutades där bilen parkerades. Visas i resans detaljer. Låst som resten av resan.
ALTER TABLE trips ADD COLUMN walk_m REAL;

DROP TRIGGER trips_locked_update;
CREATE TRIGGER trips_locked_update BEFORE UPDATE ON trips
WHEN OLD.status = 'closed' AND (
    NEW.id IS NOT OLD.id OR NEW.status IS NOT OLD.status OR NEW.start_ts IS NOT OLD.start_ts
    OR NEW.end_ts IS NOT OLD.end_ts OR NEW.start_lat IS NOT OLD.start_lat OR NEW.start_lon IS NOT OLD.start_lon
    OR NEW.end_lat IS NOT OLD.end_lat OR NEW.end_lon IS NOT OLD.end_lon OR NEW.last_ts IS NOT OLD.last_ts
    OR NEW.last_lat IS NOT OLD.last_lat OR NEW.last_lon IS NOT OLD.last_lon OR NEW.distance_m IS NOT OLD.distance_m
    OR NEW.gap_distance_m IS NOT OLD.gap_distance_m OR NEW.duration_s IS NOT OLD.duration_s
    OR NEW.moving_s IS NOT OLD.moving_s OR NEW.max_speed IS NOT OLD.max_speed
    OR NEW.start_place_id IS NOT OLD.start_place_id OR NEW.end_place_id IS NOT OLD.end_place_id
    OR NEW.created_at IS NOT OLD.created_at OR NEW.closed_at IS NOT OLD.closed_at
    OR NEW.walk_m IS NOT OLD.walk_m)
BEGIN SELECT RAISE(ABORT, 'avslutad resa är skrivskyddad'); END;
