package se.korjournal.app;

import android.companion.AssociationInfo;
import android.companion.CompanionDeviceService;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

import androidx.core.content.ContextCompat;

/**
 * Android väcker den här tjänsten när en kopplad enhet kommer inom eller lämnar Bluetooth-räckvidd
 * (CompanionDeviceManager, Android 12+), även när appen är stängd.
 *
 * <ul>
 *   <li>Beaconen i bilen: telefonen börjar logga körningar ({@link DriveService}).</li>
 *   <li>Bilenheten (Raspberry Pi): en bakgrundssynk via Bluetooth startas.</li>
 * </ul>
 */
public class CarPresenceService extends CompanionDeviceService {

    @Override
    @SuppressWarnings("deprecation")
    public void onDeviceAppeared(String address) { event(address, true); }

    @Override
    public void onDeviceAppeared(AssociationInfo info) { event(mac(info), true); }

    @Override
    @SuppressWarnings("deprecation")
    public void onDeviceDisappeared(String address) { event(address, false); }

    @Override
    public void onDeviceDisappeared(AssociationInfo info) { event(mac(info), false); }

    private static String mac(AssociationInfo info) {
        if (Build.VERSION.SDK_INT >= 33 && info != null && info.getDeviceMacAddress() != null) {
            return info.getDeviceMacAddress().toString();
        }
        return null;
    }

    private void event(String address, boolean present) {
        if (BeaconStore.isBeacon(this, address)) {
            DriveService.beacon(this, present);
            return;
        }
        if (address == null && BeaconStore.address(this) != null && BleStore.address(this) == null) {
            DriveService.beacon(this, present);     // okänd adress men bara beaconen är kopplad
            return;
        }
        if (present) syncWithCarUnit();
    }

    private void syncWithCarUnit() {
        if (!BackgroundSync.shouldRun(this)) return;
        try {
            ContextCompat.startForegroundService(this, new Intent(this, SyncService.class));
        } catch (Exception e) {
            Log.w("KorjournalSync", "Kunde inte starta synk: " + e);
        }
    }
}
