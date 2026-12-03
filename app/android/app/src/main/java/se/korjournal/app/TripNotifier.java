package se.korjournal.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.PersistableBundle;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URLEncoder;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Notis efter varje resa: "Ny resa 12,4 km · Kontoret → Acme AB" med knapparna Tjänst och Privat
 * (eller "Godkänn förslag" när servern har ett förslag utifrån tidigare resor).
 *
 * Telefonen frågar servern efter nyss avslutade resor ({@code GET /api/phone/trips}) efter varje
 * uppladdning och en stund efter att beaconen försvunnit (servern avslutar resan när bilen stått still).
 */
public final class TripNotifier {
    private static final String TAG = "KorjournalTrip";
    static final String CHANNEL = "trips";
    private static final int JOB_ID = 4712;
    private static final String KEY_LAST = "tripNotifyLastId";
    private static final String KEY_ON = "tripNotify";
    private static final Locale SV = Locale.forLanguageTag("sv-SE");

    private TripNotifier() { }

    static boolean enabled(Context c) { return BeaconStore.prefs(c).getBoolean(KEY_ON, true); }

    static void setEnabled(Context c, boolean on) { BeaconStore.prefs(c).edit().putBoolean(KEY_ON, on).apply(); }

    static int notificationId(long tripId) { return 2_000_000 + (int) (tripId % 1_000_000); }

    /** Första gången: kom ihåg senaste resan på servern, så att det bara blir notiser om nya resor. */
    static void init(Context c) {
        if (!BeaconStore.prefs(c).contains(KEY_LAST)) check(c);
    }

    /** Hämtar nya resor och visar notiser. Sant om telefonen har en pågående resa på servern. */
    static synchronized boolean check(Context c) {
        if (!enabled(c) || !PhoneUploader.configured(c)) return false;
        try {
            long last = BeaconStore.prefs(c).getLong(KEY_LAST, -1);
            String path = "/api/phone/trips?device_id=" + URLEncoder.encode(BeaconStore.deviceId(c), "UTF-8")
                    + (last >= 0 ? "&after_id=" + last : "");
            JSONObject res = ServerApi.request(c, "GET", path, null);
            long max = last < 0 ? res.optLong("max_id", 0) : last;
            JSONArray trips = res.optJSONArray("trips");
            if (trips != null) {
                for (int i = 0; i < trips.length(); i++) {
                    JSONObject t = trips.getJSONObject(i);
                    if ("unclassified".equals(t.optString("classification"))) show(c, t);
                    max = Math.max(max, t.getLong("id"));
                }
            }
            BeaconStore.prefs(c).edit().putLong(KEY_LAST, max).apply();
            return !res.isNull("open_trip_id");
        } catch (Exception e) {
            Log.w(TAG, "Kunde inte hämta nya resor: " + e);
            return false;
        }
    }

