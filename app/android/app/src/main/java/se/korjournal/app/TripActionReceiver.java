package se.korjournal.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import org.json.JSONObject;

import java.util.UUID;

/** Knapparna i notisen efter en resa: sparar klassificeringen (och förslagets kund/ärende) på servern. */
public class TripActionReceiver extends BroadcastReceiver {
    static final String ACTION = "se.korjournal.app.TRIP_ACTION";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!ACTION.equals(intent.getAction())) return;
        final Context c = context.getApplicationContext();
        final long tripId = intent.getLongExtra("trip_id", -1);
        if (tripId < 0) return;
        final String cls = intent.getStringExtra("classification");
        final int revision = intent.getIntExtra("revision", -1);
        final String purpose = intent.getStringExtra("purpose");
        final String customer = intent.getStringExtra("customer");
        final String visit = intent.getStringExtra("visit_address");
        final PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                JSONObject changes = new JSONObject();
                changes.put("classification", cls);
                if (purpose != null) changes.put("purpose", purpose);
                if (customer != null) changes.put("customer", customer);
                if (visit != null) changes.put("visit_address", visit);
                JSONObject body = new JSONObject();
                body.put("changes", changes);
                if (revision >= 0) body.put("base_revision", revision);
                body.put("op_id", UUID.randomUUID().toString());
                body.put("client_id", "android-notis");
                body.put("reason", "notis efter resan");
                ServerApi.request(c, "PATCH", "/api/trips/" + tripId, body);
                String text = ("business".equals(cls) ? "Tjänsteresa" : "Privatresa") + (customer != null ? " · " + customer : "");
                TripNotifier.done(c, tripId, text, true);
            } catch (ServerApi.HttpError e) {
                Log.w("KorjournalTrip", "Kunde inte spara: " + e);
                TripNotifier.done(c, tripId, e.code == 409 ? "Resan har ändrats – öppna den i appen"
                        : e.getMessage() + " – öppna resan i appen", false);
            } catch (Exception e) {
                Log.w("KorjournalTrip", "Kunde inte spara: " + e);
                TripNotifier.done(c, tripId, "Ingen kontakt med servern – öppna resan i appen", false);
            } finally {
                pending.finish();
            }
        }, "korjournal-trip-action").start();
    }
}
