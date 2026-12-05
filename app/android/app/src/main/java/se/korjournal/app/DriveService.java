package se.korjournal.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.companion.CompanionDeviceManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.hardware.Sensor;
import android.hardware.SensorManager;
import android.hardware.TriggerEvent;
import android.hardware.TriggerEventListener;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import java.util.Locale;
import java.util.UUID;

/**
 * Förgrundstjänst (typ plats) som loggar körningar med telefonens GPS när beaconen i bilen syns.
 * Startas av {@link CarPresenceService} när Android ser beaconen, även när appen är stängd.
 * Se {@link DriveLogic} för när GPS:en används och vilka punkter som skickas till servern.
 */
public class DriveService extends Service {
    private static final String TAG = "KorjournalDrive";
    public static final String CHANNEL = "drive";
    private static final int NOTIFICATION_ID = 1003;
    private static final String ACTION_BEACON = "se.korjournal.app.BEACON";
    private static final String EXTRA_PRESENT = "present";
    private static final long TICK_MS = 15_000;
    /**
     * Kontroll med Bluetooth-skanning att beaconen finns kvar: 8 s, varje minut nära bilen, var 3:e minut i vila,
     * och var 20:e sekund när bilen stannat under körning (så att det syns nästan direkt när föraren går därifrån).
     */
    private static final long SCAN_MS = 8_000, SCAN_EVERY_MS = 60_000, SCAN_REST_EVERY_MS = 3 * 60_000,
            SCAN_DRIVE_EVERY_MS = 20_000;
    private static final long UPLOAD_EVERY_MS = 60_000;

    /** Läget, för appen (status) – null när tjänsten inte körs. */
    static volatile DriveLogic live;

    private DriveLogic logic;
    private HandlerThread thread;
    private Handler handler;
    private LocationManager lm;
    private SensorManager sm;
    private TriggerEventListener motionListener;
    private boolean motionArmed;
    private long lastUpload;
    private long lastScan;
    private boolean scanning;
    private boolean uploading;
    private DriveLogic.Mode appliedMode;
    private long appliedInterval = -1;

    /** Beaconen har dykt upp eller försvunnit. */
    public static void beacon(Context c, boolean present) {
        if (!present && live == null) return;
        if (!BeaconStore.enabled(c) || !hasLocation(c)) return;
        Intent i = new Intent(c, DriveService.class).setAction(ACTION_BEACON).putExtra(EXTRA_PRESENT, present);
        try {
            if (present) ContextCompat.startForegroundService(c, i);
            else c.startService(i);
        } catch (Exception e) {
            Log.w(TAG, "Kunde inte starta loggningen: " + e);
        }
    }

    static boolean hasLocation(Context c) {
        return ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private final LocationListener listener = new LocationListener() {
        @Override
        public void onLocationChanged(Location loc) { onLocation(loc); }

        @Override public void onProviderEnabled(String p) { }
        @Override public void onProviderDisabled(String p) { }
        @Override @SuppressWarnings("deprecation") public void onStatusChanged(String p, int s, Bundle b) { }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        thread = new HandlerThread("korjournal-drive");
        thread.start();
        handler = new Handler(thread.getLooper());
        lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        sm = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        logic = new DriveLogic(() -> UUID.randomUUID().toString());
        live = logic;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ensureChannel(this);
        if (!startFg()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        // Utan intent: Android startade om tjänsten efter att ha avslutat den. Beaconen antas finnas kvar
        // (CarPresenceService meddelar när den försvinner).
        boolean present = intent == null || intent.getBooleanExtra(EXTRA_PRESENT, true);
        handler.post(() -> {
            apply(logic.beacon(present, System.currentTimeMillis()));
            if (present) {
                BeaconStore.setLastSeen(this, System.currentTimeMillis());
                handler.post(() -> BeaconScanner.maybeRead(this));   // batterinivån, högst var 6:e timme
            }
        });
        handler.removeCallbacks(tick);
        handler.postDelayed(tick, TICK_MS);
        return START_STICKY;
    }

    private boolean startFg() {
        try {
            Notification n = notification();
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(NOTIFICATION_ID, n);
            return true;
        } catch (Exception e) {
            Log.w(TAG, "Kunde inte starta förgrundstjänst: " + e);
            return false;
        }
    }

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            long now = System.currentTimeMillis();
            apply(logic.tick(now));
            if (logic.mode == DriveLogic.Mode.DRIVE) updateNotification();
            if (now - lastUpload >= UPLOAD_EVERY_MS) uploadAsync(false);
            maybeScan(now);
            if (logic.mode != DriveLogic.Mode.OFF) handler.postDelayed(this, TICK_MS);
        }
    };

