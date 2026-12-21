package app.papaleguas.browser;

import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.text.TextUtils;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Verificador seguro de atualizações do aplicativo Papaléguas.
 * - Consulta apenas o manifesto JSON oficial em https://papaleguas.app/api/android-app/version.
 * - Não solicita REQUEST_INSTALL_PACKAGES nem usa PackageInstaller interno; quando há nova versão,
 *   abre o link oficial HTTPS no navegador padrão do Android para decisão do usuário.
 */
public final class AppUpdater {

    private static final String VERSION_ENDPOINT = "https://papaleguas.app/api/android-app/version";
    private static final String OFFICIAL_DOWNLOAD_URL = "https://papaleguas.app/papaleguas.apk";

    private static final AtomicBoolean sChecking = new AtomicBoolean(false);
    private static volatile long sLastCheckMs = 0L;
    private static volatile long sDismissedVersionCode = 0L;

    private AppUpdater() {}

    @SuppressWarnings("deprecation")
    public static long getInstalledVersionCode(Context ctx) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= 28) {
                return pi.getLongVersionCode();
            }
            return pi.versionCode;
        } catch (Throwable ignored) {
            return 1L;
        }
    }

    public static String getInstalledVersionName(Context ctx) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            return pi.versionName != null ? pi.versionName : "1.0.6";
        } catch (Throwable ignored) {
            return "1.0.6";
        }
    }

    public static void checkForUpdate(final MainActivity activity, final boolean userInitiated) {
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) return;
        long now = System.currentTimeMillis();
        if (!userInitiated && (now - sLastCheckMs) < 6 * 60 * 60 * 1000L) {
            return;
        }
        if (!sChecking.compareAndSet(false, true)) {
            if (userInitiated) {
                showToastOnUi(activity, "Verificando atualização...");
            }
            return;
        }
        sLastCheckMs = now;

        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject meta = fetchVersionJson();
                    if (meta == null || !meta.optBoolean("ok", false)) {
                        if (userInitiated) {
                            showToastOnUi(activity, "Não foi possível verificar atualização agora.");
                        }
                        return;
                    }

                    final long remoteCode = meta.optLong("versionCode", 0L);
                    final String remoteName = meta.optString("versionName", "");
                    final String rawUrl = meta.optString("apkUrl", OFFICIAL_DOWNLOAD_URL);
                    final String safeUrl = sanitizeOfficialDownloadUrl(rawUrl);
                    final String changelog = meta.optString("changelog", "Melhorias de segurança, desempenho e estabilidade.");

                    long localCode = getInstalledVersionCode(activity);
                    if (remoteCode <= localCode) {
                        if (userInitiated) {
                            showToastOnUi(activity, "Papaléguas já está na versão mais recente (v" + getInstalledVersionName(activity) + ").");
                        }
                        return;
                    }

                    if (!userInitiated && sDismissedVersionCode == remoteCode) {
                        return;
                    }

                    if (activity.isFinishing() || activity.isDestroyed()) return;

                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (activity.isFinishing() || activity.isDestroyed()) return;
                            showUpdateAvailableDialog(activity, remoteCode, remoteName, changelog, safeUrl);
                        }
                    });
                } catch (Throwable ignored) {
                    if (userInitiated) {
                        showToastOnUi(activity, "Erro ao verificar atualização.");
                    }
                } finally {
                    sChecking.set(false);
                }
            }
        }, "PapaleguasVersionCheck").start();
    }

    private static String sanitizeOfficialDownloadUrl(String candidate) {
        if (TextUtils.isEmpty(candidate)) return OFFICIAL_DOWNLOAD_URL;
        try {
            Uri uri = Uri.parse(candidate.trim());
            if ("https".equalsIgnoreCase(uri.getScheme())
                    && "papaleguas.app".equalsIgnoreCase(uri.getHost())) {
                return uri.toString();
            }
        } catch (Throwable ignored) {}
        return OFFICIAL_DOWNLOAD_URL;
    }

    private static void showUpdateAvailableDialog(
            final MainActivity activity,
            final long remoteCode,
            final String remoteName,
            final String changelog,
            final String downloadUrl
    ) {
        try {
            new AlertDialog.Builder(activity)
                    .setTitle("⚡ Nova versão disponível (v" + remoteName + ")")
                    .setMessage("Há uma atualização oficial do Papaléguas disponível.\n\n" + changelog + "\n\nDeseja abrir a página de download no navegador?")
                    .setCancelable(true)
                    .setPositiveButton("Baixar no navegador", new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            try {
                                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(downloadUrl));
                                intent.addCategory(Intent.CATEGORY_BROWSABLE);
                                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                                activity.startActivity(intent);
                            } catch (Throwable err) {
                                showToastOnUi(activity, "Não foi possível abrir o navegador.");
                            }
                        }
                    })
                    .setNegativeButton("Depois", new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            sDismissedVersionCode = remoteCode;
                        }
                    })
                    .show();
        } catch (Throwable ignored) {}
    }

    private static JSONObject fetchVersionJson() {
        HttpURLConnection conn = null;
        InputStream in = null;
        try {
            URL url = new URL(VERSION_ENDPOINT + "?t=" + System.currentTimeMillis());
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Cache-Control", "no-cache");
            conn.setRequestProperty("User-Agent", "PapaleguasAndroidApp/1.0");
            if (conn.getResponseCode() != 200) return null;
            in = new BufferedInputStream(conn.getInputStream());
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            return new JSONObject(baos.toString("UTF-8"));
        } catch (Throwable ignored) {
            return null;
        } finally {
            try { if (in != null) in.close(); } catch (Throwable ignored) {}
            if (conn != null) conn.disconnect();
        }
    }

    private static void showToastOnUi(final MainActivity activity, final String text) {
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) return;
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Toast.makeText(activity, text, Toast.LENGTH_SHORT).show();
                } catch (Throwable ignored) {}
            }
        });
    }
}
