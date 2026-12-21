package app.papaleguas.browser;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.Icon;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.text.TextUtils;
import android.view.KeyEvent;

import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Serviço em primeiro plano nativo (foregroundServiceType=mediaPlayback) do Papaléguas.
 * Mantém a MediaSession oficial do Android com o ícone do Papaléguas na barra de status,
 * central de notificações, tela de bloqueio, controles Bluetooth e gerenciador de tarefas.
 */
public class MediaPlaybackService extends Service {

    public static final String CHANNEL_ID = "papaleguas_media_playback_v2";
    private static final String LEGACY_CHANNEL_ID = "papaleguas_media_playback";
    public static final int NOTIFICATION_ID = 7701;

    public static final String ACTION_UPDATE = "app.papaleguas.browser.ACTION_UPDATE";
    public static final String ACTION_PLAY = "app.papaleguas.browser.ACTION_PLAY";
    public static final String ACTION_PAUSE = "app.papaleguas.browser.ACTION_PAUSE";
    public static final String ACTION_TOGGLE = "app.papaleguas.browser.ACTION_TOGGLE";
    public static final String ACTION_NEXT = "app.papaleguas.browser.ACTION_NEXT";
    public static final String ACTION_PREV = "app.papaleguas.browser.ACTION_PREV";
    public static final String ACTION_STOP = "app.papaleguas.browser.ACTION_STOP";

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";
    public static final String EXTRA_ALBUM = "album";
    public static final String EXTRA_ARTWORK_URL = "artworkUrl";
    public static final String EXTRA_IS_PLAYING = "isPlaying";
    public static final String EXTRA_POSITION_MS = "positionMs";
    public static final String EXTRA_DURATION_MS = "durationMs";

    public interface ActionListener {
        void onMediaAction(String action, long seekMs);
    }

    private static WeakReference<ActionListener> sActionListener = new WeakReference<>(null);
    private static volatile boolean sIsRunning = false;
    private static volatile boolean sIsForeground = false;
    private static volatile String sLastError = "";

    public static void setActionListener(ActionListener listener) {
        sActionListener = new WeakReference<>(listener);
    }

    public static boolean isRunning() {
        return sIsRunning;
    }

    public static boolean isForegroundStarted() {
        return sIsForeground;
    }

    public static String getLastError() {
        return sLastError;
    }

    private MediaSession mediaSession;
    private NotificationManager notificationManager;
    private PowerManager.WakeLock wakeLock;
    private boolean noisyReceiverRegistered = false;
    private boolean isForegroundStarted = false;

