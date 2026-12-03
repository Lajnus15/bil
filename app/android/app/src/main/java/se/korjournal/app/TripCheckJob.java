package se.korjournal.app;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** Frågar servern efter nyss avslutade resor en stund efter att beaconen försvunnit (notisen efter resan). */
public class TripCheckJob extends JobService {
    static final int MAX_ATTEMPTS = 8;

    @Override
    public boolean onStartJob(JobParameters params) {
        int attempt = params.getExtras().getInt("attempt", 0);
        new Thread(() -> {
            boolean open = TripNotifier.check(this);
            // Resan är inte avslutad än (bilen står still med motorn igång, eller servern väntar): försök igen.
            if (open && attempt < MAX_ATTEMPTS) TripNotifier.scheduleCheck(this, 5 * 60_000, attempt + 1);
            jobFinished(params, false);
        }, "korjournal-tripcheck").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) { return true; }
}
