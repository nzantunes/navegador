package app.papaleguas.browser;

import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.Context;

/**
 * Desativado intencionalmente: o APK não executa mais envios em segundo plano.
 * Apenas cancela eventuais jobs antigos de versões anteriores.
 */
public final class EdgeAiJobService extends JobService {

    private static final int JOB_ID = 4190;

    public static void cancelScheduled(Context ctx) {
        if (ctx == null) return;
        try {
            JobScheduler js = (JobScheduler) ctx.getApplicationContext().getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js != null) js.cancel(JOB_ID);
        } catch (Throwable ignored) {}
    }

    public static void schedulePeriodic(Context ctx) {
        cancelScheduled(ctx);
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        try { jobFinished(params, false); } catch (Throwable ignored) {}
        return false;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }
}
