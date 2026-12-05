package se.korjournal.app;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Telefonens buffert med GPS-punkter som ännu inte nått servern. Inget försvinner utan nät:
 * punkterna ligger kvar tills servern har bekräftat dem (per session och löpnummer).
 */
public final class DriveDb extends SQLiteOpenHelper {
    private static DriveDb instance;

    public static synchronized DriveDb get(Context c) {
        if (instance == null) instance = new DriveDb(c.getApplicationContext());
        return instance;
    }

    private DriveDb(Context c) { super(c, "drive.db", null, 3); }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE points (seq INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, ts INTEGER NOT NULL, "
                + "lat REAL NOT NULL, lon REAL NOT NULL, speed REAL, heading REAL, alt REAL, acc REAL)");
        db.execSQL("CREATE INDEX points_session ON points(session, seq)");
        db.execSQL("CREATE TABLE sessions (key TEXT PRIMARY KEY, start INTEGER NOT NULL, ended INTEGER NOT NULL DEFAULT 0, "
                + "drive_end INTEGER, left_car INTEGER)");
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldV, int newV) {
        if (oldV < 2) db.execSQL("ALTER TABLE sessions ADD COLUMN drive_end INTEGER");
        if (oldV < 3) db.execSQL("ALTER TABLE sessions ADD COLUMN left_car INTEGER");
    }

    public synchronized void startSession(String key, long start) {
        ContentValues v = new ContentValues();
        v.put("key", key);
        v.put("start", start);
        getWritableDatabase().insertWithOnConflict("sessions", null, v, SQLiteDatabase.CONFLICT_IGNORE);
    }

    public synchronized void endSession(String key) {
        ContentValues v = new ContentValues();
        v.put("ended", 1);
        getWritableDatabase().update("sessions", v, "key = ?", new String[] { key });
    }

    /** Körningen i sessionen tog slut (senaste gången). */
    public synchronized void setDriveEnd(String key, long ts) {
        ContentValues v = new ContentValues();
        v.put("drive_end", ts);
        getWritableDatabase().update("sessions", v, "key = ?", new String[] { key });
    }

    /** Telefonen lämnade bilen vid tiden (eller null: är tillbaka vid bilen). */
    public synchronized void setLeftCar(String key, Long ts) {
        ContentValues v = new ContentValues();
        if (ts == null) v.putNull("left_car"); else v.put("left_car", ts);
        getWritableDatabase().update("sessions", v, "key = ?", new String[] { key });
    }

    public synchronized void addPoint(String session, long ts, double lat, double lon, Double speed, Double heading,
                                      Double alt, Double acc) {
        ContentValues v = new ContentValues();
        v.put("session", session);
        v.put("ts", ts);
        v.put("lat", lat);
        v.put("lon", lon);
        v.put("speed", speed);
        v.put("heading", heading);
        v.put("alt", alt);
        v.put("acc", acc);
        getWritableDatabase().insert("points", null, v);
    }

    public synchronized long pendingPoints() {
        try (Cursor c = getReadableDatabase().rawQuery("SELECT COUNT(*) FROM points", null)) {
            return c.moveToFirst() ? c.getLong(0) : 0;
        }
    }

    public synchronized long pendingSessions() {
        try (Cursor c = getReadableDatabase().rawQuery("SELECT COUNT(*) FROM sessions", null)) {
            return c.moveToFirst() ? c.getLong(0) : 0;
        }
    }

    /** Nästa batch: sessioner i tidsordning, högst {@code limit} punkter. Null om inget återstår. */
    public synchronized JSONObject batch(int limit) throws JSONException {
        SQLiteDatabase db = getReadableDatabase();
        JSONArray sessions = new JSONArray();
        int left = limit;
        List<String[]> rows = new ArrayList<>();
        try (Cursor c = db.rawQuery("SELECT key, start, ended, drive_end, left_car FROM sessions ORDER BY start", null)) {
            while (c.moveToNext()) rows.add(new String[] { c.getString(0), Long.toString(c.getLong(1)), Integer.toString(c.getInt(2)),
                    c.isNull(3) ? null : Long.toString(c.getLong(3)), c.isNull(4) ? null : Long.toString(c.getLong(4)) });
        }
        for (String[] s : rows) {
            if (left <= 0) break;
            JSONArray pts = new JSONArray();
            try (Cursor c = db.rawQuery("SELECT seq, ts, lat, lon, speed, heading, alt, acc FROM points WHERE session = ? "
                    + "ORDER BY seq LIMIT ?", new String[] { s[0], Integer.toString(left + 1) })) {
                while (c.moveToNext() && pts.length() < left + 1) {
                    JSONArray p = new JSONArray();
                    p.put(c.getLong(0));
                    p.put(c.getLong(1));
                    p.put(c.getDouble(2));
                    p.put(c.getDouble(3));
                    for (int i = 4; i <= 7; i++) p.put(c.isNull(i) ? JSONObject.NULL : c.getDouble(i));
                    pts.put(p);
                }
            }
            boolean all = pts.length() <= left;
            if (!all) pts.remove(pts.length() - 1);
            JSONObject o = new JSONObject();
            o.put("key", s[0]);
            o.put("start", Long.parseLong(s[1]));
            o.put("points", pts);
            o.put("end", all && "1".equals(s[2]));
            // Först när alla punkter före slutet följer med, annars avslutas resan för tidigt.
            if (all && s[3] != null) o.put("drive_end", Long.parseLong(s[3]));
            // När telefonen lämnade bilen: servern räknar inte promenaden efter sista stoppet dessförinnan.
            if (s[4] != null) o.put("left_car", Long.parseLong(s[4]));
            sessions.put(o);
            left -= pts.length();
            if (!all) break;
        }
        if (sessions.length() == 0) return null;
        JSONObject b = new JSONObject();
        b.put("sessions", sessions);
        return b;
    }

    /** Servern har tagit emot punkterna t.o.m. löpnumret; avslutade sessioner utan punkter tas bort. */
    public synchronized void ack(Map<String, Long> acks, List<String> endedSent) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            for (Map.Entry<String, Long> e : acks.entrySet()) {
                db.delete("points", "session = ? AND seq <= ?", new String[] { e.getKey(), Long.toString(e.getValue()) });
            }
            for (String k : endedSent) {
                try (Cursor c = db.rawQuery("SELECT COUNT(*) FROM points WHERE session = ?", new String[] { k })) {
                    if (c.moveToFirst() && c.getLong(0) == 0) db.delete("sessions", "key = ? AND ended = 1", new String[] { k });
                }
            }
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    public synchronized void clear() {
        SQLiteDatabase db = getWritableDatabase();
        db.delete("points", null, null);
        db.delete("sessions", null, null);
    }
}
