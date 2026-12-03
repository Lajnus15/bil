package se.korjournal.app;

import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Anrop till servern från appen. Görs i Java i stället för i webbvyn, så att det inte behövs CORS
 * på servern och så att stora svar (rapporter, säkerhetskopior) kan hämtas binärt.
 * Telefonens vanliga certifikatkontroll gäller.
 */
@CapacitorPlugin(name = "Net")
public class NetPlugin extends Plugin {

    private final ExecutorService executor = Executors.newFixedThreadPool(4);

    @PluginMethod
    public void request(PluginCall call) {
        final String base = call.getString("url");
        if (base == null || base.isEmpty()) {
            call.reject("Ingen serveradress", "NO_SERVER");
            return;
        }
        final String path = call.getString("path", "/");
        final String method = call.getString("method", "GET");
        final String body = call.getString("body");
        final String bodyBase64 = call.getString("bodyBase64");
        final boolean binary = Boolean.TRUE.equals(call.getBoolean("binary", false));
        final int timeoutMs = call.getInt("timeoutMs", 15000);
        final JSObject headers = call.getObject("headers", new JSObject());
        executor.execute(() -> {
            try {
                call.resolve(http(base.replaceAll("/+$", "") + path, method, headers, body, bodyBase64, binary,
                        timeoutMs, 6000));
            } catch (Exception e) {
                call.reject("Ingen kontakt med servern: " + e.getMessage(), "NETWORK");
            }
        });
    }

    /** Sida att öppna när appen startats från en notis. */
    @PluginMethod
    public void takeLaunchRoute(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("route", MainActivity.pendingRoute);
        MainActivity.pendingRoute = null;
        call.resolve(ret);
    }

    static JSObject http(String url, String method, JSObject headers, String body, String bodyBase64,
                         boolean binary, int timeoutMs, int connectTimeoutMs) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestMethod(method);
            conn.setUseCaches(false);
            Iterator<String> keys = headers.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                conn.setRequestProperty(k, headers.getString(k));
            }
            byte[] b = bodyBase64 != null ? Base64.decode(bodyBase64, Base64.DEFAULT)
                    : body != null ? body.getBytes(StandardCharsets.UTF_8) : null;
            if (b != null && !method.equals("GET")) {
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(b.length);
                try (OutputStream os = conn.getOutputStream()) { os.write(b); }
            }
            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            byte[] data = in != null ? readAll(in) : new byte[0];
            JSObject ret = new JSObject();
            ret.put("status", status);
            ret.put("contentType", conn.getContentType());
            ret.put("contentDisposition", conn.getHeaderField("Content-Disposition"));
            if (binary && status < 400) ret.put("base64", Base64.encodeToString(data, Base64.NO_WRAP));
            else ret.put("text", new String(data, StandardCharsets.UTF_8));
            return ret;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static byte[] readAll(InputStream in) throws IOException {
        try (InputStream is = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
