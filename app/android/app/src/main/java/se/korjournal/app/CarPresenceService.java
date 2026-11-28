package se.korjournal.app;

import android.companion.AssociationInfo;
import android.companion.CompanionDeviceService;
import android.content.Intent;
import android.util.Log;

import androidx.core.content.ContextCompat;

/**
 * Android väcker den här tjänsten när den kopplade bilenheten kommer inom Bluetooth-räckvidd
 * (CompanionDeviceManager, Android 12+) – även när appen är stängd. Då startas en bakgrundssynk.
 */
public class CarPresenceService extends CompanionDeviceService {

    @Override
    @SuppressWarnings("deprecation")
    public void onDeviceAppeared(String address) { trigger(); }

    @Override
    public void onDeviceAppeared(AssociationInfo info) { trigger(); }

    @Override
    @SuppressWarnings("deprecation")
    public void onDeviceDisappeared(String address) { }

    @Override
    public void onDeviceDisappeared(AssociationInfo info) { }

    private void trigger() {
        if (!BackgroundSync.shouldRun(this)) return;
        try {
            ContextCompat.startForegroundService(this, new Intent(this, SyncService.class));
        } catch (Exception e) {
            Log.w("KorjournalSync", "Kunde inte starta synk: " + e);
        }
    }
}
