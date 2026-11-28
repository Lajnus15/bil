package se.korjournal.app;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.os.Build;
import android.os.ParcelUuid;
import android.util.Log;

import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Bluetooth LE-anslutning till bilenheten. Skickar krypterade kuvert (se BleCodec) uppdelade i
 * ramar till REQ-egenskapen och tar emot svar som notiser på RESP-egenskapen.
 *
 * Alla metoder blockerar och får INTE anropas på huvudtråden.
 */
@SuppressLint("MissingPermission")
public final class BleClient {
    private static final String TAG = "KorjournalBle";
    private static final UUID SERVICE = UUID.fromString(BleCodec.SERVICE_UUID);
    private static final UUID REQ = UUID.fromString(BleCodec.REQ_UUID);
    private static final UUID RESP = UUID.fromString(BleCodec.RESP_UUID);
    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final long IDLE_DISCONNECT_MS = 45_000;

    private static BleClient instance;

    public static synchronized BleClient get(Context c) {
        if (instance == null) instance = new BleClient(c.getApplicationContext());
        return instance;
    }

    private final Context ctx;
    private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor();
    private final Map<Integer, CompletableFuture<byte[]>> pending = new ConcurrentHashMap<>();
    private final AtomicInteger nextId = new AtomicInteger(1);
    private final BleCodec.Reassembler reassembler = new BleCodec.Reassembler();

    private volatile BluetoothGatt gatt;
    private volatile BluetoothGattCharacteristic reqChar;
    private volatile boolean ready;
    private volatile int mtu = 23;
    private volatile CountDownLatch connectLatch, servicesLatch, mtuLatch, descriptorLatch, writeLatch;
    private volatile int lastStatus;
    private ScheduledFuture<?> idleTask;

    private BleClient(Context ctx) { this.ctx = ctx; }

    public static boolean isSupported(Context c) {
        BluetoothManager m = (BluetoothManager) c.getSystemService(Context.BLUETOOTH_SERVICE);
        return m != null && m.getAdapter() != null && c.getPackageManager().hasSystemFeature("android.hardware.bluetooth_le");
    }

    public static boolean isEnabled(Context c) {
        BluetoothManager m = (BluetoothManager) c.getSystemService(Context.BLUETOOTH_SERVICE);
        return m != null && m.getAdapter() != null && m.getAdapter().isEnabled();
    }

    /** Skickar ett kuvert och väntar på svarskuvertet. */
    public synchronized byte[] exchange(byte[] envelope, long timeoutMs) throws Exception {
        cancelIdle();
        try {
            ensureConnected();
            int msgId = nextId.getAndIncrement() & 0xFFFF;
            CompletableFuture<byte[]> f = new CompletableFuture<>();
            pending.put(msgId, f);
            try {
                for (byte[] frame : BleCodec.split(msgId, envelope, Math.max(20, mtu - 3))) writeFrame(frame);
                return f.get(timeoutMs, TimeUnit.MILLISECONDS);
            } finally {
                pending.remove(msgId);
            }
        } catch (Exception e) {
            Log.w(TAG, "Bluetooth-anrop misslyckades: " + e);
            close();
            throw e;
        } finally {
            scheduleIdle();
        }
    }

    /** Söker efter bilenheten (tjänstens UUID). Returnerar adressen eller null. */
    public String scan(long timeoutMs) throws InterruptedException {
        BluetoothManager m = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter a = m == null ? null : m.getAdapter();
        if (a == null || !a.isEnabled()) return null;
        BluetoothLeScanner sc = a.getBluetoothLeScanner();
        if (sc == null) return null;
        final AtomicReference<String> found = new AtomicReference<>();
        final CountDownLatch latch = new CountDownLatch(1);
        ScanCallback cb = new ScanCallback() {
            @Override public void onScanResult(int type, ScanResult r) {
                if (r.getDevice() != null && found.compareAndSet(null, r.getDevice().getAddress())) latch.countDown();
            }
            @Override public void onScanFailed(int errorCode) { latch.countDown(); }
        };
        List<ScanFilter> filters = Collections.singletonList(
                new ScanFilter.Builder().setServiceUuid(new ParcelUuid(SERVICE)).build());
        ScanSettings settings = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build();
        sc.startScan(filters, settings, cb);
        try {
            latch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } finally {
            try { sc.stopScan(cb); } catch (Exception ignored) { }
        }
        String addr = found.get();
        if (addr != null) BleStore.setAddress(ctx, addr);
        return addr;
    }

    public synchronized void close() {
        ready = false;
        BluetoothGatt g = gatt;
        gatt = null;
        reqChar = null;
        if (g != null) {
            try { g.disconnect(); } catch (Exception ignored) { }
            try { g.close(); } catch (Exception ignored) { }
        }
        for (CompletableFuture<byte[]> f : pending.values()) f.completeExceptionally(new TimeoutException("frånkopplad"));
        pending.clear();
    }

    // ------------------------------------------------------------------ anslutning

