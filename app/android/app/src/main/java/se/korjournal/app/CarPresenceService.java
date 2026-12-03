package se.korjournal.app;

import android.companion.AssociationInfo;
import android.companion.CompanionDeviceService;
import android.os.Build;

/**
 * Android väcker den här tjänsten när en kopplad enhet kommer inom eller lämnar Bluetooth-räckvidd
 * (CompanionDeviceManager, Android 12+), även när appen är stängd.
 *
 * Den kopplade enheten är beaconen i bilen: när den syns börjar telefonen logga körningar ({@link DriveService}).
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
        // Bara beaconen kopplas; äldre Android-versioner anger ingen adress.
        if (address == null || BeaconStore.isBeacon(this, address)) DriveService.beacon(this, present);
    }
}
