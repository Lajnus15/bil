package se.korjournal.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Uppdateringar via GitHub Releases (repot är publikt):
 * - check():         jämför installerad version med version.json
 * - install():       laddar ner nya APK:n, kontrollerar SHA-256 och startar Androids installation
 * - fetchPiBundle(): hämtar bilenhetens versionspaket så att appen kan skicka det till Pi:n
 */
@CapacitorPlugin(name = "Updater")
public class UpdaterPlugin extends Plugin {
    static final String MANIFEST_URL = "https://github.com/Lajnus15/bil/releases/download/android-latest/version.json";
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void current(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("versionName", versionName());
        ret.put("versionCode", versionCode());
        call.resolve(ret);
    }

    @PluginMethod
    public void check(PluginCall call) {
        final String url = call.getString("url", MANIFEST_URL);
        executor.execute(() -> {
            try {
                JSONObject m = new JSONObject(new String(get(url, 15000), StandardCharsets.UTF_8));
                long latestCode = m.optLong("versionCode", 0);
                JSObject ret = new JSObject();
                ret.put("currentName", versionName());
                ret.put("currentCode", versionCode());
                ret.put("latestName", m.optString("version"));
                ret.put("latestCode", latestCode);
                ret.put("updateAvailable", latestCode > versionCode());
                ret.put("notes", m.optString("notes", ""));
                ret.put("pi", m.optJSONObject("pi") != null ? JSObject.fromJSONObject(m.getJSONObject("pi")) : null);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Kunde inte kontrollera uppdateringar (kräver mobildata): " + e.getMessage(), "NETWORK");
            }
        });
    }

    @PluginMethod
    public void install(PluginCall call) {
        final String url = call.getString("url", MANIFEST_URL);
        executor.execute(() -> {
            try {
                Context c = getContext();
                if (Build.VERSION.SDK_INT >= 26 && !c.getPackageManager().canRequestPackageInstalls()) {
                    Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + c.getPackageName()));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    c.startActivity(i);
                    JSObject ret = new JSObject();
                    ret.put("needsPermission", true);
                    call.resolve(ret);
                    return;
                }
                JSONObject m = new JSONObject(new String(get(url, 15000), StandardCharsets.UTF_8));
                JSONObject apk = m.getJSONObject("apk");
                File dir = new File(c.getCacheDir(), "updates");
                if (!dir.exists()) dir.mkdirs();
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
                    f.delete();
                File file = new File(dir, "korjournal-" + m.optLong("versionCode") + ".apk");
                download(apk.getString("url"), file);
                if (!sha256(file).equalsIgnoreCase(apk.getString("sha256"))) {
                    //noinspection ResultOfMethodCallIgnored
                    file.delete();
                    call.reject("Nedladdningen blev fel (kontrollsumman stämmer inte). Försök igen.", "CHECKSUM");
                    return;
                }
                Uri uri = FileProvider.getUriForFile(c, c.getPackageName() + ".fileprovider", file);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                c.startActivity(i);
                JSObject ret = new JSObject();
                ret.put("started", true);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Kunde inte uppdatera appen: " + e.getMessage(), "ERROR");
            }
        });
    }

    /** Hämtar bilenhetens versionspaket (base64) för uppladdning till Pi:n när den saknar internet. */
    @PluginMethod
    public void fetchPiBundle(PluginCall call) {
        final String url = call.getString("url", MANIFEST_URL);
        executor.execute(() -> {
            try {
                JSONObject m = new JSONObject(new String(get(url, 15000), StandardCharsets.UTF_8));
                JSONObject pi = m.getJSONObject("pi");
                byte[] data = get(pi.getString("url"), 60000);
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                String sha = hex(md.digest(data));
                if (!sha.equalsIgnoreCase(pi.getString("sha256"))) {
                    call.reject("Paketet blev fel vid nedladdning", "CHECKSUM");
                    return;
                }
                JSObject ret = new JSObject();
                ret.put("version", m.optString("version"));
                ret.put("sha256", sha);
                ret.put("base64", Base64.encodeToString(data, Base64.NO_WRAP));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Kunde inte hämta bilenhetens uppdatering: " + e.getMessage(), "NETWORK");
            }
        });
    }

    // ------------------------------------------------------------------ hjälpare

    private String versionName() {
        try {
            return info().versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    @SuppressWarnings("deprecation")
    private long versionCode() {
        try {
            PackageInfo pi = info();
            return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    private PackageInfo info() throws Exception {
        Context c = getContext();
        return c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
    }

    private static HttpURLConnection open(String url, int timeoutMs) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(timeoutMs);
        conn.setInstanceFollowRedirects(true);
        conn.setRequestProperty("User-Agent", "Korjournal-app");
        conn.setRequestProperty("Cache-Control", "no-cache");
        int code = conn.getResponseCode();
        if (code >= 300 && code < 400) {   // https → https på annan värd följs inte alltid automatiskt
            String loc = conn.getHeaderField("Location");
            conn.disconnect();
            return open(loc, timeoutMs);
        }
        if (code != 200) throw new IllegalStateException("HTTP " + code);
        return conn;
    }

    private static byte[] get(String url, int timeoutMs) throws Exception {
        HttpURLConnection conn = open(url, timeoutMs);
        try (InputStream in = conn.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        } finally {
            conn.disconnect();
        }
    }

    private void download(String url, File dest) throws Exception {
        HttpURLConnection conn = open(url, 120000);
        long total = conn.getContentLengthLong();
        try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(dest)) {
            byte[] buf = new byte[65536];
            long done = 0;
            int lastPct = -1;
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                done += n;
                if (total > 0) {
                    int pct = (int) (done * 100 / total);
                    if (pct != lastPct) {
                        lastPct = pct;
                        JSObject ev = new JSObject();
                        ev.put("percent", pct);
                        notifyListeners("downloadProgress", ev);
                    }
                }
            }
        } finally {
            conn.disconnect();
        }
    }

    private static String sha256(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new java.io.FileInputStream(f)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        }
        return hex(md.digest());
    }

    private static String hex(byte[] d) {
        StringBuilder sb = new StringBuilder();
        for (byte b : d) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
