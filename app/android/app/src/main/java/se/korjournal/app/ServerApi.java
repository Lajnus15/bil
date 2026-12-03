package se.korjournal.app;

import org.json.JSONObject;

import android.content.Context;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Enkla JSON-anrop till servern med appens inloggning (för arbete i bakgrunden, utan webbvyn). */
final class ServerApi {
    private ServerApi() { }

    static final class HttpError extends Exception {
        final int code;
        HttpError(int code, String msg) { super(msg); this.code = code; }
    }

    static JSONObject request(Context c, String method, String path, JSONObject body) throws Exception {
        String base = BeaconStore.serverUrl(c), token = BeaconStore.token(c);
        if (base == null || token == null) throw new HttpError(0, "Servern är inte kopplad");
        HttpURLConnection conn = (HttpURLConnection) new URL(base + path).openConnection();
        try {
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setRequestMethod(method);
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("User-Agent", "Korjournal-telefon");
            conn.setRequestProperty("Accept", "application/json");
            if (body != null) {
                byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setFixedLengthStreamingMode(data.length);
                try (OutputStream os = conn.getOutputStream()) { os.write(data); }
            }
            int code = conn.getResponseCode();
            if (code == 401) throw new HttpError(code, "Inloggningen mot servern har gått ut");
            if (code < 200 || code >= 300) throw new HttpError(code, "Servern svarade " + code);
            try (InputStream in = conn.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] b = new byte[8192];
                int n;
                while ((n = in.read(b)) > 0) out.write(b, 0, n);
                String s = new String(out.toByteArray(), StandardCharsets.UTF_8);
                return s.isEmpty() ? new JSONObject() : new JSONObject(s);
            }
        } finally {
            conn.disconnect();
        }
    }
}
