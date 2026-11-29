package se.korjournal.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

/** Appens privata lagring för Bluetooth-parkoppling, inloggning och bakgrundssynk. */
public final class BleStore {
    private static final String PREFS = "korjournal_ble";

    private BleStore() { }

    static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static boolean isConfigured(Context c) {
        SharedPreferences p = prefs(c);
        return p.getString("clientId", null) != null && p.getString("key", null) != null;
    }

    public static String clientId(Context c) { return prefs(c).getString("clientId", null); }

    public static byte[] key(Context c) {
        String k = prefs(c).getString("key", null);
        return k == null ? null : Base64.decode(k, Base64.DEFAULT);
    }

    public static String token(Context c) { return prefs(c).getString("token", null); }
    public static String address(Context c) { return prefs(c).getString("address", null); }
    public static String cursor(Context c) { return prefs(c).getString("cursor", null); }
    public static long auditCursor(Context c) { return prefs(c).getLong("auditCursor", 0); }
    public static boolean bgEnabled(Context c) { return prefs(c).getBoolean("bgEnabled", true); }
    public static boolean notifyNewTrips(Context c) { return prefs(c).getBoolean("notifyNewTrips", true); }
    public static long lastBgSync(Context c) { return prefs(c).getLong("lastBgSync", 0); }
    public static String lastBgResult(Context c) { return prefs(c).getString("lastBgResult", null); }
    public static long lastNotifiedTripId(Context c) { return prefs(c).getLong("lastNotifiedTripId", 0); }

    public static void setCredentials(Context c, String clientId, String keyB64) {
        prefs(c).edit().putString("clientId", clientId).putString("key", keyB64).apply();
    }

    public static void setToken(Context c, String token) {
        SharedPreferences.Editor e = prefs(c).edit();
        if (token == null) e.remove("token"); else e.putString("token", token);
        e.apply();
    }

    public static void setAddress(Context c, String address) { prefs(c).edit().putString("address", address).apply(); }
    public static void setBgEnabled(Context c, boolean on) { prefs(c).edit().putBoolean("bgEnabled", on).apply(); }
    public static void setNotifyNewTrips(Context c, boolean on) { prefs(c).edit().putBoolean("notifyNewTrips", on).apply(); }
    public static void setLastNotifiedTripId(Context c, long id) { prefs(c).edit().putLong("lastNotifiedTripId", id).apply(); }

    public static void setBgResult(Context c, long when, String result) {
        prefs(c).edit().putLong("lastBgSync", when).putString("lastBgResult", result).apply();
    }

    /** Sparar markörerna om de är nyare än de lagrade (ISO-tider jämförs som text). */
    public static void advanceCursors(Context c, String cursor, long auditCursor) {
        SharedPreferences p = prefs(c);
        SharedPreferences.Editor e = p.edit();
        String cur = p.getString("cursor", null);
        if (cursor != null && (cur == null || cursor.compareTo(cur) > 0)) e.putString("cursor", cursor);
        if (auditCursor > p.getLong("auditCursor", 0)) e.putLong("auditCursor", auditCursor);
        e.apply();
    }

    public static java.util.List<String> netHosts(Context c) { return HostList.split(prefs(c).getString("netHosts", null)); }
    public static int netPort(Context c) { return prefs(c).getInt("netPort", 443); }
    public static String caPem(Context c) { return prefs(c).getString("caPem", null); }

    public static void setNet(Context c, String hostsCsv, int port, String caPem) {
        prefs(c).edit().putString("netHosts", hostsCsv).putInt("netPort", port).putString("caPem", caPem).apply();
    }

    public static void clear(Context c) { prefs(c).edit().clear().apply(); }
}
