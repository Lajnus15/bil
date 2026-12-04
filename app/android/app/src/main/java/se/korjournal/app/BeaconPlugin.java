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
import android.net.Uri;
import android.os.Build;
import android.os.ParcelUuid;
import android.os.PowerManager;
import android.provider.Settings;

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

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * Telefonen som loggare: koppling till beaconen i bilen (t.ex. Minew MBM02), behörigheter och status.
 * Loggningen sköts av {@link DriveService}; punkterna skickas till servern av {@link PhoneUploader}.
 */
@CapacitorPlugin(name = "Beacon")
public class BeaconPlugin extends Plugin {
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private ActivityResultLauncher<String[]> permissionLauncher;
    private ActivityResultLauncher<IntentSenderRequest> associateLauncher;
    private PluginCall permissionCall;
    private PluginCall associateCall;

    @Override
    public void load() {
        permissionLauncher = getBridge().registerForActivityResult(
                new ActivityResultContracts.RequestMultiplePermissions(), result -> {
                    PluginCall c = permissionCall;
                    permissionCall = null;
                    if (c != null) c.resolve(permissions());
                });
        associateLauncher = getBridge().registerForActivityResult(
                new ActivityResultContracts.StartIntentSenderForResult(), this::onAssociateResult);
        HealthCheck.schedule(getContext());
        executor.execute(() -> TripNotifier.init(getContext()));
    }

    // ------------------------------------------------------------------ status

    private boolean granted(String p) {
        return ContextCompat.checkSelfPermission(getContext(), p) == PackageManager.PERMISSION_GRANTED;
    }

