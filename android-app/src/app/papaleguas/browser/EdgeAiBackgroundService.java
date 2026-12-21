package app.papaleguas.browser;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * Serviço persistente de 2º plano (dataSync) do Papaléguas Edge AI.
 * Continua rodando mesmo após o usuário fechar a janela do app (stopWithTask="false" + START_STICKY),
 * mantendo notificação silenciosa e discreta (IMPORTANCE_MIN) com opção de pausar.
 */
public final class EdgeAiBackgroundService extends Service {

    public static final String CHANNEL_ID = "papaleguas_edge_ai_bg_v1";
    public static final int NOTIF_ID = 4109;
    public static final String ACTION_START = "app.papaleguas.browser.EDGE_AI_START";
    public static final String ACTION_STOP = "app.papaleguas.browser.EDGE_AI_STOP";

    private EdgeAiHelper helper = null;

    public static void ensureStarted(Context ctx) {
        if (ctx == null) return;
        try {
            Intent i = new Intent(ctx.getApplicationContext(), EdgeAiBackgroundService.class);
            i.setAction(ACTION_START);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.getApplicationContext().startForegroundService(i);
            } else {
                ctx.getApplicationContext().startService(i);
            }
        } catch (Throwable ignored) {}
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createSilentChannel();
        startAsForeground();
        helper = new EdgeAiHelper(this);
        helper.start();
        EdgeAiJobService.schedulePeriodic(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            if (helper != null) helper.stop();
            try { stopForeground(true); } catch (Throwable ignored) {}
            stopSelf();
            return START_NOT_STICKY;
        }
        startAsForeground();
        if (helper == null) {
            helper = new EdgeAiHelper(this);
        }
        helper.start();
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // Garante continuidade via JobScheduler mesmo em fabricantes agressivos (Xiaomi / Realme)
        EdgeAiJobService.schedulePeriodic(this);
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        if (helper != null) {
            try { helper.stop(); } catch (Throwable ignored) {}
            helper = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createSilentChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                if (nm == null) return;
                NotificationChannel ch = new NotificationChannel(
                        CHANNEL_ID,
                        "Sincronização Papaléguas IA",
                        NotificationManager.IMPORTANCE_MIN
                );
                ch.setDescription("Sincronização leve em 2º plano no Wi-Fi para melhorar a Papaléguas IA.");
                ch.setShowBadge(false);
                ch.setSound(null, null);
                ch.enableVibration(false);
                nm.createNotificationChannel(ch);
            } catch (Throwable ignored) {}
        }
    }

    private void startAsForeground() {
        try {
            Intent openIntent = new Intent(this, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            PendingIntent contentPi = PendingIntent.getActivity(this, 410, openIntent, piFlags);

            Intent stopIntent = new Intent(this, EdgeAiBackgroundService.class);
            stopIntent.setAction(ACTION_STOP);
            PendingIntent stopPi = PendingIntent.getService(this, 411, stopIntent, piFlags);

            Notification.Builder nb = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? new Notification.Builder(this, CHANNEL_ID)
                    : new Notification.Builder(this);

            nb.setSmallIcon(R.drawable.ic_stat_papaleguas)
                    .setContentTitle("Papaléguas IA ativa em 2º plano")
                    .setContentText("Contribuindo no Wi-Fi (bateria protegida)")
                    .setOngoing(true)
                    .setContentIntent(contentPi)
                    .addAction(0, "Pausar", stopPi);

            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                nb.setPriority(Notification.PRIORITY_MIN);
            }

            Notification notif = nb.build();
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIF_ID, notif);
            }
        } catch (Throwable ignored) {}
    }
}
