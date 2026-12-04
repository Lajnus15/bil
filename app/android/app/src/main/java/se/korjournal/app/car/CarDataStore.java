package se.korjournal.app.car;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.car.app.hardware.common.CarValue;

import org.json.JSONObject;

/** Sparar det senaste bilen skickat via Android Auto, så att det syns i appen på telefonen. */
public final class CarDataStore {
    private static final String PREFS = "korjournal_car";

    private CarDataStore() { }

    private static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Text att visa, och tidpunkt. */
    static void note(Context c, String key, String text) {
        prefs(c).edit().putString(key, text).putLong(key + "At", System.currentTimeMillis()).apply();
    }

    /** Ett mätvärde: texten alltid, siffran bara när bilen faktiskt skickat ett värde. */
    static void put(Context c, String key, CarValue<Float> v, float scale, String text) {
        SharedPreferences.Editor e = prefs(c).edit()
                .putString(key, text)
                .putLong(key + "At", System.currentTimeMillis());
        if (v != null && v.getStatus() == CarValue.STATUS_SUCCESS && v.getValue() != null) {
            e.putFloat(key + "Value", v.getValue() * scale);
        }
        e.apply();
    }

    /** Allt som sparats, för appen. Tomt om bilskärmen aldrig öppnats. */
    public static JSONObject snapshot(Context c) {
        JSONObject o = new JSONObject();
        try {
            for (String k : new String[] { "opened", "model", "odometerKm", "speedKmh", "fuelPercent", "rangeKm", "fuelTypes", "error" }) {
                SharedPreferences p = prefs(c);
                if (!p.contains(k)) continue;
                JSONObject v = new JSONObject();
                v.put("text", p.getString(k, ""));
                v.put("at", p.getLong(k + "At", 0));
                if (p.contains(k + "Value")) v.put("value", (double) p.getFloat(k + "Value", 0));
                o.put(k, v);
            }
        } catch (Exception ignored) { }
        return o;
    }
}
