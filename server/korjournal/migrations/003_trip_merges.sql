-- Manuellt sammanslagna resor (t.ex. ett snabbt stopp mellan två resor).
-- Resorna och rådata ändras inte: en rad här säger att resa `trip_id` visas som en del av
-- huvudresan `merged_into`. Att ångra sätter `removed_at`; rader tas aldrig bort (spårbarhet).
CREATE TABLE trip_merges (
    id          INTEGER PRIMARY KEY,
    trip_id     INTEGER NOT NULL REFERENCES trips(id),
    merged_into INTEGER NOT NULL REFERENCES trips(id),
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    removed_at  TEXT,
    op_id       TEXT,
    client_id   TEXT
);
CREATE UNIQUE INDEX trip_merges_active ON trip_merges(trip_id) WHERE removed_at IS NULL;
CREATE INDEX trip_merges_into ON trip_merges(merged_into);
CREATE TRIGGER trip_merges_no_delete BEFORE DELETE ON trip_merges
BEGIN SELECT RAISE(ABORT, 'sammanslagningar tas inte bort – ångra med removed_at'); END;
CREATE TRIGGER trip_merges_only_remove BEFORE UPDATE ON trip_merges
WHEN OLD.removed_at IS NOT NULL OR NEW.trip_id <> OLD.trip_id OR NEW.merged_into <> OLD.merged_into
BEGIN SELECT RAISE(ABORT, 'en sammanslagning kan bara ångras'); END;