    /** Androids bevakning märker ibland inte att beaconen försvunnit – kontrollera själv med en kort skanning. */
    private void maybeScan(long now) {
        if (scanning || !logic.wantsScan(now)) return;
        long every = logic.mode == DriveLogic.Mode.REST ? SCAN_REST_EVERY_MS
                : logic.mode == DriveLogic.Mode.DRIVE ? SCAN_DRIVE_EVERY_MS : SCAN_EVERY_MS;
        if (now - lastScan < every) return;
        lastScan = now;
        scanning = true;
        BeaconScanner.presence(this, SCAN_MS, seen -> handler.post(() -> {
            scanning = false;
            if (live != logic) return;
            if (seen) BeaconStore.setLastSeen(this, System.currentTimeMillis());
            else Log.i(TAG, "Beaconen hördes inte vid skanningen");
            apply(logic.scan(seen, System.currentTimeMillis()));
        }));
        // Om skanningen inte gick att starta kommer inget svar; försök igen vid nästa tillfälle.
        handler.postDelayed(() -> scanning = false, SCAN_MS + 5_000);
    }

    private void onLocation(Location loc) {
        double speed = loc.hasSpeed() ? loc.getSpeed() : 0;
        double acc = loc.hasAccuracy() ? loc.getAccuracy() : 999;
        DriveLogic.Mode before = logic.mode;
        DriveLogic.Out o = logic.location(loc.getTime(), loc.getLatitude(), loc.getLongitude(), speed, acc);
        if (before == DriveLogic.Mode.REST && speed >= DriveLogic.STOP_SPEED_MS && acc <= DriveLogic.MAX_ACCURACY_M) {
            // Telefon utan rörelsesensor: vilan bevakas med glesa GPS-punkter i stället.
            apply(logic.motion(System.currentTimeMillis()));
            return;
        }
        String key = logic.sessionKey;
        if (key != null) {
            DriveDb db = DriveDb.get(this);
            if (o.anchorPoint != null) {
                db.addPoint(key, o.anchorTs, o.anchorPoint[0], o.anchorPoint[1], 0.0, null, null, o.anchorPoint[2]);
            }
            if (o.keep) {
                db.addPoint(key, loc.getTime(), loc.getLatitude(), loc.getLongitude(),
                        loc.hasSpeed() ? (double) loc.getSpeed() : null,
                        loc.hasBearing() ? (double) loc.getBearing() : null,
                        loc.hasAltitude() ? loc.getAltitude() : null,
                        loc.hasAccuracy() ? (double) loc.getAccuracy() : null);
            }
        }
        apply(o);
    }

    private void apply(DriveLogic.Out o) {
        if (o.sessionStarted && logic.sessionKey != null) {
            // Bara en session åt gången: en som blev kvar öppen (appen startades om mitt i) är slut.
            endOpenSessions();
            DriveDb.get(this).startSession(logic.sessionKey, logic.sessionStart);
        }
        if (o.driveEndTs > 0 && o.driveEndKey != null) {
            // Servern avslutar resan direkt när den får veta att körningen är slut.
            DriveDb.get(this).setDriveEnd(o.driveEndKey, o.driveEndTs);
        }
        if (o.leftCarKey != null) {
            // Telefonen har lämnat bilen (eller är tillbaka): servern kortar av resan vid bilen.
            DriveDb.get(this).setLeftCar(o.leftCarKey, o.leftCarTs >= 0 ? o.leftCarTs : null);
        }
        if (o.sessionEnded) {
            // Sessionsnyckeln är redan nollställd i logiken; avsluta alla öppna sessioner i bufferten.
            endOpenSessions();
        }
        if (o.modeChanged || appliedMode != logic.mode) {
            Log.i(TAG, "Läge: " + logic.mode);
            if (o.modeChanged && logic.mode == DriveLogic.Mode.LISTEN) uploadAsync(false);
            // Bilen har stannat: servern avslutar resan efter några minuters stillastående – visa notisen då.
            if (appliedMode == DriveLogic.Mode.DRIVE && logic.mode != DriveLogic.Mode.DRIVE) {
                TripNotifier.scheduleCheck(this, 7 * 60_000, 0);
            }
            applyMode();
            updateNotification();
        }
        if (logic.mode == DriveLogic.Mode.OFF) {
            uploadAsync(true);
        }
    }

    private void endOpenSessions() { endSessions(this); }

    private static int endSessions(Context ctx) {
        DriveDb db = DriveDb.get(ctx);
        int n = 0;
        try (android.database.Cursor c = db.getReadableDatabase().rawQuery("SELECT key FROM sessions WHERE ended = 0", null)) {
            while (c.moveToNext()) { db.endSession(c.getString(0)); n++; }
        }
        return n;
    }

    /**
     * Sessioner som blev kvar öppna när loggningen inte längre körs (appen uppdaterades eller avslutades mitt i)
     * avslutas, så att servern kan stänga resan i stället för att vänta ett dygn. Sant om någon avslutades.
     */
    static synchronized boolean endOrphanSessions(Context c) {
        if (live != null) return false;
        int n = endSessions(c);
        if (n > 0) Log.i(TAG, n + " kvarglömda sessioner avslutade");
        return n > 0;
    }

