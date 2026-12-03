package se.korjournal.app;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.companion.AssociationInfo;
import android.companion.AssociationRequest;
import android.companion.BluetoothLeDeviceFilter;
import android.companion.CompanionDeviceManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentSender;
import android.content.pm.PackageManager;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Build;
import android.os.ParcelUuid;
import android.util.Base64;

import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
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
import java.util.UUID;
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

    // ------------------------------------------------------------------ anrop (Wi-Fi med pinning, annars Bluetooth)

    /** Efter ett misslyckat Wi-Fi-försök går anrop direkt via Bluetooth en stund (snabbare). */
    private volatile long wifiDownUntil = 0;
    /** Adressen som svarade senast (surfzonen eller Bluetooth-internetdelningens nät). */
    private volatile String lastGoodHost = null;

    @PluginMethod
    public void request(PluginCall call) {
        final String path = call.getString("path", "/");
        final String method = call.getString("method", "GET");
        final String caPem = call.getString("caPem");
        final String body = call.getString("body");
        final String bodyBase64 = call.getString("bodyBase64");
        final boolean binary = Boolean.TRUE.equals(call.getBoolean("binary", false));
        final int timeoutMs = call.getInt("timeoutMs", 15000);
        final String transport = call.getString("transport", "auto");
        final JSObject headers = call.getObject("headers", new JSObject());
        // Servern (huvudlagret): hel adress och vanliga certifikat (t.ex. Tailscale Funnel), ingen Bluetooth.
        final String fixedUrl = call.getString("url");
        if (fixedUrl != null && Boolean.TRUE.equals(call.getBoolean("systemTrust", false))) {
            executor.execute(() -> {
                try {
                    String base = fixedUrl.replaceAll("/+$", "");
                    JSObject ret = https(base + path, method, null, headers, body, bodyBase64, binary, timeoutMs, 6000);
                    ret.put("transport", "server");
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject("Ingen kontakt med servern: " + e.getMessage(), "NETWORK");
                }
            });
            return;
        }
        final boolean bleReady = BleStore.isConfigured(getContext()) && BleClient.isEnabled(getContext())
                && bodyBase64 == null;
        final int port = call.getInt("port", 443);
        final java.util.List<String> extra = new java.util.ArrayList<>();
        JSArray hostsArr = call.getArray("hosts");
        if (hostsArr != null) {
            for (int i = 0; i < hostsArr.length(); i++) {
                String h = hostsArr.optString(i, null);
                if (h != null) extra.add(h);
            }
        }
        final java.util.List<String> hosts = HostList.order(call.getString("host"), extra, lastGoodHost);
        if ((hosts.isEmpty() || caPem == null) && !bleReady) {
            call.reject("Bilenheten är inte parkopplad", "NOT_PAIRED");
            return;
        }

        executor.execute(() -> {
            boolean tryWifi = !"ble".equals(transport) && !hosts.isEmpty() && caPem != null
                    && (!bleReady || "wifi".equals(transport) || System.currentTimeMillis() > wifiDownUntil);
            String wifiError = null;
            if (tryWifi) {
                // Surfzonen och Bluetooth-internetdelningens nät: prova varje känd adress kort.
                int connectMs = bleReady && !"wifi".equals(transport) ? (hosts.size() > 1 ? 1500 : 2500) : 6000;
                boolean certProblem = false;
                for (String host : hosts) {
                    try {
                        JSObject ret = https(urlFor(host, port) + path, method, caPem, headers, body, bodyBase64, binary,
                                timeoutMs, connectMs);
                        ret.put("transport", "wifi");
                        ret.put("host", host);
                        wifiDownUntil = 0;
                        lastGoodHost = host;
                        call.resolve(ret);
                        return;
                    } catch (SSLHandshakeException e) {
                        // En gammal adress kan i dag tillhöra en annan enhet – prova nästa.
                        certProblem = true;
                        wifiError = "certifikat";
                    } catch (Exception e) {
                        wifiError = e.getMessage();
                    }
                }
                if (certProblem && !bleReady) {
                    call.reject("Bilenhetens certifikat stämmer inte med den parkopplade enheten", "CERT_MISMATCH");
                    return;
                }
                wifiDownUntil = System.currentTimeMillis() + 60_000;
            }
            if (bleReady && !"wifi".equals(transport)) {
                try {
                    org.json.JSONObject h = new org.json.JSONObject(headers.toString());
                    BleTransport.Result r = BleTransport.request(getContext(), method, path, h, body, binary,
                            Math.max(timeoutMs, 30000));
                    JSObject ret = new JSObject();
                    ret.put("status", r.status);
                    ret.put("contentType", r.contentType);
                    ret.put("contentDisposition", r.contentDisposition);
                    if (r.base64 != null) ret.put("base64", r.base64);
                    else ret.put("text", r.text);
                    ret.put("transport", "ble");
                    call.resolve(ret);
                    return;
                } catch (Exception e) {
                    call.reject("Ingen kontakt med bilenheten (Wi-Fi: " + wifiError + ", Bluetooth: " + e.getMessage() + ")", "NETWORK");
                    return;
                }
            }
            call.reject("Ingen kontakt med bilenheten: " + wifiError, "NETWORK");
        });
    }

    static JSObject https(String url, String method, String caPem, JSObject headers, String body, String bodyBase64,
                           boolean binary, int timeoutMs, int connectTimeoutMs) throws Exception {
        HttpsURLConnection conn = null;
        try {
            conn = (HttpsURLConnection) new URL(url).openConnection();
            if (caPem != null) {
                conn.setSSLSocketFactory(pinnedContext(caPem).getSocketFactory());
                conn.setHostnameVerifier((h, s) -> true);   // ersatt av CA-pinning
            }   // annars: telefonens vanliga certifikatkontroll (servern)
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

    // ------------------------------------------------------------------ Bluetooth: inställningar och status

    @PluginMethod
    public void setBle(PluginCall call) {
        String clientId = call.getString("clientId");
        String key = call.getString("key");
        if (clientId == null || key == null) { call.reject("clientId och key krävs", "BAD_ARGS"); return; }
        BleStore.setCredentials(getContext(), clientId, key);
        String token = call.getString("token");
        if (token != null) BleStore.setToken(getContext(), token);
        call.resolve();
    }

    @PluginMethod
    public void setToken(PluginCall call) {
        BleStore.setToken(getContext(), call.getString("token"));
        call.resolve();
    }

    @PluginMethod
    public void clearBle(PluginCall call) {
        BleClient.get(getContext()).close();
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                CompanionDeviceManager cdm = getContext().getSystemService(CompanionDeviceManager.class);
                for (AssociationInfo a : cdm.getMyAssociations()) {
                    // Beaconen i bilen (telefonen som loggare) ska vara kvar.
                    String mac = a.getDeviceMacAddress() != null ? a.getDeviceMacAddress().toString() : null;
                    if (!BeaconStore.isBeacon(getContext(), mac)) cdm.disassociate(a.getId());
                }
            } catch (Exception ignored) { }
        }
        BleStore.clear(getContext());
        call.resolve();
    }

    @PluginMethod
    public void setBackgroundSync(PluginCall call) {
        BleStore.setBgEnabled(getContext(), Boolean.TRUE.equals(call.getBoolean("enabled", true)));
        call.resolve();
    }

    @PluginMethod
    public void setNotifyNewTrips(PluginCall call) {
        BleStore.setNotifyNewTrips(getContext(), Boolean.TRUE.equals(call.getBoolean("enabled", true)));
        call.resolve();
    }

    @PluginMethod
    public void bleStatus(PluginCall call) {
        Context c = getContext();
        JSObject ret = new JSObject();
        ret.put("supported", BleClient.isSupported(c));
        ret.put("enabled", BleClient.isEnabled(c));
        ret.put("configured", BleStore.isConfigured(c));
        ret.put("address", BleStore.address(c));
        ret.put("backgroundSupported", Build.VERSION.SDK_INT >= 31);
        ret.put("associated", isAssociated());
        ret.put("backgroundEnabled", BleStore.bgEnabled(c));
        ret.put("notifyNewTrips", BleStore.notifyNewTrips(c));
        ret.put("lastBackgroundSync", BleStore.lastBgSync(c));
        ret.put("lastBackgroundResult", BleStore.lastBgResult(c));
        ret.put("permissions", hasBlePermissions());
        ret.put("notifications", Build.VERSION.SDK_INT < 33
                || ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED);
        call.resolve(ret);
    }

    /** Testar Bluetooth-förbindelsen med ett anrop till /api/health. */
    @PluginMethod
    public void bleTest(PluginCall call) {
        executor.execute(() -> {
            long t0 = System.currentTimeMillis();
            try {
                BleTransport.Result r = BleTransport.request(getContext(), "GET", "/api/health", null, null, false, 20000);
                JSObject ret = new JSObject();
                ret.put("status", r.status);
                ret.put("ms", System.currentTimeMillis() - t0);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Bluetooth: " + e.getMessage(), "NETWORK");
            }
        });
    }

    // ------------------------------------------------------------------ behörigheter

    private ActivityResultLauncher<String[]> permissionLauncher;
    private PluginCall permissionCall;
    private ActivityResultLauncher<IntentSenderRequest> associateLauncher;
    private PluginCall associateCall;

    @Override
    public void load() {
        permissionLauncher = getBridge().registerForActivityResult(
                new ActivityResultContracts.RequestMultiplePermissions(), result -> {
                    PluginCall c = permissionCall;
                    permissionCall = null;
                    if (c == null) return;
                    JSObject ret = new JSObject();
                    ret.put("bluetooth", hasBlePermissions());
                    ret.put("notifications", Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(getContext(),
                            Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED);
                    c.resolve(ret);
                });
        associateLauncher = getBridge().registerForActivityResult(
                new ActivityResultContracts.StartIntentSenderForResult(), this::onAssociateResult);
    }

    private String[] blePermissions() {
        if (Build.VERSION.SDK_INT >= 31) {
            return new String[] { Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT };
        }
        return new String[] { Manifest.permission.ACCESS_FINE_LOCATION };
    }

    private boolean hasBlePermissions() {
        for (String p : blePermissions()) {
            if (ContextCompat.checkSelfPermission(getContext(), p) != PackageManager.PERMISSION_GRANTED) return false;
        }
        return true;
    }

    @PluginMethod
    public void requestBlePermissions(PluginCall call) {
        java.util.List<String> perms = new java.util.ArrayList<>(java.util.Arrays.asList(blePermissions()));
        if (Build.VERSION.SDK_INT >= 33) perms.add(Manifest.permission.POST_NOTIFICATIONS);
        permissionCall = call;
        permissionLauncher.launch(perms.toArray(new String[0]));
    }

    // ------------------------------------------------------------------ koppling till bilen (CompanionDeviceManager)

    private boolean isAssociated() {
        if (Build.VERSION.SDK_INT < 26) return false;
        try {
            CompanionDeviceManager cdm = (CompanionDeviceManager) getContext().getSystemService(Context.COMPANION_DEVICE_SERVICE);
            if (cdm == null) return false;
            if (Build.VERSION.SDK_INT >= 33) {
                for (AssociationInfo a : cdm.getMyAssociations()) {
                    String mac = a.getDeviceMacAddress() != null ? a.getDeviceMacAddress().toString() : null;
                    if (!BeaconStore.isBeacon(getContext(), mac)) return true;
                }
                return false;
            }
            @SuppressWarnings("deprecation") java.util.List<String> a = cdm.getAssociations();
            for (String mac : a) if (!BeaconStore.isBeacon(getContext(), mac)) return true;
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    /** Visar Androids dialog "Låt Körjournal hantera bilenheten?" och startar bevakning av närvaro. */
    @PluginMethod
    public void associate(PluginCall call) {
        if (Build.VERSION.SDK_INT < 26) { call.reject("Kräver Android 8 eller senare", "UNSUPPORTED"); return; }
        CompanionDeviceManager cdm = (CompanionDeviceManager) getContext().getSystemService(Context.COMPANION_DEVICE_SERVICE);
        if (cdm == null) { call.reject("Funktionen saknas i telefonen", "UNSUPPORTED"); return; }
        ScanFilter sf = new ScanFilter.Builder().setServiceUuid(new ParcelUuid(UUID.fromString(BleCodec.SERVICE_UUID))).build();
        BluetoothLeDeviceFilter filter = new BluetoothLeDeviceFilter.Builder().setScanFilter(sf).build();
        AssociationRequest req = new AssociationRequest.Builder().addDeviceFilter(filter).setSingleDevice(true).build();
        associateCall = call;
        CompanionDeviceManager.Callback cb = new CompanionDeviceManager.Callback() {
            @Override
            @SuppressWarnings("deprecation")
            public void onDeviceFound(IntentSender sender) { launchChooser(sender); }

            @Override
            public void onAssociationPending(IntentSender sender) { launchChooser(sender); }

            @Override
            public void onAssociationCreated(AssociationInfo info) {
                if (info.getDeviceMacAddress() != null) finishAssociation(info.getDeviceMacAddress().toString().toUpperCase());
            }

            @Override
            public void onFailure(CharSequence error) {
                PluginCall c = associateCall;
                associateCall = null;
                if (c != null) c.reject("Hittade inte bilenheten via Bluetooth: " + error, "NOT_FOUND");
            }
        };
        try {
            cdm.associate(req, cb, null);
        } catch (Exception e) {
            associateCall = null;
            call.reject("Kunde inte starta kopplingen: " + e.getMessage(), "ERROR");
        }
    }

    private void launchChooser(IntentSender sender) {
        getActivity().runOnUiThread(() -> associateLauncher.launch(new IntentSenderRequest.Builder(sender).build()));
    }

    @SuppressWarnings("deprecation")
    private void onAssociateResult(ActivityResult result) {
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            PluginCall c = associateCall;
            associateCall = null;
            if (c != null) c.reject("Avbrutet", "CANCELLED");
            return;
        }
        Intent data = result.getData();
        String address = null;
        if (Build.VERSION.SDK_INT >= 33) {
            AssociationInfo info = data.getParcelableExtra(CompanionDeviceManager.EXTRA_ASSOCIATION, AssociationInfo.class);
            if (info != null && info.getDeviceMacAddress() != null) address = info.getDeviceMacAddress().toString().toUpperCase();
        }
        if (address == null) {
            Object dev = data.getParcelableExtra(CompanionDeviceManager.EXTRA_DEVICE);
            if (dev instanceof ScanResult) address = ((ScanResult) dev).getDevice().getAddress();
            else if (dev instanceof BluetoothDevice) address = ((BluetoothDevice) dev).getAddress();
        }
        if (address == null) {
            PluginCall c = associateCall;
            associateCall = null;
            if (c != null) c.reject("Ingen enhet valdes", "CANCELLED");
            return;
        }
        finishAssociation(address);
    }

    @SuppressWarnings("deprecation")
    private void finishAssociation(String address) {
        PluginCall c = associateCall;
        associateCall = null;
        BleStore.setAddress(getContext(), address);
        boolean observing = false;
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                CompanionDeviceManager cdm = (CompanionDeviceManager) getContext().getSystemService(Context.COMPANION_DEVICE_SERVICE);
                cdm.startObservingDevicePresence(address);
                observing = true;
            } catch (Exception e) {
                // Bakgrundssynk blir inte tillgänglig, men Bluetooth fungerar när appen är öppen.
            }
        }
        if (c != null) {
            JSObject ret = new JSObject();
            ret.put("address", address);
            ret.put("background", observing);
            c.resolve(ret);
        }
    }

    // ------------------------------------------------------------------ inkorg från bakgrundssynk

    @PluginMethod
    public void takeInbox(PluginCall call) {
        executor.execute(() -> {
            JSArray items = new JSArray();
            for (String s : BackgroundSync.takeInbox(getContext())) items.put(s);
            JSObject ret = new JSObject();
            ret.put("items", items);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void setCursors(PluginCall call) {
        String since = call.getString("since");
        Integer audit = call.getInt("auditAfter", 0);
        BleStore.advanceCursors(getContext(), since, audit == null ? 0 : audit);
        call.resolve();
    }

    /** Adresser och certifikat för bakgrundssynken (HTTPS före Bluetooth LE). */
    @PluginMethod
    public void setNetHosts(PluginCall call) {
        JSArray arr = call.getArray("hosts");
        StringBuilder csv = new StringBuilder();
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                String h = arr.optString(i, "");
                if (!h.isEmpty() && !h.contains(",")) csv.append(csv.length() > 0 ? "," : "").append(h);
            }
        }
        BleStore.setNet(getContext(), csv.toString(), call.getInt("port", 443), call.getString("caPem"));
        call.resolve();
    }

    /** Öppnar en sida i telefonens inställningar: "bluetooth" eller "tether" (internetdelning). */
    @PluginMethod
    public void openSettings(PluginCall call) {
        String page = call.getString("page", "bluetooth");
        java.util.List<Intent> tries = new java.util.ArrayList<>();
        if ("tether".equals(page)) {
            tries.add(new Intent().setClassName("com.android.settings", "com.android.settings.TetherSettings"));
            tries.add(new Intent().setClassName("com.android.settings", "com.android.settings.Settings$TetherSettingsActivity"));
            tries.add(new Intent(android.provider.Settings.ACTION_WIRELESS_SETTINGS));
        }
        tries.add(new Intent(android.provider.Settings.ACTION_BLUETOOTH_SETTINGS));
        tries.add(new Intent(android.provider.Settings.ACTION_SETTINGS));
        for (Intent i : tries) {
            try {
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                JSObject ret = new JSObject();
                ret.put("opened", i.getComponent() != null ? i.getComponent().getClassName() : i.getAction());
                call.resolve(ret);
                return;
            } catch (Exception ignored) {
                // nästa alternativ
            }
        }
        call.reject("Kunde inte öppna inställningarna");
    }

    @PluginMethod
    public void takeLaunchRoute(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("route", MainActivity.pendingRoute);
        MainActivity.pendingRoute = null;
        call.resolve(ret);
    }

    // ------------------------------------------------------------------ hjälpare

    private static String baseUrl(PluginCall call) {
        String host = call.getString("host");
        if (host == null || host.isEmpty()) return null;
        return urlFor(host, call.getInt("port", 443));
    }

    static String urlFor(String host, int port) {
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
