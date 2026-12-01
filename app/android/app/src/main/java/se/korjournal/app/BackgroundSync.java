package se.korjournal.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Bakgrundssynk via Bluetooth: hämtar ändringar från bilenheten och lägger dem i en inkorg som
 * appen tar emot nästa gång den öppnas (Pi.takeInbox). Visar en notis om nya resor att klassificera.
 */
public final class BackgroundSync {
    private static final String TAG = "KorjournalSync";
    public static final String CHANNEL = "sync";
    private static final long MIN_INTERVAL_MS = 10 * 60_000L;

    /** Sätts av MainActivity – appen synkar själv när den är öppen. */
    public static volatile boolean appInForeground = false;

    private BackgroundSync() { }

    public static boolean shouldRun(Context c) {
        if (!BleStore.isConfigured(c) || !BleStore.bgEnabled(c) || BleStore.token(c) == null) return false;
        if (appInForeground) return false;
        return System.currentTimeMillis() - BleStore.lastBgSync(c) > MIN_INTERVAL_MS;
    }

    /** Kör en synk (blockerande – anropas från SyncService:s arbetstråd). */
    public static void run(Context c) {
        long now = System.currentTimeMillis();
        try {
            StringBuilder path = new StringBuilder("/api/sync?audit_after=").append(BleStore.auditCursor(c));
            String cursor = BleStore.cursor(c);
            if (cursor != null) path.append("&since=").append(URLEncoder.encode(cursor, "UTF-8"));
            sendPhoneTime(c);
            BleTransport.Result r = viaNetwork(c, path.toString());
            if (r == null) r = BleTransport.request(c, "GET", path.toString(), null, null, false, 90_000);
            if (r.status == 401) {
                BleStore.setBgResult(c, now, "Inloggningen har gått ut – öppna appen");
                return;
            }
            if (r.status >= 400) throw new IllegalStateException("bilenheten svarade " + r.status);
            JSONObject data = new JSONObject(r.text);
            saveToInbox(c, r.text, now);
            BleStore.advanceCursors(c, data.optString("cursor", null), data.optLong("audit_cursor", 0));
            JSONArray trips = data.optJSONArray("trips");
            int fresh = countNewUnclassified(c, trips);
            BleStore.setBgResult(c, now, "ok: " + (trips == null ? 0 : trips.length()) + " ändrade resor");
            // Räknaren uppdateras ändå (countNewUnclassified), så att gamla resor inte aviseras senare.
            if (fresh > 0 && BleStore.notifyNewTrips(c)) notifyNewTrips(c, fresh);
        } catch (Exception e) {
            Log.w(TAG, "Bakgrundssynk misslyckades: " + e);
            BleStore.setBgResult(c, now, "fel: " + e.getMessage());
        }
    }

    /**
     * Synk med vanlig HTTPS om bilenheten nås via surfzonen eller Bluetooth-internetdelningen
     * (mycket snabbare än Bluetooth LE). Null om ingen adress svarar.
     */
    private static BleTransport.Result viaNetwork(Context c, String path) {
        String caPem = BleStore.caPem(c);
        String token = BleStore.token(c);
        if (caPem == null || token == null) return null;
        for (String host : BleStore.netHosts(c)) {
            try {
                com.getcapacitor.JSObject headers = new com.getcapacitor.JSObject();
                headers.put("Authorization", "Bearer " + token);
                com.getcapacitor.JSObject res = PiPlugin.https(PiPlugin.urlFor(host, BleStore.netPort(c)) + path, "GET",
                        caPem, headers, null, null, false, 60_000, 2_000);
                BleTransport.Result r = new BleTransport.Result();
                r.status = res.getInteger("status", 0);
                r.text = res.getString("text");
                return r;
            } catch (Exception e) {
                Log.i(TAG, "Ingen HTTPS-kontakt via " + host + ": " + e.getMessage());
            }
        }
        return null;
    }