    private String currentTitle = "Papaléguas";
    private String currentArtist = "Papaléguas Player";
    private String currentAlbum = "Papaléguas";
    private String currentArtworkUrl = "";
    private Bitmap currentArtwork = null;
    private Bitmap fallbackArtwork = null;
    private boolean currentIsPlaying = false;
    private long currentPositionMs = 0L;
    private long currentDurationMs = 0L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService artworkExecutor = Executors.newSingleThreadExecutor();
    private final Map<String, Bitmap> artworkCache = new LinkedHashMap<String, Bitmap>(8, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Bitmap> eldest) {
            return size() > 6;
        }
    };

    private final BroadcastReceiver noisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                if (currentIsPlaying) {
                    currentIsPlaying = false;
                    dispatchToWeb("pause", -1);
                    updateSessionAndNotification();
                }
            }
        }
    };

    // Nota importante: NÃO chamar AudioManager.requestAudioFocus() aqui.
    // O Chromium WebView já gerencia o AudioFocus nativamente para os elementos <audio>/<video>
    // do BaixaTube e do Música. Pedir AUDIOFOCUS_GAIN no Service envia AUDIOFOCUS_LOSS para
    // o próprio WebView e pausa imediatamente a reprodução!

    private Bitmap decodeFallbackArtwork() {
        try {
            Bitmap fg = BitmapFactory.decodeResource(getResources(), R.mipmap.ic_launcher_foreground);
            if (fg != null) return fg;
        } catch (Throwable ignored) {}
        try {
            Drawable d = getResources().getDrawable(R.mipmap.ic_launcher, getTheme());
            if (d != null) {
                Bitmap bmp = Bitmap.createBitmap(256, 256, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(bmp);
                d.setBounds(0, 0, canvas.getWidth(), canvas.getHeight());
                d.draw(canvas);
                return bmp;
            }
        } catch (Throwable ignored) {}
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        sIsRunning = true;
        notificationManager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        createNotificationChannel();

        fallbackArtwork = decodeFallbackArtwork();

        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Papaleguas::MediaWakeLock");
            wakeLock.setReferenceCounted(false);
        }

        mediaSession = new MediaSession(this, "PapaleguasMediaSession");
        mediaSession.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        try {
            Intent openIntent = new Intent(this, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent sessionActivity = PendingIntent.getActivity(this, 0, openIntent, pendingFlags());
            mediaSession.setSessionActivity(sessionActivity);
        } catch (Throwable ignored) {}
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                currentIsPlaying = true;
                acquireWakeLock();
                dispatchToWeb("play", -1);
                updateSessionAndNotification();
            }

            @Override
            public void onPause() {
                currentIsPlaying = false;
                releaseWakeLock();
                dispatchToWeb("pause", -1);
                updateSessionAndNotification();
            }

            @Override
            public void onSkipToNext() {
                dispatchToWeb("next", -1);
            }

            @Override
            public void onSkipToPrevious() {
                dispatchToWeb("prev", -1);
            }

            @Override
            public void onSeekTo(long pos) {
                currentPositionMs = Math.max(0L, pos);
                dispatchToWeb("seek", currentPositionMs);
                updatePlaybackStateOnly();
            }

            @Override
            public void onFastForward() {
                dispatchToWeb("seekforward", -1);
            }

            @Override
            public void onRewind() {
                dispatchToWeb("seekbackward", -1);
            }

            @Override
            public void onStop() {
                dispatchToWeb("stop", -1);
                stopPlaybackAndSelf();
            }
        });
        mediaSession.setActive(true);

        IntentFilter noisyFilter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(noisyReceiver, noisyFilter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(noisyReceiver, noisyFilter);
            }
            noisyReceiverRegistered = true;
        } catch (Throwable ignored) {}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        if (Intent.ACTION_MEDIA_BUTTON.equals(action)) {
            try {
                KeyEvent ke = intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                if (ke != null && ke.getAction() == KeyEvent.ACTION_DOWN) {
                    int code = ke.getKeyCode();
                    if (code == KeyEvent.KEYCODE_MEDIA_PLAY) {
                        currentIsPlaying = true;
                        acquireWakeLock();
                        dispatchToWeb("play", -1);
                        updateSessionAndNotification();
                    } else if (code == KeyEvent.KEYCODE_MEDIA_PAUSE) {
                        currentIsPlaying = false;
                        releaseWakeLock();
                        dispatchToWeb("pause", -1);
                        updateSessionAndNotification();
                    } else if (code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || code == KeyEvent.KEYCODE_HEADSETHOOK) {
                        currentIsPlaying = !currentIsPlaying;
                        if (currentIsPlaying) {
                            acquireWakeLock();
                            dispatchToWeb("play", -1);
                        } else {
                            releaseWakeLock();
                            dispatchToWeb("pause", -1);
                        }
                        updateSessionAndNotification();
                    } else if (code == KeyEvent.KEYCODE_MEDIA_NEXT) {
                        dispatchToWeb("next", -1);
                    } else if (code == KeyEvent.KEYCODE_MEDIA_PREVIOUS) {
                        dispatchToWeb("prev", -1);
                    } else if (code == KeyEvent.KEYCODE_MEDIA_STOP) {
                        dispatchToWeb("stop", -1);
                        stopPlaybackAndSelf();
                        return START_NOT_STICKY;
                    }
                }
            } catch (Throwable ignored) {}
            return START_STICKY;
        }
        if (ACTION_STOP.equals(action)) {
            if (intent.getBooleanExtra("fromNotification", false)) {
                dispatchToWeb("stop", -1);
            }
            stopPlaybackAndSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_PLAY.equals(action)) {
            currentIsPlaying = true;
            acquireWakeLock();
            dispatchToWeb("play", -1);
            updateSessionAndNotification();
            return START_STICKY;
        }
        if (ACTION_PAUSE.equals(action)) {
            currentIsPlaying = false;
            releaseWakeLock();
            dispatchToWeb("pause", -1);
            updateSessionAndNotification();
            return START_STICKY;
        }
        if (ACTION_TOGGLE.equals(action)) {
            currentIsPlaying = !currentIsPlaying;
            if (currentIsPlaying) {
                acquireWakeLock();
                dispatchToWeb("play", -1);
            } else {
                releaseWakeLock();
                dispatchToWeb("pause", -1);
            }
            updateSessionAndNotification();
            return START_STICKY;
        }
        if (ACTION_NEXT.equals(action)) {
            dispatchToWeb("next", -1);
            return START_STICKY;
        }
        if (ACTION_PREV.equals(action)) {
            dispatchToWeb("prev", -1);
            return START_STICKY;
        }

        // ACTION_UPDATE (vindo do JS bridge do WebView)
        String title = intent.getStringExtra(EXTRA_TITLE);
        String artist = intent.getStringExtra(EXTRA_ARTIST);
        String album = intent.getStringExtra(EXTRA_ALBUM);
        String artUrl = intent.getStringExtra(EXTRA_ARTWORK_URL);
        boolean playing = intent.getBooleanExtra(EXTRA_IS_PLAYING, false);
        long posMs = intent.getLongExtra(EXTRA_POSITION_MS, 0L);
        long durMs = intent.getLongExtra(EXTRA_DURATION_MS, 0L);

        if (!TextUtils.isEmpty(title)) currentTitle = title;
        if (!TextUtils.isEmpty(artist)) currentArtist = artist;
        currentAlbum = TextUtils.isEmpty(album) ? "Papaléguas" : album;
        currentIsPlaying = playing;
        currentPositionMs = Math.max(0L, posMs);
        currentDurationMs = Math.max(0L, durMs);

        if (currentIsPlaying) {
            acquireWakeLock();
        } else {
            releaseWakeLock();
        }

        if (artUrl != null && !artUrl.equals(currentArtworkUrl)) {
            currentArtworkUrl = artUrl;
            if (TextUtils.isEmpty(artUrl)) {
                currentArtwork = fallbackArtwork;
            } else {
                Bitmap cached;
                synchronized (artworkCache) {
                    cached = artworkCache.get(artUrl);
                }
                if (cached != null && !cached.isRecycled()) {
                    currentArtwork = cached;
                } else {
                    loadArtworkAsync(artUrl);
                }
            }
        }

        updateSessionAndNotification();
        return START_STICKY;
    }

    private void loadArtworkAsync(final String urlStr) {
        artworkExecutor.execute(new Runnable() {
            @Override
            public void run() {
                Bitmap bmp = fetchScaledBitmap(urlStr, 384);
                if (bmp == null) return;
                synchronized (artworkCache) {
                    artworkCache.put(urlStr, bmp);
                }
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        if (urlStr.equals(currentArtworkUrl) && mediaSession != null) {
                            currentArtwork = bmp;
                            updateSessionAndNotification();
                        }
                    }
                });
            }
        });
    }

    private Bitmap fetchScaledBitmap(String urlStr, int maxDim) {
        HttpURLConnection conn = null;
        InputStream in = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(6000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", "PapaleguasAndroidApp/1.0");
            if (conn.getResponseCode() != 200) return null;
            in = conn.getInputStream();
            Bitmap raw = BitmapFactory.decodeStream(in);
            if (raw == null) return null;
            int w = raw.getWidth();
            int h = raw.getHeight();
            if (w <= maxDim && h <= maxDim) return raw;
            float scale = Math.min((float) maxDim / w, (float) maxDim / h);
            int nw = Math.max(1, Math.round(w * scale));
            int nh = Math.max(1, Math.round(h * scale));
            Bitmap scaled = Bitmap.createScaledBitmap(raw, nw, nh, true);
            if (scaled != raw) raw.recycle();
            return scaled;
        } catch (Throwable ignored) {
            return null;
        } finally {
            try { if (in != null) in.close(); } catch (Throwable ignored) {}
            if (conn != null) conn.disconnect();
        }
    }

    private void updatePlaybackStateOnly() {
        if (mediaSession == null) return;
        long actions = PlaybackState.ACTION_PLAY
                | PlaybackState.ACTION_PAUSE
                | PlaybackState.ACTION_PLAY_PAUSE
                | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                | PlaybackState.ACTION_SKIP_TO_NEXT
                | PlaybackState.ACTION_SEEK_TO
                | PlaybackState.ACTION_STOP;
        int state = currentIsPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
        float speed = currentIsPlaying ? 1.0f : 0.0f;
        PlaybackState pbState = new PlaybackState.Builder()
                .setActions(actions)
                .setState(state, currentPositionMs, speed, SystemClock.elapsedRealtime())
                .build();
        mediaSession.setPlaybackState(pbState);
    }

    private void updateSessionAndNotification() {
        if (mediaSession == null) return;
        Bitmap art = (currentArtwork != null && !currentArtwork.isRecycled()) ? currentArtwork : fallbackArtwork;

        MediaMetadata.Builder metaBuilder = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE, currentTitle)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, currentArtist)
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE, currentArtist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, currentAlbum);
        if (currentDurationMs > 0) {
            metaBuilder.putLong(MediaMetadata.METADATA_KEY_DURATION, currentDurationMs);
        }
        if (art != null) {
            metaBuilder.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
            metaBuilder.putBitmap(MediaMetadata.METADATA_KEY_ART, art);
            metaBuilder.putBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON, art);
        }
        mediaSession.setMetadata(metaBuilder.build());
        updatePlaybackStateOnly();
        mediaSession.setActive(true);

        Notification notification = buildNotification(art);
        try {
            if (!isForegroundStarted || currentIsPlaying) {
                if (Build.VERSION.SDK_INT >= 29) {
                    startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                } else {
                    startForeground(NOTIFICATION_ID, notification);
                }
                isForegroundStarted = true;
                sIsForeground = true;
                sLastError = "";
            } else if (notificationManager != null) {
                notificationManager.notify(NOTIFICATION_ID, notification);
            }
        } catch (Throwable t) {
            sLastError = t.getClass().getSimpleName() + ": " + String.valueOf(t.getMessage());
            if (notificationManager != null) {
                try { notificationManager.notify(NOTIFICATION_ID, notification); } catch (Throwable ignored2) {}
            }
        }
    }

    private Notification buildNotification(Bitmap art) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
                this, 0, openIntent, pendingFlags()
        );

        PendingIntent prevIntent = serviceActionIntent(ACTION_PREV, 1, false);
        PendingIntent playPauseIntent = serviceActionIntent(currentIsPlaying ? ACTION_PAUSE : ACTION_PLAY, 2, false);
        PendingIntent nextIntent = serviceActionIntent(ACTION_NEXT, 3, false);
        PendingIntent stopIntent = serviceActionIntent(ACTION_STOP, 4, true);

        Notification.Builder builder = (Build.VERSION.SDK_INT >= 26)
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        Notification.MediaStyle mediaStyle = new Notification.MediaStyle()
                .setMediaSession(mediaSession.getSessionToken())
                .setShowActionsInCompactView(0, 1, 2);

        builder.setSmallIcon(R.drawable.ic_stat_papaleguas)
                .setContentTitle(currentTitle)
                .setContentText(currentArtist)
                .setSubText(getString(R.string.app_name))
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setContentIntent(contentIntent)
                .setDeleteIntent(stopIntent)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setShowWhen(false)
                .setOngoing(currentIsPlaying)
                .setOnlyAlertOnce(true)
                .setColor(0xFF0B0D14)
                .setStyle(mediaStyle);

        if (Build.VERSION.SDK_INT >= 26) {
            builder.setColorized(true);
        }
        if (Build.VERSION.SDK_INT >= 31) {
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }
        if (art != null) {
            builder.setLargeIcon(art);
        }

        builder.addAction(new Notification.Action.Builder(
                Icon.createWithResource(this, R.drawable.ic_notif_prev), "Anterior", prevIntent).build());
        builder.addAction(new Notification.Action.Builder(
                Icon.createWithResource(this, currentIsPlaying ? R.drawable.ic_notif_pause : R.drawable.ic_notif_play),
                currentIsPlaying ? "Pausar" : "Reproduzir", playPauseIntent).build());
        builder.addAction(new Notification.Action.Builder(
                Icon.createWithResource(this, R.drawable.ic_notif_next), "Próxima", nextIntent).build());
        builder.addAction(new Notification.Action.Builder(
                Icon.createWithResource(this, R.drawable.ic_notif_close), "Fechar", stopIntent).build());

        return builder.build();
    }

    private PendingIntent serviceActionIntent(String action, int reqCode, boolean fromNotif) {
        Intent i = new Intent(this, MediaPlaybackService.class);
        i.setAction(action);
        if (fromNotif) i.putExtra("fromNotification", true);
        return PendingIntent.getService(this, reqCode, i, pendingFlags());
    }

    private int pendingFlags() {
        return PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26 && notificationManager != null) {
            // Remove canal legado IMPORTANCE_LOW (ocultado na tela de bloqueio em Xiaomi HyperOS / MIUI)
            try { notificationManager.deleteNotificationChannel(LEGACY_CHANNEL_ID); } catch (Throwable ignored) {}
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    getString(R.string.media_channel_name),
                    NotificationManager.IMPORTANCE_DEFAULT
            );
            ch.setDescription(getString(R.string.media_channel_desc));
            ch.setSound(null, null);
            ch.enableVibration(false);
            ch.enableLights(false);
            ch.setShowBadge(false);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            notificationManager.createNotificationChannel(ch);
        }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(6 * 60 * 60 * 1000L);
            }
        } catch (Throwable ignored) {}
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {}
    }

    private void dispatchToWeb(final String action, final long seekMs) {
        final ActionListener listener = sActionListener.get();
        if (listener == null) return;
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                listener.onMediaAction(action, seekMs);
            }
        });
    }

    private void stopPlaybackAndSelf() {
        currentIsPlaying = false;
        sIsRunning = false;
        sIsForeground = false;
        releaseWakeLock();
        if (mediaSession != null) {
            try {
                mediaSession.setPlaybackState(new PlaybackState.Builder()
                        .setState(PlaybackState.STATE_STOPPED, 0L, 0f)
                        .build());
                mediaSession.setActive(false);
            } catch (Throwable ignored) {}
        }
        try {
            if (Build.VERSION.SDK_INT >= 24) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Throwable ignored) {}
        isForegroundStarted = false;
        if (notificationManager != null) {
            try { notificationManager.cancel(NOTIFICATION_ID); } catch (Throwable ignored) {}
        }
        stopSelf();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        dispatchToWeb("stop", -1);
        stopPlaybackAndSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        sIsRunning = false;
        sIsForeground = false;
        releaseWakeLock();
        if (noisyReceiverRegistered) {
            try { unregisterReceiver(noisyReceiver); } catch (Throwable ignored) {}
            noisyReceiverRegistered = false;
        }
        if (mediaSession != null) {
            try {
                mediaSession.setActive(false);
                mediaSession.release();
            } catch (Throwable ignored) {}
            mediaSession = null;
        }
        artworkExecutor.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
