-- Bluetooth-klienter: nyckel per parkopplad app för krypterad trafik via BLE.
CREATE TABLE ble_clients (
    client_id   TEXT PRIMARY KEY,
    key_b64     TEXT NOT NULL,
    label       TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_seen_at TEXT
);