    /**
     * Telefonens klocka till bilenheten. Bilenheten (Pi 4) saknar klocka med batteri; med pålitlig tid
     * kan den hjälpa GPS:en till en snabb fix strax efter start. Fel ignoreras.
     */
    private static void sendPhoneTime(Context c) {
        String token = BleStore.token(c);
        if (token == null) return;
        java.text.SimpleDateFormat iso = new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US);
        iso.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
        String body = "{\"ts\":\"" + iso.format(new java.util.Date()) + "\"}";
        String caPem = BleStore.caPem(c);
        if (caPem != null) {
            for (String host : BleStore.netHosts(c)) {
                try {
                    com.getcapacitor.JSObject headers = new com.getcapacitor.JSObject();
                    headers.put("Authorization", "Bearer " + token);
                    headers.put("Content-Type", "application/json");
                    PiPlugin.https(PiPlugin.urlFor(host, BleStore.netPort(c)) + "/api/system/time", "POST", caPem,
                            headers, body, null, false, 8_000, 2_000);
                    return;
                } catch (Exception ignored) {
                    // nästa adress, sedan Bluetooth
                }
            }
        }
        try {
            JSONObject h = new JSONObject();
            h.put("Content-Type", "application/json");
            BleTransport.request(c, "POST", "/api/system/time", h, body, false, 20_000);
        } catch (Exception e) {
            Log.i(TAG, "Kunde inte skicka tiden: " + e.getMessage());
        }
    }

    private static int countNewUnclassified(Context c, JSONArray trips) {
        if (trips == null) return 0;
        long lastNotified = BleStore.lastNotifiedTripId(c);
        long max = lastNotified;
        int n = 0;
        for (int i = 0; i < trips.length(); i++) {
            JSONObject t = trips.optJSONObject(i);
            if (t == null) continue;
            long id = t.optLong("id");
            if (id > lastNotified && "closed".equals(t.optString("status"))
                    && "unclassified".equals(t.optString("classification"))) n++;
            if (id > max) max = id;
        }
        BleStore.setLastNotifiedTripId(c, max);
        return n;
    }

    // ------------------------------------------------------------------ inkorg

    static File inboxDir(Context c) {
        File d = new File(c.getFilesDir(), "sync-inbox");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    private static void saveToInbox(Context c, String json, long now) throws Exception {
        File tmp = new File(inboxDir(c), now + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(json.getBytes(StandardCharsets.UTF_8));
        }
        if (!tmp.renameTo(new File(inboxDir(c), now + ".json"))) throw new IllegalStateException("inkorg");
    }

    /** Returnerar inkorgens innehåll (äldst först) och tömmer den. */
    public static synchronized List<String> takeInbox(Context c) {
        List<String> out = new ArrayList<>();
        File[] files = inboxDir(c).listFiles((dir, name) -> name.endsWith(".json"));
        if (files == null) return out;
        Arrays.sort(files, (a, b) -> a.getName().compareTo(b.getName()));
        for (File f : files) {
            try {
                out.add(readFile(f));
            } catch (Exception e) {
                Log.w(TAG, "Kunde inte läsa " + f + ": " + e);
            }
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
        return out;
    }

    private static String readFile(File f) throws java.io.IOException {
        try (java.io.FileInputStream in = new java.io.FileInputStream(f);
             java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    // ------------------------------------------------------------------ notiser

    public static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Synk med bilen", NotificationManager.IMPORTANCE_DEFAULT);
                ch.setDescription("Nya resor att klassificera och synk via Bluetooth");
                nm.createNotificationChannel(ch);
            }
        }
    }

    static PendingIntent openApp(Context c, String route) {
        Intent i = new Intent(c, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (route != null) i.putExtra(MainActivity.EXTRA_ROUTE, route);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getActivity(c, route == null ? 0 : route.hashCode(), i, flags);
    }

    private static void notifyNewTrips(Context c, int n) {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) return;
        ensureChannel(c);
        String text = n == 1 ? "1 ny resa att klassificera" : n + " nya resor att klassificera";
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_korjournal)
                .setContentTitle("Körjournal")
                .setContentText(text)
                .setAutoCancel(true)
                .setContentIntent(openApp(c, "#/trips?filter=unclassified"));
        try {
            NotificationManagerCompat.from(c).notify(1001, b.build());
        } catch (SecurityException ignored) { }
    }
}
