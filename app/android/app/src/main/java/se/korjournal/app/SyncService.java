package se.korjournal.app;

import android.app.Notification;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.core.app.NotificationCompat;

/** Kort förgrundstjänst som kör en Bluetooth-synk när bilenheten dyker upp (se CarPresenceService). */
public class SyncService extends Service {
    private static final int NOTIFICATION_ID = 1002;
    private static volatile boolean running = false;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        BackgroundSync.ensureChannel(this);
        Notification n = new NotificationCompat.Builder(this, BackgroundSync.CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_korjournal)
                .setContentTitle("Körjournal")
                .setContentText("Synkar med bilen via Bluetooth…")
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setOngoing(true)
                .build();
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            else startForeground(NOTIFICATION_ID, n);
        } catch (Exception e) {
            Log.w("KorjournalSync", "Kunde inte starta förgrundstjänst: " + e);
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        if (running) return START_NOT_STICKY;
        running = true;
        new Thread(() -> {
            try {
                if (BackgroundSync.shouldRun(this)) BackgroundSync.run(this);
            } finally {
                running = false;
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf(startId);
            }
        }, "korjournal-bgsync").start();
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
