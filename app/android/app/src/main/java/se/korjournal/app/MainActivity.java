package se.korjournal.app;

import android.content.Intent;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    public static final String EXTRA_ROUTE = "route";
    /** Sida att öppna (t.ex. från en notis); hämtas av appen via Pi.takeLaunchRoute(). */
    static volatile String pendingRoute;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Egna plugin: säker kommunikation med bilenheten (Wi-Fi/Bluetooth) och självuppdatering.
        registerPlugin(PiPlugin.class);
        registerPlugin(UpdaterPlugin.class);
        // Telefonen som loggare: beaconen i bilen och telefonens GPS.
        registerPlugin(BeaconPlugin.class);
        super.onCreate(savedInstanceState);
        takeRoute(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        takeRoute(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        BackgroundSync.appInForeground = true;
    }

    @Override
    public void onPause() {
        BackgroundSync.appInForeground = false;
        super.onPause();
    }

    private void takeRoute(Intent i) {
        if (i != null && i.getStringExtra(EXTRA_ROUTE) != null) pendingRoute = i.getStringExtra(EXTRA_ROUTE);
    }
}
