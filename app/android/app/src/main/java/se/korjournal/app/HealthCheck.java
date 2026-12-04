package se.korjournal.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.companion.AssociationInfo;
import android.companion.CompanionDeviceManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.os.Build;
import android.os.PowerManager;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import java.util.ArrayList;
import java.util.List;

/**
 * Kontroll av loggningen: hittar det som gör att telefonen tyst slutar logga – borttagna behörigheter,
 * batterioptimering, avstängd Bluetooth eller plats, en beacon som inte hörts av på länge eller
 * punkter som inte kommer fram till servern. Visas i appen och som notis (högst en gång per dygn).
 */
public final class HealthCheck {
    private static final String TAG = "KorjournalHealth";
    static final String CHANNEL = "health";
    private static final int NOTIFICATION_ID = 1004;
    private static final int JOB_ID = 4713;
    static final long HOUR = 3600_000L, DAY = 24 * HOUR;

    private HealthCheck() { }

    /** Ett problem: kod (för knappen i appen), text och om det stoppar loggningen helt. */
    static final class Problem {
        final String code, text;
        final boolean serious;
        Problem(String code, String text, boolean serious) { this.code = code; this.text = text; this.serious = serious; }
    }

    private static boolean granted(Context c, String p) {
        return ContextCompat.checkSelfPermission(c, p) == PackageManager.PERMISSION_GRANTED;
    }

    static String ago(long ms) {
        long h = ms / HOUR;
        if (h < 1) return "mindre än en timme";
        if (h < 48) return h + " timmar";
        return (h / 24) + " dagar";
    }

