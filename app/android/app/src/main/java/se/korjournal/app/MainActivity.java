package se.korjournal.app;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    public static final String EXTRA_ROUTE = "route";
    /** Sida att öppna (t.ex. från en notis); hämtas av appen via Net.takeLaunchRoute(). */
    static volatile String pendingRoute;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Egna plugin: anrop till servern, självuppdatering, och telefonen som loggare (beacon + GPS).
        registerPlugin(NetPlugin.class);
        registerPlugin(UpdaterPlugin.class);
        registerPlugin(BeaconPlugin.class);
        super.onCreate(savedInstanceState);
        takeRoute(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        takeRoute(intent);
    }

    private void takeRoute(Intent i) {
        if (i != null && i.getStringExtra(EXTRA_ROUTE) != null) pendingRoute = i.getStringExtra(EXTRA_ROUTE);
    }

    /** Öppnar appen (på en viss sida) från en notis. */
    static PendingIntent openApp(Context c, String route) {
        Intent i = new Intent(c, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (route != null) i.putExtra(EXTRA_ROUTE, route);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(c, route == null ? 0 : route.hashCode(), i, flags);
    }
}
