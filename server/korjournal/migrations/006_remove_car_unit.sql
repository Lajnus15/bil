-- Bilenheten (Raspberry Pi) finns inte längre: telefonen loggar och servern är det enda lagret.
-- Tabeller för Bluetooth, parkoppling av bilenheter och uppladdning tas bort; rådata och resor finns kvar.

CREATE TABLE settings (
    k TEXT PRIMARY KEY,
    v TEXT
);
INSERT OR IGNORE INTO settings (k, v) SELECT k, v FROM uplink_state WHERE k = 'route_simplify_m';

DROP TABLE IF EXISTS uplink_state;
DROP TABLE IF EXISTS forward_queue;
DROP TABLE IF EXISTS device_keys;
DROP TABLE IF EXISTS ble_clients;
