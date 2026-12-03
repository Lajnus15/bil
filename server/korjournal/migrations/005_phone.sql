-- Telefonen som loggare (beacon i bilen): telefonen laddar upp GPS-punkter till servern, som
-- detekterar resor med samma logik som bilenheten. Varje period då beaconen syns blir en session.

CREATE TABLE phone_devices (
    device_id     TEXT PRIMARY KEY,
    label         TEXT,
    open_trip_id  INTEGER,            -- pågående resa från den här telefonen
    state         TEXT,               -- detektorns tillstånd: idle/moving/stopped
    last_point_ts TEXT,
    last_lat      REAL,
    last_lon      REAL,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_seen_at  TEXT
);

CREATE TABLE phone_sessions (
    device_id       TEXT NOT NULL,
    session_key     TEXT NOT NULL,
    boot_session_id INTEGER NOT NULL REFERENCES boot_sessions(id),
    last_seq        INTEGER NOT NULL DEFAULT -1,   -- högsta mottagna löpnummer (omsändning dubblerar inget)
    ended           INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (device_id, session_key)
);
CREATE INDEX phone_sessions_boot ON phone_sessions(boot_session_id);

-- En avslutad resa är fortfarande låst, men den förenklade rutten (härledd ur rådata-punkterna, som
-- aldrig ändras) får räknas om, t.ex. med lägre tolerans för mjukare kurvor på kartan.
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
    OR NEW.created_at IS NOT OLD.created_at OR NEW.closed_at IS NOT OLD.closed_at)
BEGIN SELECT RAISE(ABORT, 'avslutad resa är skrivskyddad'); END;
