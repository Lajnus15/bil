-- Server som huvudlager (Proxmox): bilenheten laddar upp rådata och hämtar manuella uppgifter.

-- På servern: nycklar för parkopplade bilenheter (bara hash sparas).
CREATE TABLE device_keys (
    key_hash     TEXT PRIMARY KEY,
    label        TEXT,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_seen_at TEXT
);

-- På bilenheten: markörer för uppladdning/nedladdning (nyckel → värde).
CREATE TABLE uplink_state (
    k TEXT PRIMARY KEY,
    v TEXT
);

-- På bilenheten: ändringar som appen gjort direkt mot bilenheten (utan kontakt med servern).
-- Skickas vidare till servern med samma op_id, som gör dem idempotenta där.
CREATE TABLE forward_queue (
    id           INTEGER PRIMARY KEY,
    op_id        TEXT,
    method       TEXT NOT NULL,
    path         TEXT NOT NULL,
    body         TEXT,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    forwarded_at TEXT,
    result       TEXT
);
CREATE INDEX forward_queue_pending ON forward_queue(forwarded_at);

-- Inloggningsförsök (spärr mot gissning när servern nås från internet).
CREATE TABLE login_attempts (
    ip     TEXT NOT NULL,
    ts     REAL NOT NULL
);
CREATE INDEX login_attempts_ip ON login_attempts(ip, ts);
