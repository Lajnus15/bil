package se.korjournal.app;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.Iterator;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLHandshakeException;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;

/**
 * Kommunikation med Körjournalens bilenhet (Raspberry Pi) i det lokala nätet.
 *
 * Pi:n har ett eget, lokalt certifikat. I stället för att användaren ska installera ett
 * CA-certifikat i Android "parkopplas" appen med bilenheten: första gången hämtas Pi:ns
 * CA-certifikat och sparas av appen. Därefter godtas bara anslutningar vars certifikatkedja
 * slutar i just den CA:n (certifikatpinning). Värdnamnet kontrolleras inte, eftersom Pi:ns
 * IP-adress i telefonens surfzon varierar – pinningen ger motsvarande skydd.
 */
@CapacitorPlugin(name = "Pi")
public class PiPlugin extends Plugin {

    private static final String SERVICE_TYPE = "_korjournal._tcp";
    private final ExecutorService executor = Executors.newFixedThreadPool(4);

    // ------------------------------------------------------------------ sök bilenheten (mDNS)

    @PluginMethod
    public void discover(PluginCall call) {
        final int timeoutMs = call.getInt("timeoutMs", 6000);
        executor.execute(() -> {
            JSObject found = discoverNsd(timeoutMs);
            if (found == null) found = resolveFallback("korjournal.local", 443);
            if (found == null) found = resolveFallback("10.42.0.1", 443);
            JSObject ret = new JSObject();
            if (found != null) {
                ret.put("found", true);
                ret.put("host", found.getString("host"));
                ret.put("port", found.getInteger("port"));
                ret.put("source", found.getString("source"));
            } else {
                ret.put("found", false);
            }
            call.resolve(ret);
        });
    }