    private void ensureConnected() throws Exception {
        if (ready && gatt != null) return;
        close();
        BluetoothManager m = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter a = m == null ? null : m.getAdapter();
        if (a == null || !a.isEnabled()) throw new IllegalStateException("Bluetooth är avstängt");
        String addr = BleStore.address(ctx);
        if (addr == null) addr = scan(8000);
        if (addr == null) throw new IllegalStateException("Hittade inte bilenheten via Bluetooth");
        BluetoothDevice dev = a.getRemoteDevice(addr);

        connectLatch = new CountDownLatch(1);
        gatt = dev.connectGatt(ctx, false, callback, BluetoothDevice.TRANSPORT_LE);
        if (!connectLatch.await(12, TimeUnit.SECONDS) || gatt == null) {
            // Adressen kan ha ändrats (t.ex. nytt Bluetooth-kort) – sök på nytt nästa gång.
            BleStore.setAddress(ctx, null);
            throw new TimeoutException("kunde inte ansluta via Bluetooth");
        }
        mtuLatch = new CountDownLatch(1);
        if (gatt.requestMtu(517)) mtuLatch.await(4, TimeUnit.SECONDS);
        servicesLatch = new CountDownLatch(1);
        if (!gatt.discoverServices() || !servicesLatch.await(10, TimeUnit.SECONDS)) throw new TimeoutException("tjänstesökning");
        BluetoothGattService svc = gatt.getService(SERVICE);
        if (svc == null) throw new IllegalStateException("bilenhetens Bluetooth-tjänst saknas");
        reqChar = svc.getCharacteristic(REQ);
        BluetoothGattCharacteristic resp = svc.getCharacteristic(RESP);
        if (reqChar == null || resp == null) throw new IllegalStateException("bilenhetens Bluetooth-tjänst är ofullständig");
        gatt.setCharacteristicNotification(resp, true);
        BluetoothGattDescriptor d = resp.getDescriptor(CCCD);
        if (d != null) {
            descriptorLatch = new CountDownLatch(1);
            boolean ok;
            if (Build.VERSION.SDK_INT >= 33) {
                ok = gatt.writeDescriptor(d, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) == BluetoothStatusCodes.SUCCESS;
            } else {
                d.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                ok = gatt.writeDescriptor(d);
            }
            if (ok) descriptorLatch.await(5, TimeUnit.SECONDS);
        }
        ready = true;
        Log.i(TAG, "Ansluten via Bluetooth, MTU " + mtu);
    }

    private void writeFrame(byte[] frame) throws Exception {
        BluetoothGatt g = gatt;
        BluetoothGattCharacteristic c = reqChar;
        if (g == null || c == null) throw new IllegalStateException("inte ansluten");
        for (int attempt = 0; attempt < 50; attempt++) {
            writeLatch = new CountDownLatch(1);
            boolean ok;
            if (Build.VERSION.SDK_INT >= 33) {
                ok = g.writeCharacteristic(c, frame, BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE) == BluetoothStatusCodes.SUCCESS;
            } else {
                c.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE);
                c.setValue(frame);
                ok = g.writeCharacteristic(c);
            }
            if (ok) {
                if (!writeLatch.await(5, TimeUnit.SECONDS)) throw new TimeoutException("skrivning");
                return;
            }
            Thread.sleep(10);   // upptagen – försök igen
        }
        throw new IllegalStateException("kunde inte skriva till bilenheten");
    }

    private void onFrame(byte[] value) {
        if (value == null) return;
        try {
            Object[] done = reassembler.feed(value);
            if (done != null) {
                CompletableFuture<byte[]> f = pending.get((Integer) done[0]);
                if (f != null) f.complete((byte[]) done[1]);
            }
        } catch (Exception e) {
            Log.w(TAG, "Felaktig ram: " + e);
        }
    }

    private void scheduleIdle() {
        cancelIdle();
        idleTask = timer.schedule(this::close, IDLE_DISCONNECT_MS, TimeUnit.MILLISECONDS);
    }

    private void cancelIdle() {
        if (idleTask != null) idleTask.cancel(false);
        idleTask = null;
    }

    private final BluetoothGattCallback callback = new BluetoothGattCallback() {
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            lastStatus = status;
            if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                CountDownLatch l = connectLatch;
                if (l != null) l.countDown();
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                ready = false;
                for (CompletableFuture<byte[]> f : pending.values()) f.completeExceptionally(new TimeoutException("frånkopplad"));
                try { g.close(); } catch (Exception ignored) { }
                if (gatt == g) gatt = null;
            }
        }

        @Override
        public void onMtuChanged(BluetoothGatt g, int newMtu, int status) {
            if (status == BluetoothGatt.GATT_SUCCESS) mtu = newMtu;
            CountDownLatch l = mtuLatch;
            if (l != null) l.countDown();
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            CountDownLatch l = servicesLatch;
            if (l != null) l.countDown();
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            CountDownLatch l = descriptorLatch;
            if (l != null) l.countDown();
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            CountDownLatch l = writeLatch;
            if (l != null) l.countDown();
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            // Android 12 och äldre
            if (Build.VERSION.SDK_INT < 33 && RESP.equals(c.getUuid())) onFrame(c.getValue());
        }

        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
            // Android 13+
            if (RESP.equals(c.getUuid())) onFrame(value);
        }
    };
}
