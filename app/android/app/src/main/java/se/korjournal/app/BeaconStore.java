package se.korjournal.app;

import android.content.Context;
import android.content.SharedPreferences;

import java.util.UUID;

/** Inställningar för telefonen som loggare: beaconen i bilen, servern och senaste status. */
public final class BeaconStore {
    private static final String PREFS = "korjournal_beacon";

    private BeaconStore() { }

    static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static String address(Context c) { return prefs(c).getString("address", null); }
    public static String name(Context c) { return prefs(c).getString("name", null); }
    public static boolean enabled(Context c) { return prefs(c).getBoolean("enabled", true); }
    public static String serverUrl(Context c) { return prefs(c).getString("serverUrl", null); }
    public static String token(Context c) { return prefs(c).getString("token", null); }
    public static String label(Context c) { return prefs(c).getString("label", null); }
    public static long lastUpload(Context c) { return prefs(c).getLong("lastUpload", 0); }
    public static String lastError(Context c) { return prefs(c).getString("lastError", null); }
    public static long lastSeen(Context c) { return prefs(c).getLong("lastSeen", 0); }

    /** Slumpat id för telefonen (servern håller isär resor från olika telefoner). */
    public static synchronized String deviceId(Context c) {
        String id = prefs(c).getString("deviceId", null);
        if (id == null) {
            id = UUID.randomUUID().toString();
            prefs(c).edit().putString("deviceId", id).apply();
        }
        return id;
    }

    /** Är adressen den kopplade beaconen? */
    public static boolean isBeacon(Context c, String address) {
        String a = address(c);
        return a != null && address != null && a.equalsIgnoreCase(address);
    }

    public static void setBeacon(Context c, String address, String name) {
        SharedPreferences.Editor e = prefs(c).edit();
        if (address == null) e.remove("address").remove("name"); else e.putString("address", address).putString("name", name);
        e.remove("batteryPct").remove("batteryMv").remove("batteryAt").remove("batteryMissingAt");   // ny beacon
        e.apply();
    }

    public static void setEnabled(Context c, boolean on) { prefs(c).edit().putBoolean("enabled", on).apply(); }
    public static void setLastSeen(Context c, long ts) { prefs(c).edit().putLong("lastSeen", ts).apply(); }

    public static void setServer(Context c, String url, String token, String label) {
        SharedPreferences.Editor e = prefs(c).edit();
        if (url == null) e.remove("serverUrl"); else e.putString("serverUrl", url.replaceAll("/+$", ""));
        if (token == null) e.remove("token"); else e.putString("token", token);
        if (label != null) e.putString("label", label);
        e.apply();
    }

    /** Beaconens batteri: procent (-1 = okänt), spänning i mV (-1 = okänd), när det lästes, och när
     *  beaconen senast hördes utan batteriuppgift (den sänder då ingen info-/TLM-ram). */
    public static int batteryPercent(Context c) { return prefs(c).getInt("batteryPct", -1); }
    public static int batteryMillivolts(Context c) { return prefs(c).getInt("batteryMv", -1); }
    public static long batteryAt(Context c) { return prefs(c).getLong("batteryAt", 0); }
    public static long batteryMissingAt(Context c) { return prefs(c).getLong("batteryMissingAt", 0); }

    public static void setBattery(Context c, int percent, int millivolts) {
        prefs(c).edit().putInt("batteryPct", percent).putInt("batteryMv", millivolts)
                .putLong("batteryAt", System.currentTimeMillis()).remove("batteryMissingAt").apply();
    }

    public static void setBatteryMissing(Context c) {
        prefs(c).edit().putLong("batteryMissingAt", System.currentTimeMillis()).apply();
    }

    public static void setUploadResult(Context c, long when, String error) {
        SharedPreferences.Editor e = prefs(c).edit();
        if (error == null) e.putLong("lastUpload", when).remove("lastError"); else e.putString("lastError", error);
        e.apply();
    }
}
