package se.korjournal.app;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPOutputStream;

/** Skickar telefonens GPS-punkter till servern (POST /api/phone/points). */
public final class PhoneUploader {
    private static final String TAG = "KorjournalDrive";
    private static final int BATCH = 3000;
    private static final int JOB_ID = 4711;

    private PhoneUploader() { }

    public static boolean configured(Context c) {
        return BeaconStore.serverUrl(c) != null && BeaconStore.token(c) != null;
    }

    /** Laddar upp allt som väntar. Sant om allt kom fram (eller inget väntade). */
    public static synchronized boolean upload(Context c) {
        if (!configured(c)) {
            if (DriveDb.get(c).pendingSessions() > 0) BeaconStore.setUploadResult(c, 0, "Servern är inte kopplad (Mer → Server)");
            return false;
        }
        DriveDb db = DriveDb.get(c);
        try {
            for (int round = 0; round < 200; round++) {
                JSONObject batch = db.batch(BATCH);
                if (batch == null) return true;
                batch.put("device_id", BeaconStore.deviceId(c));
                String label = BeaconStore.label(c);
                if (label != null) batch.put("label", label);
                JSONObject res = post(c, batch);
                Map<String, Long> acks = new HashMap<>();
                JSONObject a = res.optJSONObject("acks");
                if (a != null) {
                    for (Iterator<String> it = a.keys(); it.hasNext(); ) {
                        String k = it.next();
                        acks.put(k, a.getLong(k));
                    }
                }
                List<String> ended = new ArrayList<>();
                JSONArray ss = batch.getJSONArray("sessions");
                int sent = 0;
                for (int i = 0; i < ss.length(); i++) {
                    JSONObject s = ss.getJSONObject(i);
                    sent += s.getJSONArray("points").length();
                    if (s.optBoolean("end") && acks.containsKey(s.getString("key"))) ended.add(s.getString("key"));
                }
                db.ack(acks, ended);
                BeaconStore.setUploadResult(c, System.currentTimeMillis(), null);
                if (sent == 0 && ended.isEmpty()) return true;      // bara tomma, pågående sessioner
            }
            return true;
        } catch (Exception e) {
            Log.w(TAG, "Uppladdning misslyckades: " + e);
            BeaconStore.setUploadResult(c, 0, e.getMessage() != null ? e.getMessage() : e.toString());
            return false;
        }
    }

    private static JSONObject post(Context c, JSONObject body) throws Exception {
        URL url = new URL(BeaconStore.serverUrl(c) + "/api/phone/points");
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        try {
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(60000);
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Content-Encoding", "gzip");
            conn.setRequestProperty("Authorization", "Bearer " + BeaconStore.token(c));
            conn.setRequestProperty("User-Agent", "Korjournal-telefon");
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            try (GZIPOutputStream gz = new GZIPOutputStream(buf)) {
                gz.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            byte[] data = buf.toByteArray();
            conn.setFixedLengthStreamingMode(data.length);
            try (OutputStream os = conn.getOutputStream()) { os.write(data); }
            int code = conn.getResponseCode();
            if (code == 401) throw new Exception("Inloggningen mot servern har gått ut – logga in igen under Mer → Server");
            if (code != 200) throw new Exception("Servern svarade " + code);
            try (InputStream in = conn.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] b = new byte[8192];
                int n;
                while ((n = in.read(b)) > 0) out.write(b, 0, n);
                return new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            conn.disconnect();
        }
    }

    /** Försök igen när telefonen har nät (även om appen och tjänsten är stängda). */
    public static void scheduleRetry(Context c) {
        try {
            JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js == null) return;
            JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(c, UploadJob.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setBackoffCriteria(60_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
                    .setPersisted(false)
                    .build();
            js.schedule(job);
        } catch (Exception e) {
            Log.w(TAG, "Kunde inte schemalägga uppladdning: " + e);
        }
    }
}
