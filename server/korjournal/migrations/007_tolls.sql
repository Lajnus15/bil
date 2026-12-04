-- Trängselskatt: passager av betalstationer i Stockholm och Göteborg, framräknade ur resornas GPS-punkter.
-- amount = taxan vid passagetiden, charged = det som faktiskt tas ut efter flerpassageregeln och dagsmax.

CREATE TABLE toll_passages (
    id          INTEGER PRIMARY KEY,
    trip_id     INTEGER NOT NULL REFERENCES trips(id),
    city        TEXT NOT NULL,           -- 'stockholm' | 'goteborg'
    station     TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'inner',  -- inner | essinge | backa | control
    ts          TEXT NOT NULL,           -- UTC
    day         TEXT NOT NULL,           -- lokalt datum (YYYY-MM-DD)
    lat         REAL NOT NULL,
    lon         REAL NOT NULL,
    amount      REAL NOT NULL DEFAULT 0,
    charged     REAL NOT NULL DEFAULT 0,
    note        TEXT,
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX toll_passages_trip ON toll_passages(trip_id);
CREATE INDEX toll_passages_day ON toll_passages(city, day);

-- Resor som har sökts igenom (version = stationsdatans/reglernas version, ny version → sök om).
CREATE TABLE toll_trips (
    trip_id     INTEGER PRIMARY KEY REFERENCES trips(id),
    version     INTEGER NOT NULL,
    checked_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