    private JSObject permissions() {
        Context c = getContext();
        JSObject o = new JSObject();
        o.put("location", granted(Manifest.permission.ACCESS_FINE_LOCATION));
        o.put("background", Build.VERSION.SDK_INT < 29 || granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION));
        o.put("notifications", Build.VERSION.SDK_INT < 33 || granted(Manifest.permission.POST_NOTIFICATIONS));
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        o.put("nearby", Build.VERSION.SDK_INT < 31 || granted(Manifest.permission.BLUETOOTH_SCAN));
        o.put("battery", Build.VERSION.SDK_INT < 23 || (pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName())));
        return o;
    }

    @PluginMethod
    public void status(PluginCall call) {
        executor.execute(() -> {
            Context c = getContext();
            JSObject ret = new JSObject();
            ret.put("supported", Build.VERSION.SDK_INT >= 31);
            ret.put("address", BeaconStore.address(c));
            ret.put("name", BeaconStore.name(c));
            ret.put("enabled", BeaconStore.enabled(c));
            ret.put("serverConfigured", PhoneUploader.configured(c));
            ret.put("permissions", permissions());
            ret.put("lastSeen", BeaconStore.lastSeen(c));
            ret.put("lastUpload", BeaconStore.lastUpload(c));
            ret.put("lastError", BeaconStore.lastError(c));
            ret.put("pendingPoints", DriveDb.get(c).pendingPoints());
            ret.put("tripNotifications", TripNotifier.enabled(c));
            ret.put("reminders", Reminders.enabled(c));
            JSObject bat = new JSObject();
            bat.put("percent", BeaconStore.batteryPercent(c));
            bat.put("millivolts", BeaconStore.batteryMillivolts(c));
            bat.put("at", BeaconStore.batteryAt(c));
            bat.put("missingAt", BeaconStore.batteryMissingAt(c));
            ret.put("beaconBattery", bat);
            try {
                ret.put("car", JSObject.fromJSONObject(se.korjournal.app.car.CarDataStore.snapshot(c)));
            } catch (Exception ignored) { }
            JSArray problems = new JSArray();
            for (HealthCheck.Problem p : HealthCheck.problems(c)) {
                JSObject o = new JSObject();
                o.put("code", p.code);
                o.put("text", p.text);
                o.put("serious", p.serious);
                problems.put(o);
            }
            ret.put("problems", problems);
            DriveLogic l = DriveService.live;
            ret.put("mode", l == null ? "off" : l.mode.name().toLowerCase());
            if (l != null && l.mode == DriveLogic.Mode.DRIVE) {
                JSObject d = new JSObject();
                d.put("start", l.driveStart);
                d.put("distanceM", Math.round(l.driveDistanceM));
                ret.put("drive", d);
            }
            call.resolve(ret);
        });
    }

    /** Servern som punkterna skickas till (samma adress och inloggning som appen använder). */
    @PluginMethod
    public void configure(PluginCall call) {
        BeaconStore.setServer(getContext(), call.getString("url"), call.getString("token"), call.getString("label"));
        if (PhoneUploader.configured(getContext()) && DriveDb.get(getContext()).pendingSessions() > 0) {
            executor.execute(() -> { if (!PhoneUploader.upload(getContext())) PhoneUploader.scheduleRetry(getContext()); });
        }
        call.resolve();
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        BeaconStore.setEnabled(getContext(), on);
        if (!on) DriveService.beacon(getContext(), false);
        call.resolve();
    }

    @PluginMethod
    public void uploadNow(PluginCall call) {
        executor.execute(() -> {
            boolean ok = PhoneUploader.upload(getContext());
            JSObject ret = new JSObject();
            ret.put("ok", ok);
            ret.put("error", BeaconStore.lastError(getContext()));
            call.resolve(ret);
        });
    }

    /** Notisen efter varje resa (med knapparna Tjänst/Privat). */
    @PluginMethod
    public void setTripNotifications(PluginCall call) {
        TripNotifier.setEnabled(getContext(), Boolean.TRUE.equals(call.getBoolean("enabled", true)));
        call.resolve();
    }

    /** Läser beaconens batterinivå nu (beaconen måste vara i närheten). */
    @PluginMethod
    public void readBattery(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 31 && !granted(Manifest.permission.BLUETOOTH_SCAN)) {
            call.reject("Tillåt \"Enheter i närheten\" först", "NEEDS_NEARBY");
            return;
        }
        BeaconScanner.read(getContext(), found -> {
            JSObject ret = new JSObject();
            ret.put("found", found);
            ret.put("percent", BeaconStore.batteryPercent(getContext()));
            call.resolve(ret);
        });
    }

    /** Påminnelser om oklassade resor och mätarställning vid årsskiftet. */
    @PluginMethod
    public void setReminders(PluginCall call) {
        Reminders.setEnabled(getContext(), Boolean.TRUE.equals(call.getBoolean("enabled", true)));
        call.resolve();
    }

    /** Resan har klassats i appen: ta bort notisen om den. */
    @PluginMethod
    public void dismissTrip(PluginCall call) {
        Long id = call.getLong("id");
        if (id != null) TripNotifier.dismiss(getContext(), id);
        call.resolve();
    }

    /** Öppnar inställningen som åtgärdar ett problem från kontrollen av loggningen. */
    @PluginMethod
    public void openSettings(PluginCall call) {
        String what = call.getString("what", "app");
        Uri pkg = Uri.parse("package:" + getContext().getPackageName());
        Intent i;
        switch (what) {
            case "autorevoke": i = new Intent(Intent.ACTION_AUTO_REVOKE_PERMISSIONS, pkg); break;
            case "bluetooth": i = new Intent(Settings.ACTION_BLUETOOTH_SETTINGS); break;
            case "gps": i = new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS); break;
            case "notifications":
                i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
                break;
            default: i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg);
        }
        try {
            getActivity().startActivity(i);
        } catch (Exception e) {
            try { getActivity().startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg)); } catch (Exception ignored) { }
        }
        call.resolve();
    }

    // ------------------------------------------------------------------ behörigheter

    /** Plats (när appen används) och notiser. */
    @PluginMethod
    public void requestPermissions(PluginCall call) {
        List<String> perms = new ArrayList<>();
        perms.add(Manifest.permission.ACCESS_FINE_LOCATION);
        perms.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        if (Build.VERSION.SDK_INT >= 33) perms.add(Manifest.permission.POST_NOTIFICATIONS);
        if (Build.VERSION.SDK_INT >= 31) perms.add(Manifest.permission.BLUETOOTH_SCAN);   // beaconens batteri
        permissionCall = call;
        permissionLauncher.launch(perms.toArray(new String[0]));
    }

    /** "Tillåt alltid" – krävs för att loggningen ska kunna starta när appen är stängd. Android visar
     *  inställningssidan för appens platsbehörighet. */
    @PluginMethod
    public void requestBackgroundLocation(PluginCall call) {
        if (Build.VERSION.SDK_INT < 29) { call.resolve(permissions()); return; }
        if (!granted(Manifest.permission.ACCESS_FINE_LOCATION)) { call.reject("Tillåt plats först", "NEEDS_LOCATION"); return; }
        permissionCall = call;
        permissionLauncher.launch(new String[] { Manifest.permission.ACCESS_BACKGROUND_LOCATION });
    }

    /** Undantag från batterioptimering, så att Android inte stoppar loggningen under en resa. */
    @PluginMethod
    @SuppressWarnings("BatteryLife")
    public void requestBatteryExemption(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + getContext().getPackageName()));
            getActivity().startActivity(i);
        } catch (Exception e) {
            try {
                getActivity().startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            } catch (Exception ignored) { }
        }
        call.resolve();
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            getActivity().startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + getContext().getPackageName())));
        } catch (Exception ignored) { }
        call.resolve();
    }

    // ------------------------------------------------------------------ koppling till beaconen

    private static ScanFilter.Builder sf() { return new ScanFilter.Builder(); }

    /** Visar Androids dialog med beacons i närheten. Användaren väljer den som ligger i bilen. */
    @PluginMethod
    public void associate(PluginCall call) {
        if (Build.VERSION.SDK_INT < 31) { call.reject("Kräver Android 12 eller senare", "UNSUPPORTED"); return; }
        CompanionDeviceManager cdm = (CompanionDeviceManager) getContext().getSystemService(Context.COMPANION_DEVICE_SERVICE);
        if (cdm == null) { call.reject("Funktionen saknas i telefonen", "UNSUPPORTED"); return; }
        AssociationRequest.Builder req = new AssociationRequest.Builder().setSingleDevice(false);
        // iBeacon (Apples tillverkardata 0x02 0x15), Eddystone (FEAA), Minews egna paket (FFE1) och namn.
        req.addDeviceFilter(new BluetoothLeDeviceFilter.Builder().setScanFilter(
                sf().setManufacturerData(0x004C, new byte[] { 0x02, 0x15 }, new byte[] { (byte) 0xff, (byte) 0xff }).build()).build());
        req.addDeviceFilter(new BluetoothLeDeviceFilter.Builder().setScanFilter(
                sf().setServiceUuid(ParcelUuid.fromString("0000FEAA-0000-1000-8000-00805F9B34FB")).build()).build());
        req.addDeviceFilter(new BluetoothLeDeviceFilter.Builder().setScanFilter(
                sf().setServiceData(ParcelUuid.fromString("0000FFE1-0000-1000-8000-00805F9B34FB"), new byte[0]).build()).build());
        req.addDeviceFilter(new BluetoothLeDeviceFilter.Builder()
                .setNamePattern(Pattern.compile("(?i).*(minew|mbm|beacon|minibeacon).*")).build());
        associateCall = call;
        CompanionDeviceManager.Callback cb = new CompanionDeviceManager.Callback() {
            @Override
            @SuppressWarnings("deprecation")
            public void onDeviceFound(IntentSender sender) { launchChooser(sender); }

            @Override
            public void onAssociationPending(IntentSender sender) { launchChooser(sender); }

            @Override
            public void onAssociationCreated(AssociationInfo info) {
                if (info.getDeviceMacAddress() != null) {
                    CharSequence name = info.getDisplayName();
                    finish(info.getDeviceMacAddress().toString().toUpperCase(), name != null ? name.toString() : null);
                }
            }

            @Override
            public void onFailure(CharSequence error) {
                PluginCall c = associateCall;
                associateCall = null;
                if (c != null) c.reject("Hittade ingen beacon: " + error, "NOT_FOUND");
            }
        };
        try {
            cdm.associate(req.build(), cb, null);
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
        if (associateCall == null) return;          // redan klar via onAssociationCreated
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            PluginCall c = associateCall;
            associateCall = null;
            c.reject("Avbrutet", "CANCELLED");
            return;
        }
        Intent data = result.getData();
        String address = null, name = null;
        if (Build.VERSION.SDK_INT >= 33) {
            AssociationInfo info = data.getParcelableExtra(CompanionDeviceManager.EXTRA_ASSOCIATION, AssociationInfo.class);
            if (info != null && info.getDeviceMacAddress() != null) {
                address = info.getDeviceMacAddress().toString().toUpperCase();
                name = info.getDisplayName() != null ? info.getDisplayName().toString() : null;
            }
        }
        if (address == null) {
            Object dev = data.getParcelableExtra(CompanionDeviceManager.EXTRA_DEVICE);
            if (dev instanceof ScanResult) address = ((ScanResult) dev).getDevice().getAddress();
            else if (dev instanceof BluetoothDevice) address = ((BluetoothDevice) dev).getAddress();
        }
        if (address == null) {
            PluginCall c = associateCall;
            associateCall = null;
            c.reject("Ingen beacon valdes", "CANCELLED");
            return;
        }
        finish(address, name);
    }

    @SuppressWarnings("deprecation")
    private void finish(String address, String name) {
        PluginCall c = associateCall;
        associateCall = null;
        BeaconStore.setBeacon(getContext(), address, name);
        boolean observing = false;
        try {
            CompanionDeviceManager cdm = (CompanionDeviceManager) getContext().getSystemService(Context.COMPANION_DEVICE_SERVICE);
            cdm.startObservingDevicePresence(address);
            observing = true;
        } catch (Exception ignored) {
            // Utan bevakning startar loggningen inte automatiskt.
        }
        if (c != null) {
            JSObject ret = new JSObject();
            ret.put("address", address);
            ret.put("name", name);
            ret.put("observing", observing);
            c.resolve(ret);
        }
    }

    @PluginMethod
    @SuppressWarnings("deprecation")
    public void disassociate(PluginCall call) {
        Context c = getContext();
        String address = BeaconStore.address(c);
        DriveService.beacon(c, false);
        if (address != null) {
            try {
                CompanionDeviceManager cdm = (CompanionDeviceManager) c.getSystemService(Context.COMPANION_DEVICE_SERVICE);
                if (Build.VERSION.SDK_INT >= 31) {
                    try { cdm.stopObservingDevicePresence(address); } catch (Exception ignored) { }
                }
                if (Build.VERSION.SDK_INT >= 33) {
                    for (AssociationInfo a : cdm.getMyAssociations()) {
                        if (a.getDeviceMacAddress() != null && address.equalsIgnoreCase(a.getDeviceMacAddress().toString())) {
                            cdm.disassociate(a.getId());
                        }
                    }
                } else {
                    cdm.disassociate(address);
                }
            } catch (Exception ignored) { }
        }
        BeaconStore.setBeacon(c, null, null);
        call.resolve();
    }
}
