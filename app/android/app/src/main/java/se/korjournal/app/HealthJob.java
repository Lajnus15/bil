package se.korjournal.app;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** Två gånger per dygn: kontrollerar loggningen ({@link HealthCheck}) och påminner om det som saknas i körjournalen ({@link Reminders}). */
public class HealthJob extends JobService {
    @Override
    public boolean onStartJob(JobParameters params) {
        new Thread(() -> {
            try {
                HealthCheck.notifyIfNeeded(this);
                Reminders.check(this);
                DriveService.endOrphanSessions(this);
                // Väntande punkter (t.ex. efter en tid utan nät) skickas också.
                if (PhoneUploader.configured(this) && DriveDb.get(this).pendingSessions() > 0) PhoneUploader.upload(this);
            } finally {
                jobFinished(params, false);
            }
        }, "korjournal-health").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) { return false; }
}