    /** Kontrollera om en stund (servern avslutar resan när bilen stått still en tid). */
    static void scheduleCheck(Context c, long delayMs, int attempt) {
        if (!enabled(c)) return;
        try {
            JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js == null) return;
            PersistableBundle extras = new PersistableBundle();
            extras.putInt("attempt", attempt);
            js.schedule(new JobInfo.Builder(JOB_ID, new ComponentName(c, TripCheckJob.class))
                    .setMinimumLatency(delayMs)
                    .setOverrideDeadline(delayMs + 10 * 60_000)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setExtras(extras)
                    .build());
        } catch (Exception e) {
            Log.w(TAG, "Kunde inte schemalägga kontroll av resor: " + e);
        }
    }

    // ------------------------------------------------------------------ notisen

    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Nya resor", NotificationManager.IMPORTANCE_DEFAULT);
                ch.setDescription("Efter varje resa, med knappar för tjänst och privat");
                nm.createNotificationChannel(ch);
            }
        }
    }

    private static String place(JSONObject t, String which) {
        String p = t.optString(which + "_place", "");
        if (!p.isEmpty() && !"null".equals(p)) return p;
        String a = t.optString(which + "_address", "");
        if (a.isEmpty() || "null".equals(a)) return "?";
        int comma = a.indexOf(',');
        return comma > 0 ? a.substring(0, comma) : a;
    }

    private static String time(String iso) {
        try {
            SimpleDateFormat in = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.ROOT);
            in.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date d = in.parse(iso.substring(0, 19));
            return new SimpleDateFormat("HH:mm", SV).format(d);
        } catch (Exception e) {
            return "";
        }
    }

    static String label(String classification) {
        return "business".equals(classification) ? "Tjänst" : "Privat";
    }

    private static String str(JSONObject o, String k) {
        if (o == null || o.isNull(k)) return null;
        String s = o.optString(k, "");
        return s.isEmpty() ? null : s;
    }

    static void show(Context c, JSONObject t) throws Exception {
        if (!NotificationManagerCompat.from(c).areNotificationsEnabled()) return;
        ensureChannel(c);
        long id = t.getLong("id");
        String title = String.format(SV, "Ny resa %.1f km", t.optDouble("distance_km", 0));
        String text = place(t, "start") + " → " + place(t, "end");
        String when = time(t.optString("start_ts")) + "–" + time(t.optString("end_ts"));
        JSONObject s = t.optJSONObject("suggestion");
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_korjournal)
                .setContentTitle(title)
                .setContentText(text)
                .setSubText(when)
                .setAutoCancel(true)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setContentIntent(MainActivity.openApp(c, "/trips/" + id));
        int rev = t.optInt("revision", 0);
        if (s != null) {
            String cls = s.optString("classification");
            String customer = str(s, "customer");
            String what = label(cls) + (customer != null ? " · " + customer : "");
            b.setStyle(new NotificationCompat.BigTextStyle().bigText(text + "\nFörslag: " + what + "\n" + s.optString("basis")));
            b.addAction(0, "✓ " + what, action(c, id, rev, cls, s));
            String other = "business".equals(cls) ? "private" : "business";
            b.addAction(0, label(other), action(c, id, rev, other, null));
        } else {
            b.addAction(0, "Tjänst", action(c, id, rev, "business", null));
            b.addAction(0, "Privat", action(c, id, rev, "private", null));
        }
        try {
            NotificationManagerCompat.from(c).notify(notificationId(id), b.build());
        } catch (SecurityException e) {
            Log.w(TAG, "Notiser är inte tillåtna: " + e);
        }
    }

    private static PendingIntent action(Context c, long tripId, int revision, String classification, JSONObject s) {
        Intent i = new Intent(c, TripActionReceiver.class)
                .setAction(TripActionReceiver.ACTION)
                .putExtra("trip_id", tripId)
                .putExtra("revision", revision)
                .putExtra("classification", classification);
        if (s != null) {
            for (String k : new String[] { "purpose", "customer", "visit_address" }) {
                String v = str(s, k);
                if (v != null) i.putExtra(k, v);
            }
        }
        int req = (int) (tripId % 1_000_000) * 4 + ("business".equals(classification) ? 0 : 1) + (s != null ? 2 : 0);
        return PendingIntent.getBroadcast(c, req, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Kort bekräftelse i stället för notisen (försvinner av sig själv). */
    static void done(Context c, long tripId, String text, boolean ok) {
        ensureChannel(c);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_korjournal)
                .setContentTitle(ok ? "Sparad" : "Kunde inte spara")
                .setContentText(text)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setAutoCancel(true)
                .setContentIntent(MainActivity.openApp(c, "/trips/" + tripId));
        if (ok) b.setTimeoutAfter(4000);
        try {
            NotificationManagerCompat.from(c).notify(notificationId(tripId), b.build());
        } catch (SecurityException ignored) { }
    }

    static void dismiss(Context c, long tripId) {
        NotificationManagerCompat.from(c).cancel(notificationId(tripId));
    }
}