    static List<Problem> problems(Context c) {
        List<Problem> out = new ArrayList<>();
        if (Build.VERSION.SDK_INT < 31 || BeaconStore.address(c) == null || !BeaconStore.enabled(c)) return out;
        long now = System.currentTimeMillis();

        if (!granted(c, Manifest.permission.ACCESS_FINE_LOCATION)) {
            out.add(new Problem("location", "Appen får inte använda platsen", true));
        } else if (!granted(c, Manifest.permission.ACCESS_BACKGROUND_LOCATION)) {
            out.add(new Problem("background", "Platsen är inte tillåten \"hela tiden\" – loggningen kan inte starta när appen är stängd", true));
        }
        if (!granted(c, Manifest.permission.BLUETOOTH_SCAN)) {
            out.add(new Problem("nearby", "\"Enheter i närheten\" är inte tillåtet – appen märker då sent att du lämnat bilen, och resan kan stå som pågående länge", false));
        }
        if (Build.VERSION.SDK_INT >= 33 && !granted(c, Manifest.permission.POST_NOTIFICATIONS)) {
            out.add(new Problem("notifications", "Notiser är avstängda – loggningen och notisen efter resan kräver dem", true));
        }
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        if (pm != null && !pm.isIgnoringBatteryOptimizations(c.getPackageName())) {
            out.add(new Problem("battery", "Batterioptimering är på – Android kan stoppa loggningen", false));
        }
        try {
            if (!c.getPackageManager().isAutoRevokeWhitelisted()) {
                out.add(new Problem("autorevoke", "Android tar bort behörigheterna om appen inte öppnas på ett tag – stäng av \"Pausa appaktivitet om den inte används\"", false));
            }
        } catch (Exception ignored) { }
        try {
            BluetoothManager bm = (BluetoothManager) c.getSystemService(Context.BLUETOOTH_SERVICE);
            BluetoothAdapter ba = bm != null ? bm.getAdapter() : null;
            if (ba != null && !ba.isEnabled()) out.add(new Problem("bluetooth", "Bluetooth är avstängt – telefonen ser inte beaconen", true));
        } catch (Exception ignored) { }
        try {
            LocationManager lm = (LocationManager) c.getSystemService(Context.LOCATION_SERVICE);
            if (lm != null && !lm.isLocationEnabled()) out.add(new Problem("gps", "Platstjänster är avstängda i telefonen", true));
        } catch (Exception ignored) { }
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                CompanionDeviceManager cdm = (CompanionDeviceManager) c.getSystemService(Context.COMPANION_DEVICE_SERVICE);
                boolean found = false;
                for (AssociationInfo a : cdm.getMyAssociations()) {
                    if (a.getDeviceMacAddress() != null && BeaconStore.isBeacon(c, a.getDeviceMacAddress().toString())) found = true;
                }
                if (!found) out.add(new Problem("beacon", "Kopplingen till beaconen har försvunnit – koppla den igen", true));
            } catch (Exception ignored) { }
        }

        long seen = BeaconStore.lastSeen(c), up = BeaconStore.lastUpload(c);
        String err = BeaconStore.lastError(c);
        long pending = DriveDb.get(c).pendingPoints();
        if (err != null && (pending > 0 || DriveDb.get(c).pendingSessions() > 0)) {
            out.add(new Problem("upload", "Uppladdningen misslyckas: " + err, true));
        } else if (seen > 0 && seen - up > HOUR && now - seen > 30 * 60_000L) {
            out.add(new Problem("upload", "Beaconen syntes för " + ago(now - seen) + " sedan men inget har kommit fram till servern sedan dess", true));
        } else if (pending > 0 && up > 0 && now - up > 6 * HOUR) {
            out.add(new Problem("upload", pending + " punkter har väntat på uppladdning i " + ago(now - up), true));
        }
        int bat = BeaconStore.batteryPercent(c);
        if (bat >= 0 && bat <= 20 && now - BeaconStore.batteryAt(c) < 30 * DAY) {
            out.add(new Problem("beaconbattery", "Beaconens batteri är " + (bat <= 10 ? "nästan slut" : "lågt") + " (" + bat
                    + " %) – byt batteri" + (bat <= 10 ? " nu" : " snart"), bat <= 10));
        }
        if (seen > 0 && now - seen > 7 * DAY) {
            out.add(new Problem("silent", "Beaconen har inte setts på " + ago(now - seen) + " – har bilen inte körts, eller är beaconens batteri slut?", false));
        }
        return out;
    }

    /** Daglig kontroll i bakgrunden. */
    static void schedule(Context c) {
        try {
            JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js == null || js.getPendingJob(JOB_ID) != null) return;
            js.schedule(new JobInfo.Builder(JOB_ID, new ComponentName(c, HealthJob.class))
                    .setPeriodic(12 * HOUR)
                    .setPersisted(true)
                    .build());
        } catch (Exception e) {
            Log.w(TAG, "Kunde inte schemalägga kontrollen: " + e);
        }
    }

    /** Notis vid allvarliga problem – samma problem högst en gång per dygn. */
    static void notifyIfNeeded(Context c) {
        List<Problem> serious = new ArrayList<>();
        for (Problem p : problems(c)) if (p.serious) serious.add(p);
        NotificationManagerCompat nm = NotificationManagerCompat.from(c);
        if (serious.isEmpty()) {
            nm.cancel(NOTIFICATION_ID);
            return;
        }
        StringBuilder key = new StringBuilder();
        for (Problem p : serious) key.append(p.code).append(',');
        long last = BeaconStore.prefs(c).getLong("healthNotified", 0);
        String lastKey = BeaconStore.prefs(c).getString("healthKey", "");
        long now = System.currentTimeMillis();
        if (key.toString().equals(lastKey) && now - last < DAY) return;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager m = c.getSystemService(NotificationManager.class);
            if (m != null && m.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Kontroll av loggningen", NotificationManager.IMPORTANCE_DEFAULT);
                ch.setDescription("Varnar när något hindrar telefonen från att logga resor");
                m.createNotificationChannel(ch);
            }
        }
        StringBuilder text = new StringBuilder();
        for (Problem p : serious) text.append(text.length() > 0 ? "\n" : "").append("• ").append(p.text);
        try {
            nm.notify(NOTIFICATION_ID, new NotificationCompat.Builder(c, CHANNEL)
                    .setSmallIcon(R.drawable.ic_stat_korjournal)
                    .setContentTitle("Körjournalen kanske inte loggar")
                    .setContentText(serious.get(0).text)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(text.toString()))
                    .setAutoCancel(true)
                    .setContentIntent(MainActivity.openApp(c, "/settings"))
                    .build());
            BeaconStore.prefs(c).edit().putLong("healthNotified", now).putString("healthKey", key.toString()).apply();
        } catch (SecurityException ignored) {
            // Notiser är inte tillåtna – varningen syns i appen.
        }
    }
}
