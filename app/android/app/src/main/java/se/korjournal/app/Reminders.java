package se.korjournal.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;

/**
 * Påminnelser för en komplett körjournal (servern avgör vad som saknas, {@code GET /api/reminders}):
 * oklassade resor i avslutade månader och mätarställningen vid årsskiftet. Körs av {@link HealthJob}
 * två gånger per dygn; samma påminnelse visas högst var tredje dag.
 */
public final class Reminders {
    private static final String TAG = "KorjournalRemind";
    static final String CHANNEL = "reminders";
    private static final int ID_UNCLASSIFIED = 1005, ID_ODOMETER = 1006;
    private static final long REPEAT_MS = 3 * HealthCheck.DAY;
    private static final String[] MONTHS = { "januari", "februari", "mars", "april", "maj", "juni", "juli",
            "augusti", "september", "oktober", "november", "december" };

    private Reminders() { }

    static boolean enabled(Context c) { return BeaconStore.prefs(c).getBoolean("reminders", true); }
    static void setEnabled(Context c, boolean on) { BeaconStore.prefs(c).edit().putBoolean("reminders", on).apply(); }

    static void check(Context c) {
        if (!enabled(c) || !PhoneUploader.configured(c)) return;
        try {
            JSONObject r = ServerApi.request(c, "GET", "/api/reminders", null);
            unclassified(c, r.optJSONArray("unclassified"), r.optInt("unclassified_total", 0));
            odometer(c, r.optJSONArray("odometer_missing"), r.optBoolean("year_change", false));
        } catch (Exception e) {
            Log.w(TAG, "Kunde inte hämta påminnelser: " + e);
        }
    }

    /** "3 resor i november är inte klassade" – månader som är slut. */
    private static void unclassified(Context c, JSONArray months, int total) throws Exception {
        NotificationManagerCompat nm = NotificationManagerCompat.from(c);
        if (months == null || months.length() == 0 || total == 0) {
            nm.cancel(ID_UNCLASSIFIED);
            return;
        }
        List<String> names = new ArrayList<>();
        StringBuilder key = new StringBuilder("u");
        int thisYear = Calendar.getInstance().get(Calendar.YEAR);
        for (int i = 0; i < months.length(); i++) {
            JSONObject m = months.getJSONObject(i);
            int y = m.getInt("year"), mo = m.getInt("month");
            names.add(MONTHS[mo - 1] + (y != thisYear ? " " + y : ""));
            key.append(':').append(y).append('-').append(mo).append('=').append(m.getInt("count"));
        }
        String when = names.size() == 1 ? names.get(0)
                : names.size() <= 3 ? String.join(", ", names.subList(0, names.size() - 1)) + " och " + names.get(names.size() - 1)
                : names.size() + " månader";
        String title = total == 1 ? "1 resa i " + when + " är inte klassad" : total + " resor i " + when + " är inte klassade";
        notify(c, ID_UNCLASSIFIED, key.toString(), title,
                "Tryck för att klassa dem som tjänst eller privat, så blir körjournalen komplett.", "/trips?filter=unclassified");
    }

    /** Mätarställningen vid årets början och slut krävs i körjournalen. */
    private static void odometer(Context c, JSONArray missing, boolean yearChange) throws Exception {
        Calendar now = Calendar.getInstance();
        int year = now.get(Calendar.YEAR), month = now.get(Calendar.MONTH) + 1;
        if (yearChange) {
            notify(c, ID_ODOMETER, "yc" + year, "Läs av mätaren vid årsskiftet",
                    "Skriv upp mätarställningen den 31 december. Den anges i appen under Mätare som årets slut och nästa års början.",
                    "/odometer");
            return;
        }
        if (missing == null || missing.length() == 0) {
            NotificationManagerCompat.from(c).cancel(ID_ODOMETER);
            return;
        }
        if (month > 2) return;   // efter februari syns det bara på sidan Mätare
        StringBuilder what = new StringBuilder(), key = new StringBuilder("o");
        for (int i = 0; i < missing.length(); i++) {
            JSONObject m = missing.getJSONObject(i);
            boolean end = "year_end".equals(m.getString("kind"));
            if (what.length() > 0) what.append(" och ");
            what.append(end ? "slutet av " : "början av ").append(m.getInt("year"));
            key.append(':').append(m.getInt("year")).append(end ? 'e' : 's');
        }
        notify(c, ID_ODOMETER, key.toString(), "Mätarställning saknas",
                "Ange mätarställningen vid " + what + " under Mätare – den krävs i körjournalen.", "/odometer");
    }

    private static void notify(Context c, int id, String key, String title, String text, String route) {
        SharedPreferences p = BeaconStore.prefs(c);
        long now = System.currentTimeMillis();
        String pk = "remind" + id;
        if (key.equals(p.getString(pk + "key", "")) && now - p.getLong(pk + "at", 0) < REPEAT_MS) return;
        if (key.startsWith("yc") && key.equals(p.getString(pk + "key", ""))) return;   // en gång per årsskifte
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager m = c.getSystemService(NotificationManager.class);
            if (m != null && m.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Påminnelser", NotificationManager.IMPORTANCE_DEFAULT);
                ch.setDescription("Oklassade resor och mätarställning vid årsskiftet");
                m.createNotificationChannel(ch);
            }
        }
        try {
            NotificationManagerCompat.from(c).notify(id, new NotificationCompat.Builder(c, CHANNEL)
                    .setSmallIcon(R.drawable.ic_stat_korjournal)
                    .setContentTitle(title)
                    .setContentText(text)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                    .setAutoCancel(true)
                    .setCategory(NotificationCompat.CATEGORY_REMINDER)
                    .setContentIntent(MainActivity.openApp(c, route))
                    .build());
            p.edit().putString(pk + "key", key).putLong(pk + "at", now).apply();
        } catch (SecurityException ignored) {
            // Notiser är inte tillåtna.
        }
    }
}
