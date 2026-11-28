-- Körjournal – initialt schema.
--
-- Princip: registrerad GPS-data (boot_sessions, gps_points, trips) är systemets
-- data och skyddas mot ändring. Användarens kompletteringar ligger i separata
-- tabeller (trip_details, trip_geocode, odometer_readings, ...) och alla manuella
-- ändringar loggas i audit_log.

CREATE TABLE boot_sessions (
    id              INTEGER PRIMARY KEY,
    boot_ts         TEXT,            -- UTC ISO-8601 (från GPS-tid när den finns)
    first_fix_ts    TEXT,
    last_heartbeat_ts TEXT,
    last_lat        REAL,
    last_lon        REAL,
    last_status     TEXT,            -- t.ex. 'idle', 'moving', 'stopped', 'no_fix'
    shutdown_kind   TEXT             -- 'clean', 'power_loss' (sätts vid nästa start), NULL = pågår
);

CREATE TABLE gps_points (
    id          INTEGER PRIMARY KEY,
    session_id  INTEGER NOT NULL REFERENCES boot_sessions(id),
    ts          TEXT NOT NULL,       -- UTC ISO-8601 med millisekunder
    lat         REAL NOT NULL,
    lon         REAL NOT NULL,
    speed       REAL,                -- m/s
    heading     REAL,
    alt         REAL,
    hdop        REAL,
    fix_mode    INTEGER,             -- 2 = 2D, 3 = 3D
    after_gap   INTEGER NOT NULL DEFAULT 0,  -- 1 = föregås av GPS-bortfall
    synthetic   INTEGER NOT NULL DEFAULT 0   -- 1 = ankarpunkt (sista kända position före start)
);
CREATE INDEX gps_points_ts ON gps_points(ts);

-- Rådata får aldrig ändras eller tas bort.
CREATE TRIGGER gps_points_no_update BEFORE UPDATE ON gps_points
BEGIN SELECT RAISE(ABORT, 'gps_points är skrivskyddad'); END;
CREATE TRIGGER gps_points_no_delete BEFORE DELETE ON gps_points
BEGIN SELECT RAISE(ABORT, 'gps_points är skrivskyddad'); END;

CREATE TABLE trips (
    id              INTEGER PRIMARY KEY,
    status          TEXT NOT NULL CHECK (status IN ('open', 'closed')),
    start_ts        TEXT NOT NULL,
    end_ts          TEXT,
    start_lat       REAL NOT NULL,
    start_lon       REAL NOT NULL,
    end_lat         REAL,
    end_lon         REAL,
    last_ts         TEXT,            -- senaste punkt (för öppna resor)
    last_lat        REAL,
    last_lon        REAL,
    distance_m      REAL NOT NULL DEFAULT 0,
    gap_distance_m  REAL NOT NULL DEFAULT 0,  -- del av sträckan som interpolerats över GPS-bortfall
    duration_s      REAL NOT NULL DEFAULT 0,
    moving_s        REAL NOT NULL DEFAULT 0,
    max_speed       REAL NOT NULL DEFAULT 0,  -- m/s
    start_place_id  INTEGER,
    end_place_id    INTEGER,
    route_polyline  TEXT,            -- förenklad rutt som JSON [[lat,lon],...]
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    closed_at       TEXT
);
CREATE INDEX trips_start_ts ON trips(start_ts);

-- En avslutad resa är låst.
CREATE TRIGGER trips_locked_update BEFORE UPDATE ON trips
WHEN OLD.status = 'closed'
BEGIN SELECT RAISE(ABORT, 'avslutad resa är skrivskyddad'); END;
CREATE TRIGGER trips_no_delete BEFORE DELETE ON trips
BEGIN SELECT RAISE(ABORT, 'resor får inte tas bort'); END;

CREATE TABLE places (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'other',  -- home, office, customer, other
    address     TEXT,
    lat         REAL NOT NULL,
    lon         REAL NOT NULL,
    radius_m    REAL NOT NULL DEFAULT 150,
    default_customer TEXT,
    default_purpose  TEXT,
    default_contact  TEXT,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Användarens kompletteringar per resa.
CREATE TABLE trip_details (
    trip_id         INTEGER PRIMARY KEY REFERENCES trips(id),
    classification  TEXT NOT NULL DEFAULT 'unclassified'
                    CHECK (classification IN ('unclassified', 'business', 'private')),
    purpose         TEXT,
    customer        TEXT,
    visit_address   TEXT,
    contact         TEXT,
    notes           TEXT,
    driver          TEXT,
    start_address   TEXT,            -- manuellt angiven/korrigerad
    end_address     TEXT,
    odometer_start  REAL,            -- km
    odometer_end    REAL,
    distance_km_override REAL,       -- korrigerad körsträcka (GPS-värdet finns kvar i trips)
    revision        INTEGER NOT NULL DEFAULT 0,
    updated_at      TEXT
);

-- Automatiskt framtagna adresser (offline platsmatchning eller uppslag via telefonen).
CREATE TABLE trip_geocode (
    trip_id     INTEGER NOT NULL REFERENCES trips(id),
    which       TEXT NOT NULL CHECK (which IN ('start', 'end')),
    address     TEXT NOT NULL,
    source      TEXT NOT NULL,       -- 'place', 'nominatim'
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (trip_id, which)
);

CREATE TABLE odometer_readings (
    id          INTEGER PRIMARY KEY,
    year        INTEGER NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('year_start', 'year_end', 'other')),
    value_km    REAL NOT NULL,
    reading_date TEXT,
    note        TEXT,
    revision    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX odometer_year_kind ON odometer_readings(year, kind) WHERE kind <> 'other';

CREATE TABLE vehicle (
    id              INTEGER PRIMARY KEY CHECK (id = 1),
    registration    TEXT,
    description     TEXT,
    default_driver  TEXT,
    company         TEXT,
    revision        INTEGER NOT NULL DEFAULT 0
);
INSERT INTO vehicle (id) VALUES (1);

-- Ändringslogg för alla manuella ändringar. Får aldrig ändras.
CREATE TABLE audit_log (
    id          INTEGER PRIMARY KEY,
    ts          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    entity      TEXT NOT NULL,       -- 'trip', 'odometer', 'vehicle', 'place'
    entity_id   INTEGER NOT NULL,
    field       TEXT NOT NULL,
    old_value   TEXT,
    new_value   TEXT,
    revision    INTEGER,             -- entitetens revision efter ändringen
    reason      TEXT,
    client_id   TEXT,
    op_id       TEXT
);
CREATE INDEX audit_entity ON audit_log(entity, entity_id);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log är skrivskyddad'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log är skrivskyddad'); END;

-- Idempotens för synk från appen.
CREATE TABLE client_ops (
    op_id       TEXT PRIMARY KEY,
    ts          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    response    TEXT NOT NULL
);

CREATE TABLE api_tokens (
    token_hash  TEXT PRIMARY KEY,
    label       TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_used_at TEXT
);

CREATE TABLE system_events (
    id      INTEGER PRIMARY KEY,
    ts      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    kind    TEXT NOT NULL,
    message TEXT
);