    private void applyMode() {
        DriveLogic.Mode m = logic.mode;
        long interval = m == DriveLogic.Mode.DRIVE ? 0 : m == DriveLogic.Mode.LISTEN ? 5_000
                : m == DriveLogic.Mode.REST && !hasMotionSensor() ? 60_000 : -1;
        if (interval != appliedInterval) {
            try { lm.removeUpdates(listener); } catch (Exception ignored) { }
            if (interval >= 0) {
                try {
                    lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, interval, 0, listener, handler.getLooper());
                } catch (SecurityException e) {
                    Log.w(TAG, "Platsbehörighet saknas: " + e);
                } catch (Exception e) {
                    Log.w(TAG, "GPS kunde inte startas: " + e);
                }
            }
            appliedInterval = interval;
        }
        if (m == DriveLogic.Mode.REST) armMotion(); else disarmMotion();
        appliedMode = m;
    }

    private boolean hasMotionSensor() {
        return sm != null && sm.getDefaultSensor(Sensor.TYPE_SIGNIFICANT_MOTION) != null;
    }

    private void armMotion() {
        if (motionArmed || !hasMotionSensor()) return;
        motionListener = new TriggerEventListener() {
            @Override
            public void onTrigger(TriggerEvent event) {
                motionArmed = false;
                handler.post(() -> apply(logic.motion(System.currentTimeMillis())));
            }
        };
        motionArmed = sm.requestTriggerSensor(motionListener, sm.getDefaultSensor(Sensor.TYPE_SIGNIFICANT_MOTION));
    }

    private void disarmMotion() {
        if (!motionArmed || motionListener == null) return;
        try { sm.cancelTriggerSensor(motionListener, sm.getDefaultSensor(Sensor.TYPE_SIGNIFICANT_MOTION)); } catch (Exception ignored) { }
        motionArmed = false;
    }

    private void uploadAsync(boolean thenStop) {
        lastUpload = System.currentTimeMillis();
        if (uploading) {
            if (thenStop) handler.postDelayed(() -> uploadAsync(true), 2000);
            return;
        }
        uploading = true;
        new Thread(() -> {
            boolean ok = PhoneUploader.upload(this);
            if (!ok) PhoneUploader.scheduleRetry(this);
            handler.post(() -> {
                uploading = false;
                if (thenStop && logic.mode == DriveLogic.Mode.OFF) shutdown();
            });
        }, "korjournal-upload").start();
    }

    /**
     * Skanningen (inte Android) avgjorde att beaconen försvunnit. Androids bevakning kan då fortfarande
     * tro att den finns, och skulle i så fall aldrig säga till när den dyker upp nästa gång. Starta om bevakningen.
     */
    @SuppressWarnings("deprecation")
    private void rearmPresence() {
        String address = BeaconStore.address(this);
        if (address == null || Build.VERSION.SDK_INT < 31) return;
        try {
            CompanionDeviceManager cdm = (CompanionDeviceManager) getSystemService(Context.COMPANION_DEVICE_SERVICE);
            try { cdm.stopObservingDevicePresence(address); } catch (Exception ignored) { }
            cdm.startObservingDevicePresence(address);
            Log.i(TAG, "Bevakningen av beaconen startad om");
        } catch (Exception e) {
            Log.w(TAG, "Kunde inte starta om bevakningen: " + e);
        }
    }

    private void shutdown() {
        if (logic.goneByScan) rearmPresence();
        // Beaconen har försvunnit: servern avslutar resan när bilen stått still en stund – visa notisen då.
        TripNotifier.scheduleCheck(this, 16 * 60_000, 0);
        try { lm.removeUpdates(listener); } catch (Exception ignored) { }
        disarmMotion();
        handler.removeCallbacks(tick);
        live = null;
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        try { lm.removeUpdates(listener); } catch (Exception ignored) { }
        disarmMotion();
        if (live == logic) live = null;
        if (thread != null) thread.quitSafely();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    // ------------------------------------------------------------------ notis

    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Körning", NotificationManager.IMPORTANCE_LOW);
                ch.setDescription("Visas när telefonen är nära bilen och loggar körningar");
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification notification() {
        String text;
        DriveLogic l = logic;
        if (l != null && l.mode == DriveLogic.Mode.DRIVE) {
            long min = l.driveStart > 0 ? (System.currentTimeMillis() - l.driveStart) / 60_000 : 0;
            text = String.format(Locale.forLanguageTag("sv-SE"), "Resa pågår · %.1f km · %d min", l.driveDistanceM / 1000, min);
        } else if (l != null && l.mode == DriveLogic.Mode.REST) {
            text = "Nära bilen – väntar på rörelse";
        } else {
            text = "Nära bilen – loggar när bilen rullar";
        }
        return new NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_korjournal)
                .setContentTitle("Körjournal")
                .setContentText(text)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(MainActivity.openApp(this, "/"))
                .build();
    }

    private void updateNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(NOTIFICATION_ID, notification());
    }
}