    private JSObject discoverNsd(int timeoutMs) {
        final NsdManager nsd = (NsdManager) getContext().getSystemService(Context.NSD_SERVICE);
        if (nsd == null) return null;
        final CountDownLatch done = new CountDownLatch(1);
        final AtomicReference<JSObject> result = new AtomicReference<>(null);

        final NsdManager.DiscoveryListener listener = new NsdManager.DiscoveryListener() {
            @Override public void onStartDiscoveryFailed(String t, int code) { done.countDown(); }
            @Override public void onStopDiscoveryFailed(String t, int code) { }
            @Override public void onDiscoveryStarted(String t) { }
            @Override public void onDiscoveryStopped(String t) { }
            @Override public void onServiceLost(NsdServiceInfo info) { }

            @Override
            @SuppressWarnings("deprecation")
            public void onServiceFound(NsdServiceInfo info) {
                if (result.get() != null) return;
                nsd.resolveService(info, new NsdManager.ResolveListener() {
                    @Override public void onResolveFailed(NsdServiceInfo i, int code) { }

                    @Override
                    public void onServiceResolved(NsdServiceInfo i) {
                        InetAddress addr = i.getHost();
                        if (addr == null || result.get() != null) return;
                        JSObject o = new JSObject();
                        o.put("host", addr.getHostAddress());
                        o.put("port", i.getPort());
                        o.put("source", "mdns");
                        result.set(o);
                        done.countDown();
                    }
                });
            }
        };
        try {
            nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener);
            done.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
            // faller tillbaka på fasta adresser
        } finally {
            try { nsd.stopServiceDiscovery(listener); } catch (Exception ignored) { }
        }
        return result.get();
    }

    private JSObject resolveFallback(String host, int port) {
        try {
            InetAddress addr = InetAddress.getByName(host);
            // Snabb kontroll att något svarar på porten.
            java.net.Socket s = new java.net.Socket();
            s.connect(new java.net.InetSocketAddress(addr, port), 1500);
            s.close();
            JSObject o = new JSObject();
            o.put("host", addr.getHostAddress());
            o.put("port", port);
            o.put("source", host);
            return o;
        } catch (Exception e) {
            return null;
        }
    }

    // ------------------------------------------------------------------ parkoppling

    /** Hämtar bilenhetens CA-certifikat (utan förtroendekontroll – endast vid parkoppling). */
    @PluginMethod
    public void fetchCa(PluginCall call) {
        final String base = baseUrl(call);
        if (base == null) { call.reject("Adress saknas", "BAD_ARGS"); return; }
        executor.execute(() -> {
            HttpsURLConnection conn = null;
            try {
                SSLContext ctx = SSLContext.getInstance("TLS");
                ctx.init(null, new TrustManager[] { new AcceptAllTrustManager() }, null);
                conn = (HttpsURLConnection) new URL(base + "/api/ca.crt").openConnection();
                conn.setSSLSocketFactory(ctx.getSocketFactory());
                conn.setHostnameVerifier((h, s) -> true);
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(8000);
                int code = conn.getResponseCode();
                if (code != 200) { call.reject("Bilenheten svarade " + code, "HTTP_" + code); return; }
                byte[] pemBytes = readAll(conn.getInputStream());
                Certificate[] peer = conn.getServerCertificates();
                X509Certificate ca = parseCert(pemBytes);
                // CA:n måste faktiskt ha signerat certifikatet som servern visar.
                if (peer.length == 0) throw new IOException("inget servercertifikat");
                peer[0].verify(ca.getPublicKey());
                JSObject ret = new JSObject();
                ret.put("pem", new String(pemBytes, StandardCharsets.US_ASCII));
                ret.put("fingerprint", sha256Hex(ca.getEncoded()));
                ret.put("subject", ca.getSubjectX500Principal().getName());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Kunde inte hämta bilenhetens certifikat: " + e.getMessage(), "NETWORK");
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    // ------------------------------------------------------------------ anrop med pinning

    @PluginMethod
    public void request(PluginCall call) {
        final String base = baseUrl(call);
        final String path = call.getString("path", "/");
        final String method = call.getString("method", "GET");
        final String caPem = call.getString("caPem");
        final String body = call.getString("body");
        final boolean binary = Boolean.TRUE.equals(call.getBoolean("binary", false));
        final int timeoutMs = call.getInt("timeoutMs", 15000);
        final JSObject headers = call.getObject("headers", new JSObject());
        if (base == null || caPem == null) { call.reject("Bilenheten är inte parkopplad", "NOT_PAIRED"); return; }

        executor.execute(() -> {
            HttpsURLConnection conn = null;
            try {
                conn = (HttpsURLConnection) new URL(base + path).openConnection();
                conn.setSSLSocketFactory(pinnedContext(caPem).getSocketFactory());
                conn.setHostnameVerifier((h, s) -> true);   // ersatt av CA-pinning
                conn.setConnectTimeout(Math.min(timeoutMs, 6000));
                conn.setReadTimeout(timeoutMs);
                conn.setRequestMethod(method);
                conn.setUseCaches(false);
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    conn.setRequestProperty(k, headers.getString(k));
                }
                if (body != null && !method.equals("GET")) {
                    conn.setDoOutput(true);
                    byte[] b = body.getBytes(StandardCharsets.UTF_8);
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
                call.resolve(ret);
            } catch (SSLHandshakeException e) {
                call.reject("Bilenhetens certifikat stämmer inte med den parkopplade enheten", "CERT_MISMATCH");
            } catch (Exception e) {
                call.reject("Ingen kontakt med bilenheten: " + e.getMessage(), "NETWORK");
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    // ------------------------------------------------------------------ hjälpare

    private static String baseUrl(PluginCall call) {
        String host = call.getString("host");
        if (host == null || host.isEmpty()) return null;
        int port = call.getInt("port", 443);
        String h = host.contains(":") && !host.startsWith("[") ? "[" + host + "]" : host;   // IPv6
        return "https://" + h + (port == 443 ? "" : ":" + port);
    }

    private static SSLContext pinnedContext(String caPem) throws Exception {
        X509Certificate ca = parseCert(caPem.getBytes(StandardCharsets.US_ASCII));
        KeyStore ks = KeyStore.getInstance(KeyStore.getDefaultType());
        ks.load(null, null);
        ks.setCertificateEntry("korjournal-ca", ca);
        TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        tmf.init(ks);
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, tmf.getTrustManagers(), null);
        return ctx;
    }

    private static X509Certificate parseCert(byte[] pemOrDer) throws Exception {
        CertificateFactory cf = CertificateFactory.getInstance("X.509");
        return (X509Certificate) cf.generateCertificate(new ByteArrayInputStream(pemOrDer));
    }

    private static String sha256Hex(byte[] data) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder sb = new StringBuilder();
        for (byte b : d) sb.append(String.format("%02X", b));
        return sb.toString();
    }

    private static byte[] readAll(InputStream in) throws IOException {
        try (InputStream is = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    /** Används ENDAST i fetchCa vid parkoppling; certifikatet visas för användaren som godkänner det. */
    private static final class AcceptAllTrustManager implements X509TrustManager {
        @Override public void checkClientTrusted(X509Certificate[] chain, String authType) { }
        @Override public void checkServerTrusted(X509Certificate[] chain, String authType) { }
        @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
