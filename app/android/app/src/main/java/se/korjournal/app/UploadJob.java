package se.korjournal.app;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** Laddar upp väntande GPS-punkter när telefonen får nät igen. */
public class UploadJob extends JobService {
    @Override
    public boolean onStartJob(JobParameters params) {
        new Thread(() -> {
            DriveService.endOrphanSessions(this);
            boolean ok = PhoneUploader.upload(this);
            if (ok) TripNotifier.check(this);
            jobFinished(params, !ok && PhoneUploader.configured(this));
        }, "korjournal-upload").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) { return true; }
}
