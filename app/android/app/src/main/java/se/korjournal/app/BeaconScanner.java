package se.korjournal.app;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.util.Log;

import androidx.core.content.ContextCompat;

import java.util.Collections;

/**
 * Lyssnar en kort stund efter beaconens sändningar och läser batterinivån ({@link BeaconBattery}).
 * Görs när beaconen dyker upp (högst var 6:e timme) och när användaren trycker på raden i appen.
 */
final class BeaconScanner {
    private static final String TAG = "KorjournalBattery";
    static final ParcelUuid MINEW = ParcelUuid.fromString("0000FFE1-0000-1000-8000-00805F9B34FB");
    static final ParcelUuid EDDYSTONE = ParcelUuid.fromString("0000FEAA-0000-1000-8000-00805F9B34FB");
    private static final long SCAN_MS = 20_000;
    private static final long EVERY_MS = 6 * 3600_000L;

    interface Done { void done(boolean found); }

    private BeaconScanner() { }

    static boolean canScan(Context c) {
        return Build.VERSION.SDK_INT >= 31
                && ContextCompat.checkSelfPermission(c, Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
                && ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /** När beaconen dykt upp: läs batteriet om det var länge sedan. */
    static void maybeRead(Context c) {
        long last = Math.max(BeaconStore.batteryAt(c), BeaconStore.batteryMissingAt(c));
        if (System.currentTimeMillis() - last >= EVERY_MS) read(c, null);
    }

    @SuppressWarnings("MissingPermission")
    static void read(Context context, Done done) {
        final Context c = context.getApplicationContext();
        String address = BeaconStore.address(c);
        BluetoothManager bm = (BluetoothManager) c.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter ba = bm != null ? bm.getAdapter() : null;
        BluetoothLeScanner scanner = ba != null && ba.isEnabled() ? ba.getBluetoothLeScanner() : null;
        if (address == null || scanner == null || !canScan(c)) {
            if (done != null) done.done(false);
            return;
        }
        final Handler h = new Handler(Looper.getMainLooper());
        final boolean[] finished = { false };
        final boolean[] heard = { false };
        final ScanCallback[] cb = new ScanCallback[1];
        final Runnable stop = () -> {
            if (finished[0]) return;
            finished[0] = true;
            try { scanner.stopScan(cb[0]); } catch (Exception ignored) { }
            // Beaconen hördes men skickade ingen batteriuppgift.
            if (heard[0]) BeaconStore.setBatteryMissing(c);
            if (done != null) done.done(false);
        };
        cb[0] = new ScanCallback() {
            @Override
            public void onScanResult(int type, ScanResult r) {
                if (finished[0]) return;
                heard[0] = true;
                ScanRecord rec = r.getScanRecord();
                if (rec == null) return;
                int pct = BeaconBattery.minewPercent(rec.getServiceData(MINEW));
                int mv = BeaconBattery.tlmMillivolts(rec.getServiceData(EDDYSTONE));
                if (pct < 0 && mv < 0) return;          // t.ex. en iBeacon-ram – vänta på nästa
                finished[0] = true;
                h.removeCallbacks(stop);
                try { scanner.stopScan(this); } catch (Exception ignored) { }
                BeaconStore.setBattery(c, pct >= 0 ? pct : BeaconBattery.percentFromMillivolts(mv), mv);
                Log.i(TAG, "Batteri: " + BeaconStore.batteryPercent(c) + " %" + (mv > 0 ? " (" + mv + " mV)" : ""));
                if (done != null) done.done(true);
            }

            @Override
            public void onScanFailed(int errorCode) {
                Log.w(TAG, "Skanning misslyckades: " + errorCode);
                h.removeCallbacks(stop);
                h.post(stop);
            }
        };
        try {
            ScanFilter f = new ScanFilter.Builder().setDeviceAddress(address.toUpperCase()).build();
            ScanSettings s = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build();
            scanner.startScan(Collections.singletonList(f), s, cb[0]);
            h.postDelayed(stop, SCAN_MS);
        } catch (Exception e) {
            Log.w(TAG, "Kunde inte skanna: " + e);
            if (done != null) done.done(false);
        }
    }

    /**
     * Finns beaconen i närheten? Kort skanning som slutar vid första träffen. Anropar inte {@code done}
     * alls om skanning inte går (behörighet saknas, Bluetooth av) – då gäller Androids egen bevakning.
     */
    @SuppressWarnings("MissingPermission")
    static void presence(Context context, long ms, Done done) {
        final Context c = context.getApplicationContext();
        String address = BeaconStore.address(c);
        BluetoothManager bm = (BluetoothManager) c.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter ba = bm != null ? bm.getAdapter() : null;
        BluetoothLeScanner scanner = ba != null && ba.isEnabled() ? ba.getBluetoothLeScanner() : null;
        if (address == null || scanner == null || !canScan(c)) return;
        final Handler h = new Handler(Looper.getMainLooper());
        final boolean[] finished = { false };
        final ScanCallback[] cb = new ScanCallback[1];
        final Runnable stop = () -> {
            if (finished[0]) return;
            finished[0] = true;
            try { scanner.stopScan(cb[0]); } catch (Exception ignored) { }
            done.done(false);
        };
        cb[0] = new ScanCallback() {
            @Override
            public void onScanResult(int type, ScanResult r) {
                if (finished[0]) return;
                finished[0] = true;
                h.removeCallbacks(stop);
                try { scanner.stopScan(this); } catch (Exception ignored) { }
                done.done(true);
            }

            @Override
            public void onScanFailed(int errorCode) {
                // Skanningen gick inte att starta – säger inget om beaconen.
                Log.w(TAG, "Skanning efter beaconen misslyckades: " + errorCode);
                finished[0] = true;
                h.removeCallbacks(stop);
            }
        };
        try {
            ScanFilter f = new ScanFilter.Builder().setDeviceAddress(address.toUpperCase()).build();
            ScanSettings s = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build();
            scanner.startScan(Collections.singletonList(f), s, cb[0]);
            h.postDelayed(stop, ms);
        } catch (Exception e) {
            Log.w(TAG, "Kunde inte skanna efter beaconen: " + e);
        }
    }
}
