package app.papaleguas.browser;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.DownloadManager;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.drawable.Icon;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkInfo;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.speech.RecognizerIntent;
import android.text.TextUtils;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Activity principal do aplicativo Android nativo Papaléguas.
 * - Identidade oficial Papaléguas na tela inicial, barra de tarefas (Apps Recentes) e player em 2º plano.
 * - Mantém reprodução em segundo plano e com tela apagada via KeepAliveWebView + MediaPlaybackService.
 * - Suporte a tela cheia nativa, downloads via DownloadManager e compartilhamento nativo do Android.
 */
public class MainActivity extends Activity implements MediaPlaybackService.ActionListener {

    private static final String DEFAULT_URL = "https://papaleguas.app/?app=android&native_apk=1";
    private static final String CHAT_URL = "https://papaleguas.app/chat?app=android&native_apk=1";
    private static final int REQ_NOTIF_PERMISSION = 4001;
    private static final int REQ_FILE_CHOOSER = 4002;
    private static final int REQ_RECORD_AUDIO = 4003;
    private static final int REQ_VOICE_RECOGNITION = 4004;

    private FrameLayout rootContainer;
    private KeepAliveWebView webView;
    private LocalAiEngine localAiEngine;
    private EdgeAiHelper foregroundNeuronHelper = null;
    private volatile boolean startedInChatMode = false;
    private volatile boolean isBundledOfflineChatLoaded = false;
    private View customFullscreenView = null;
    private WebChromeClient.CustomViewCallback customViewCallback = null;
    private ValueCallback<Uri[]> pendingFileCallback = null;
    private PermissionRequest pendingWebAudioPermRequest = null;

    private volatile boolean isMediaActive = false;
    private volatile boolean isVoicePromptActive = false;
    private volatile boolean isTrustedMainFrame = true;
    private boolean notifRequestedOnPlay = false;
    private Intent lastMediaServiceIntent = null;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.setStatusBarColor(0xFF0B0D14);
        window.setNavigationBarColor(0xFF0B0D14);

        startedInChatMode = isChatLaunchIntent(getIntent());
        applyTaskManagerBranding(startedInChatMode);
        requestNotificationPermissionIfNeeded();

        localAiEngine = new LocalAiEngine(this, new LocalAiEngine.EventListener() {
            @Override
            public void onEvent(JSONObject payload) {
                dispatchLocalAiEventToWebView(payload);
            }
        });
        localAiEngine.ensureBundledModelInstalledAsync();

        rootContainer = new FrameLayout(this);
        rootContainer.setBackgroundColor(0xFF0B0D14);
        rootContainer.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        webView = new KeepAliveWebView(this);
        webView.setBackgroundColor(0xFF0B0D14);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        configureWebView(webView);
        rootContainer.addView(webView);
        setContentView(rootContainer);

        // Zero segundo plano: cancela qualquer job/serviço antigo e mantém o Mini Neurônio só com o app aberto
        EdgeAiJobService.cancelScheduled(this);
        try { stopService(new Intent(this, EdgeAiBackgroundService.class)); } catch (Throwable ignored) {}
        foregroundNeuronHelper = new EdgeAiHelper(this);

        MediaPlaybackService.setActionListener(this);

        String targetUrl = resolveInitialUrl(getIntent());
        if (startedInChatMode && !isNetworkAvailable()) {
            if (!loadBundledOfflineChat(webView)) {
                webView.loadUrl(targetUrl);
            }
        } else {
            webView.loadUrl(targetUrl);
        }

        webView.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (shouldRunBackgroundOtaCheck()) {
                    AppUpdater.checkForUpdate(MainActivity.this, false);
                }
            }
        }, 4000L);
    }

    private void applyTaskManagerBranding(boolean isChat) {
        try {
            String label = getString(isChat ? R.string.chat_app_name : R.string.app_name);
            int iconRes = isChat ? R.mipmap.ic_chat_launcher : R.mipmap.ic_launcher;
            int fgRes = isChat ? R.mipmap.ic_chat_launcher_foreground : R.mipmap.ic_launcher_foreground;
            ActivityManager.TaskDescription td;
            if (Build.VERSION.SDK_INT >= 28) {
                td = new ActivityManager.TaskDescription(
                        label,
                        iconRes,
                        0xFF0B0D14
                );
            } else {
                Bitmap icon = BitmapFactory.decodeResource(getResources(), fgRes);
                td = new ActivityManager.TaskDescription(
                        label,
                        icon,
                        0xFF0B0D14
                );
            }
            setTaskDescription(td);
        } catch (Throwable ignored) {}
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF_PERMISSION);
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIF_PERMISSION
                && grantResults != null
                && grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            if (isMediaActive && lastMediaServiceIntent != null) {
                try {
                    if (Build.VERSION.SDK_INT >= 26 && !MediaPlaybackService.isRunning()) {
                        startForegroundService(lastMediaServiceIntent);
                    } else {
                        startService(lastMediaServiceIntent);
                    }
                } catch (Throwable ignored) {}
            }
            return;
        }
        if (requestCode == REQ_RECORD_AUDIO) {
            final PermissionRequest pendingReq = pendingWebAudioPermRequest;
            pendingWebAudioPermRequest = null;
            final boolean granted = grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (pendingReq != null) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            if (granted) {
                                pendingReq.grant(pendingReq.getResources());
                            } else {
                                pendingReq.deny();
                            }
                        } catch (Throwable ignored) {}
                    }
                });
            }
        }
    }

    private boolean isChatLaunchIntent(Intent intent) {
        if (intent == null) return false;
        try {
            if (intent.getComponent() != null) {
                String cls = intent.getComponent().getClassName();
                if (cls != null && cls.endsWith("ChatLauncherActivity")) return true;
            }
            if (Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null) {
                String s = intent.getData().toString();
                if (s != null && s.contains("/chat")) return true;
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private String resolveInitialUrl(Intent intent) {
        if (isChatLaunchIntent(intent)) {
            return CHAT_URL;
        }
        if (intent != null && Intent.ACTION_VIEW.equals(intent.getAction())) {
            Uri data = intent.getData();
            if (data != null && "papaleguas.app".equalsIgnoreCase(data.getHost())) {
                String s = data.toString();
                if (!s.contains("native_apk=")) {
                    s += (s.contains("?") ? "&" : "?") + "app=android&native_apk=1";
                }
                return s;
            }
        }
        return DEFAULT_URL;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent == null || webView == null) return;
        boolean wantsChat = isChatLaunchIntent(intent);
        if (wantsChat) {
            startedInChatMode = false;
            applyTaskManagerBranding(false);
            webView.loadUrl(DEFAULT_URL);
            return;
        }
        if (Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null) {
            String url = resolveInitialUrl(intent);
            if (!TextUtils.isEmpty(url)) {
                startedInChatMode = false;
                applyTaskManagerBranding(false);
                webView.loadUrl(url.contains("/chat") ? DEFAULT_URL : url);
            }
            return;
        }
        if (Intent.ACTION_MAIN.equals(intent.getAction())) {
            startedInChatMode = false;
            applyTaskManagerBranding(false);
            String curUrl = webView.getUrl();
            if (curUrl != null && curUrl.contains("/chat")) {
                webView.loadUrl(DEFAULT_URL);
            }
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @SuppressWarnings("deprecation")
    private void configureWebView(KeepAliveWebView wv) {
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        if (Build.VERSION.SDK_INT >= 26) {
            s.setSafeBrowsingEnabled(true);
        }
        s.setCacheMode(isNetworkAvailable() ? WebSettings.LOAD_DEFAULT : WebSettings.LOAD_CACHE_ELSE_NETWORK);

        String ua = s.getUserAgentString();
        if (ua == null) ua = "";
        // Mantém UA mobile compatível com YouTube/PWA e adiciona marcador PapaleguasAndroidApp
        ua = ua.replace("; wv)", ")").replace("Version/4.0 ", "");
        if (!ua.contains("PapaleguasAndroidApp")) {
            ua = ua + " PapaleguasAndroidApp/1.0";
        }
        s.setUserAgentString(ua);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(wv, true);

        installServiceWorkerPplWasmInterceptor();

        wv.addJavascriptInterface(new PapaleguasJsBridge(), "PapaleguasAndroid");

        wv.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                try {
                    if (isBundledOfflineChatLoaded && (TextUtils.isEmpty(url)
                            || url.startsWith("data:")
                            || url.startsWith("about:")
                            || url.startsWith("https://papaleguas.app/chat"))) {
                        isTrustedMainFrame = true;
                        return;
                    }
                    if (url != null && url.startsWith("http")) {
                        isBundledOfflineChatLoaded = false;
                    }
                    isTrustedMainFrame = isPapaleguasUri(Uri.parse(url));
                } catch (Throwable ignored) {
                    isTrustedMainFrame = isBundledOfflineChatLoaded;
                }
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (request != null && request.getUrl() != null) {
                    Uri reqUri = request.getUrl();
                    WebResourceResponse wasmResp = openBundledPplWasmResponse(reqUri);
                    if (wasmResp != null) {
                        return wasmResp;
                    }
                    if (!request.isForMainFrame() && isBlockedAdOrPopunderHost(reqUri)) {
                        return new WebResourceResponse(
                                "text/plain",
                                "utf-8",
                                204,
                                "No Content",
                                Collections.<String, String>emptyMap(),
                                new ByteArrayInputStream(new byte[0])
                        );
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                if (isBlockedAdOrPopunderHost(uri)) {
                    return true;
                }
                String pathLower = uri.getPath() != null ? uri.getPath().toLowerCase(Locale.US) : "";
                if (request.isForMainFrame() && !isPapaleguasUri(uri)
                        && (pathLower.endsWith(".js") || pathLower.endsWith(".mjs"))) {
                    return true;
                }
                String scheme = uri.getScheme();
                if ("https".equalsIgnoreCase(scheme)) {
                    return false;
                }
                if ("http".equalsIgnoreCase(scheme)) {
                    // Somente abre HTTP externo no navegador do sistema (WebView exige HTTPS)
                    try {
                        Intent ext = new Intent(Intent.ACTION_VIEW, uri);
                        ext.addCategory(Intent.CATEGORY_BROWSABLE);
                        ext.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(ext);
                    } catch (Throwable ignored) {}
                    return true;
                }
                // Apenas esquemas externos seguros na allowlist (sem Intent.parseUri arbitrário)
                if ("mailto".equalsIgnoreCase(scheme)
                        || "tel".equalsIgnoreCase(scheme)
                        || "sms".equalsIgnoreCase(scheme)
                        || "whatsapp".equalsIgnoreCase(scheme)
                        || "tg".equalsIgnoreCase(scheme)) {
                    try {
                        Intent ext = new Intent(Intent.ACTION_VIEW, uri);
                        ext.addCategory(Intent.CATEGORY_BROWSABLE);
                        ext.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(ext);
                    } catch (Throwable ignored) {}
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    showOfflineFallback(view);
                }
            }
        });

        wv.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customFullscreenView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                FrameLayout holder = new FrameLayout(MainActivity.this) {
                    @Override
                    protected void onWindowVisibilityChanged(int visibility) {
                        if (visibility != View.VISIBLE && isMediaActive) {
                            super.onWindowVisibilityChanged(View.VISIBLE);
                            return;
                        }
                        super.onWindowVisibilityChanged(visibility);
                    }

                    @Override
                    protected void onVisibilityChanged(View changedView, int visibility) {
                        if (changedView == this && visibility != View.VISIBLE && isMediaActive) {
                            super.onVisibilityChanged(changedView, View.VISIBLE);
                            return;
                        }
                        super.onVisibilityChanged(changedView, visibility);
                    }
                };
                holder.setBackgroundColor(Color.BLACK);
                holder.addView(view, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                ));
                customFullscreenView = holder;
                customViewCallback = callback;
                rootContainer.addView(customFullscreenView, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                ));
                // Nunca definir webView como View.GONE: mantém o KeepAliveWebView sempre ativo por trás do holder opaco!
                setImmersiveFullscreen(true);
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR);
            }

            @Override
            public void onHideCustomView() {
                exitCustomFullscreen();
            }

            @Override
            public Bitmap getDefaultVideoPoster() {
                Bitmap poster = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
                poster.eraseColor(0xFF0B0D14);
                return poster;
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                if (request == null) return;
                Uri origin = request.getOrigin();
                final boolean isPapaleguas = isPapaleguasUri(origin);
                final boolean isTrustedMedia = isPapaleguas || isTrustedMediaUri(origin);
                if (isPapaleguas) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                String[] reqRes = request.getResources();
                                boolean needsAudio = false;
                                if (reqRes != null) {
                                    for (String r : reqRes) {
                                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) {
                                            needsAudio = true;
                                            break;
                                        }
                                    }
                                }
                                if (needsAudio && Build.VERSION.SDK_INT >= 23
                                        && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                                    if (pendingWebAudioPermRequest != null) {
                                        try { pendingWebAudioPermRequest.deny(); } catch (Throwable ignored) {}
                                    }
                                    pendingWebAudioPermRequest = request;
                                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_RECORD_AUDIO);
                                    return;
                                }
                                request.grant(reqRes);
                            } catch (Throwable ignored) {
                                request.deny();
                            }
                        }
                    });
                } else if (isTrustedMedia) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                String[] reqRes = request.getResources();
                                boolean hasProtectedMedia = false;
                                if (reqRes != null) {
                                    for (String r : reqRes) {
                                        if (PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID.equals(r)) {
                                            hasProtectedMedia = true;
                                            break;
                                        }
                                    }
                                }
                                if (hasProtectedMedia) {
                                    request.grant(new String[]{PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID});
                                } else {
                                    request.deny();
                                }
                            } catch (Throwable ignored) {
                                request.deny();
                            }
                        }
                    });
                } else {
                    request.deny();
                }
            }

            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                if (pendingFileCallback != null) {
                    pendingFileCallback.onReceiveValue(null);
                }
                pendingFileCallback = filePathCallback;
                try {
                    Intent intent = fileChooserParams.createIntent();
                    startActivityForResult(intent, REQ_FILE_CHOOSER);
                    return true;
                } catch (Throwable e) {
                    pendingFileCallback = null;
                    return false;
                }
            }
        });

        wv.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                if (TextUtils.isEmpty(url)) return;
                try {
                    DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                    String filename = URLUtil.guessFileName(url, contentDisposition, mimetype);
                    req.setMimeType(mimetype);
                    String cookies = CookieManager.getInstance().getCookie(url);
                    if (!TextUtils.isEmpty(cookies)) req.addRequestHeader("Cookie", cookies);
                    if (!TextUtils.isEmpty(userAgent)) req.addRequestHeader("User-Agent", userAgent);
                    req.setTitle(filename);
                    req.setDescription("Baixando via Papaléguas...");
                    req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
                    DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                    if (dm != null) {
                        dm.enqueue(req);
                        Toast.makeText(MainActivity.this, "Baixando: " + filename, Toast.LENGTH_SHORT).show();
                    }
                } catch (Throwable e) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Throwable ignored) {}
                }
            }
        });
    }

    private void installServiceWorkerPplWasmInterceptor() {
        if (Build.VERSION.SDK_INT < 24) return;
        try {
            ServiceWorkerController.getInstance().setServiceWorkerClient(new ServiceWorkerClient() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                    if (request != null && request.getUrl() != null) {
                        WebResourceResponse wasmResp = openBundledPplWasmResponse(request.getUrl());
                        if (wasmResp != null) {
                            return wasmResp;
                        }
                    }
                    return null;
                }
            });
        } catch (Throwable ignored) {}
    }

    private String sanitizePplModuleName(String raw) {
        if (TextUtils.isEmpty(raw)) return "";
        String trimmed = raw.trim();
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
            if (!ok) return "";
        }
        return trimmed;
    }

    private boolean isPapaleguasUri(Uri uri) {
        if (uri == null) return false;
        if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
        String host = uri.getHost();
        if (TextUtils.isEmpty(host)) return false;
        String lower = host.toLowerCase(Locale.US);
        return "papaleguas.app".equals(lower) || lower.endsWith(".papaleguas.app");
    }

    private boolean isBlockedAdOrPopunderHost(Uri uri) {
        if (uri == null) return false;
        String host = uri.getHost();
        if (TextUtils.isEmpty(host)) return false;
        String h = host.toLowerCase(Locale.US);
        if (h.endsWith(".")) h = h.substring(0, h.length() - 1);
        final String[] blocked = {
                "adsco.re", "adscore.com", "popads.net", "popcash.net",
                "propellerads.com", "clickadu.com", "exoclick.com", "juicyads.com",
                "acscdn.com", "onclickalgo.com", "highperformanceformat.com",
                "profitablegatecpm.com", "effectivegatecpm.com", "adsterra.com",
                "monetag.com", "hilltopads.com", "adcash.com", "doublepimp.com",
                "realsrv.com", "magsrv.com", "tsyndicate.com", "alwingulla.com",
                "deloplen.com"
        };
        for (String b : blocked) {
            if (h.equals(b) || h.endsWith("." + b)) return true;
        }
        return false;
    }

    private boolean isTrustedMediaUri(Uri uri) {
        if (uri == null) return false;
        if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
        String host = uri.getHost();
        if (TextUtils.isEmpty(host)) return false;
        String lower = host.toLowerCase(Locale.US);
        return "youtube.com".equals(lower) || lower.endsWith(".youtube.com")
                || "youtube-nocookie.com".equals(lower) || lower.endsWith(".youtube-nocookie.com")
                || "youtu.be".equals(lower)
                || "googlevideo.com".equals(lower) || lower.endsWith(".googlevideo.com");
    }

    private WebResourceResponse openBundledPplWasmResponse(Uri uri) {
        if (!isPapaleguasUri(uri)) return null;
        try {
            String path = uri.getPath();
            if (path == null || !path.endsWith("/api/ppl-wasm")) return null;
            String modName = sanitizePplModuleName(uri.getQueryParameter("module"));
            if (TextUtils.isEmpty(modName)) modName = "client_guard";
            InputStream is = getAssets().open("ppl-wasm/" + modName + ".ppl.wasm");
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "https://papaleguas.app");
            headers.put("Cache-Control", "public, max-age=31536000, immutable");
            headers.put("X-PPL-Source", "apk-bundled");
            return new WebResourceResponse("application/wasm", null, 200, "OK", headers, is);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private String readBundledPplWasmBase64(String moduleName) {
        String safe = sanitizePplModuleName(moduleName);
        if (TextUtils.isEmpty(safe)) return "";
        InputStream is = null;
        try {
            is = getAssets().open("ppl-wasm/" + safe + ".ppl.wasm");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = is.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
            return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        } catch (Throwable ignored) {
            return "";
        } finally {
            if (is != null) {
                try { is.close(); } catch (Throwable ignored) {}
            }
        }
    }

    private String[] listBundledPplWasmNames() {
        try {
            String[] files = getAssets().list("ppl-wasm");
            if (files == null || files.length == 0) return new String[0];
            java.util.ArrayList<String> names = new java.util.ArrayList<>();
            for (String f : files) {
                if (f != null && f.endsWith(".ppl.wasm")) {
                    names.add(f.substring(0, f.length() - ".ppl.wasm".length()));
                }
            }
            return names.toArray(new String[0]);
        } catch (Throwable ignored) {
            return new String[0];
        }
    }

    @SuppressWarnings("deprecation")
    private boolean isNetworkAvailable() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            if (Build.VERSION.SDK_INT >= 23) {
                Network net = cm.getActiveNetwork();
                if (net == null) return false;
                NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
            }
            NetworkInfo ni = cm.getActiveNetworkInfo();
            return ni != null && ni.isConnected();
        } catch (Throwable ignored) {
            return true;
        }
    }

    private boolean shouldRunBackgroundOtaCheck() {
        try {
            Intent batt = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (batt != null) {
                int level = batt.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = batt.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                int status = batt.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
                boolean charging = status == BatteryManager.BATTERY_STATUS_CHARGING
                        || status == BatteryManager.BATTERY_STATUS_FULL;
                int pct = (level >= 0 && scale > 0) ? Math.round((level * 100f) / scale) : 100;
                if (!charging && pct < 15) return false;
            }
        } catch (Throwable ignored) {}
        return isNetworkAvailable();
    }

    @SuppressWarnings("deprecation")
    private String readDeviceTelemetryJson() {
        JSONObject obj = new JSONObject();
        try {
            long totalRamMb = 4096L;
            long availRamMb = 1536L;
            boolean isLowRam = false;
            try {
                ActivityManager am = (ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
                if (am != null) {
                    ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                    am.getMemoryInfo(mi);
                    totalRamMb = Math.max(512L, mi.totalMem / (1024L * 1024L));
                    availRamMb = Math.max(0L, mi.availMem / (1024L * 1024L));
                    isLowRam = am.isLowRamDevice() || mi.lowMemory;
                }
            } catch (Throwable ignored) {}

            int batteryPct = 100;
            boolean isCharging = false;
            try {
                Intent batt = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
                if (batt != null) {
                    int level = batt.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                    int scale = batt.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                    int status = batt.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
                    if (level >= 0 && scale > 0) {
                        batteryPct = Math.max(0, Math.min(100, Math.round((level * 100f) / scale)));
                    }
                    isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING
                            || status == BatteryManager.BATTERY_STATUS_FULL;
                }
            } catch (Throwable ignored) {}

            boolean isPowerSave = false;
            try {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) isPowerSave = pm.isPowerSaveMode();
            } catch (Throwable ignored) {}

            boolean isOnline = true;
            boolean isWifi = true;
            boolean isMetered = false;
            try {
                ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    isMetered = cm.isActiveNetworkMetered();
                    if (Build.VERSION.SDK_INT >= 23) {
                        Network net = cm.getActiveNetwork();
                        if (net == null) {
                            isOnline = false;
                            isWifi = false;
                        } else {
                            NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                            isOnline = caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                            isWifi = caps != null && (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                                    || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET));
                        }
                    } else {
                        NetworkInfo ni = cm.getActiveNetworkInfo();
                        isOnline = ni != null && ni.isConnected();
                        isWifi = isOnline && ni.getType() == ConnectivityManager.TYPE_WIFI;
                    }
                }
            } catch (Throwable ignored) {}

            String[] bundled = listBundledPplWasmNames();
            JSONArray wasmArr = new JSONArray();
            for (String m : bundled) wasmArr.put(m);

            obj.put("ramMb", totalRamMb);
            obj.put("availRamMb", availRamMb);
            obj.put("isLowRam", isLowRam);
            obj.put("cpuCores", Math.max(1, Runtime.getRuntime().availableProcessors()));
            obj.put("batteryPct", batteryPct);
            obj.put("isCharging", isCharging);
            obj.put("isPowerSave", isPowerSave);
            obj.put("isOnline", isOnline);
            obj.put("isWifi", isWifi);
            obj.put("isMetered", isMetered);
            obj.put("bundledWasmCount", bundled.length);
            obj.put("bundledWasmModules", wasmArr);
            obj.put("sdkInt", Build.VERSION.SDK_INT);
        } catch (Throwable ignored) {}
        return obj.toString();
    }

    private void dispatchLocalAiEventToWebView(final JSONObject payload) {
        if (payload == null || webView == null) return;
        final String jsonArg = JSONObject.quote(payload.toString());
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView == null) return;
                String js = "(function(){try{var p=JSON.parse(" + jsonArg + ");"
                        + "if(typeof window.__onNativeLocalAiEvent==='function'){window.__onNativeLocalAiEvent(p);}"
                        + "var fr=document.querySelectorAll('iframe');"
                        + "for(var i=0;i<fr.length;i++){try{fr[i].contentWindow.postMessage({type:'native-local-ai-event',payload:p},'*');}catch(e){}}"
                        + "}catch(e){}})();";
                try {
                    webView.evaluateJavascript(js, null);
                } catch (Throwable ignored) {}
            }
        });
    }

    private boolean loadBundledOfflineChat(WebView view) {
        // Chat da Papaléguas IA removido do APK (disponível apenas no navegador web em papaleguas.app/chat).
        return false;
    }

    private void showOfflineFallback(WebView view) {
        String offlineBtn = "";
        String html = "<!DOCTYPE html><html lang='pt-BR'><head><meta charset='utf-8'/>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'/>"
                + "<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;"
                + "background:#0b0d14;color:#f1f5f9;font-family:sans-serif;text-align:center;padding:24px;}"
                + ".box{max-width:340px;background:#111827;border:1px solid rgba(56,189,248,.35);border-radius:18px;padding:24px;}"
                + "h2{margin:0 0 8px;color:#38bdf8;font-size:20px;}p{margin:0 0 18px;color:#94a3b8;font-size:14px;line-height:1.45;}"
                + "button{width:100%;background:linear-gradient(135deg,#0284c7,#10b981);color:#fff;border:0;border-radius:999px;"
                + "padding:12px 20px;font-weight:700;font-size:14px;cursor:pointer;}</style></head><body><div class='box'>"
                + "<h2>⚡ Papaléguas</h2><p>Sem conexão no momento. Verifique sua internet e tente novamente.</p>"
                + "<button onclick=\"location.href='" + DEFAULT_URL + "'\">🔄 Tentar novamente</button>"
                + offlineBtn
                + "</div></body></html>";
        view.loadDataWithBaseURL("https://papaleguas.app/", html, "text/html", "UTF-8", null);
    }

    private void exitCustomFullscreen() {
        if (customFullscreenView == null) return;
        setImmersiveFullscreen(false);
        rootContainer.removeView(customFullscreenView);
        customFullscreenView = null;
        if (customViewCallback != null) {
            try { customViewCallback.onCustomViewHidden(); } catch (Throwable ignored) {}
            customViewCallback = null;
        }
        webView.setVisibility(View.VISIBLE);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
    }

    @SuppressWarnings("deprecation")
    private void setImmersiveFullscreen(boolean enable) {
        View decor = getWindow().getDecorView();
        if (enable) {
            decor.setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            );
        } else {
            decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_CHOOSER && pendingFileCallback != null) {
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    results = new Uri[n];
                    for (int i = 0; i < n; i++) results[i] = data.getClipData().getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            pendingFileCallback.onReceiveValue(results);
            pendingFileCallback = null;
            return;
        }
        if (requestCode == REQ_VOICE_RECOGNITION) {
            isVoicePromptActive = false;
            if (resultCode == RESULT_OK && data != null) {
                ArrayList<String> matches = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                if (matches != null && !matches.isEmpty() && !TextUtils.isEmpty(matches.get(0))) {
                    deliverNativeVoiceResult(matches.get(0).trim(), "");
                    return;
                }
            }
            if (resultCode == RESULT_CANCELED) {
                deliverNativeVoiceResult("", "cancelled");
            } else {
                deliverNativeVoiceResult("", "no-match");
            }
        }
    }

    private void deliverNativeVoiceResult(final String transcript, final String errorCode) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView == null) return;
                try {
                    webView.onResume();
                    webView.resumeTimers();
                    String js = "if (typeof window.__pplDeliverNativeVoiceResult === 'function') {"
                            + " window.__pplDeliverNativeVoiceResult("
                            + JSONObject.quote(transcript == null ? "" : transcript) + ", "
                            + JSONObject.quote(errorCode == null ? "" : errorCode) + "); }";
                    webView.evaluateJavascript(js, null);
                } catch (Throwable ignored) {}
            }
        });
    }

    private boolean isSpeechRecognizerIntentAvailable() {
        try {
            Intent test = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            List<?> acts = getPackageManager().queryIntentActivities(test, 0);
            return acts != null && !acts.isEmpty();
        } catch (Throwable ignored) {
            return false;
        }
    }

    @Override
    public void onMediaAction(final String action, final long seekMs) {
        final String safeAction = (action == null ? "" : action).replace("'", "");
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView == null || isFinishing() || isDestroyed()) return;
                if ("play".equals(safeAction) || "next".equals(safeAction) || "prev".equals(safeAction)
                        || "seek".equals(safeAction) || "seekforward".equals(safeAction) || "seekbackward".equals(safeAction)) {
                    isMediaActive = true;
                    webView.setKeepAliveInBackground(true);
                    webView.onResume();
                    webView.resumeTimers();
                } else if ("pause".equals(safeAction) || "stop".equals(safeAction)) {
                    isMediaActive = false;
                    webView.setKeepAliveInBackground(false);
                }
                String js = "if (typeof window.__pplNativeMediaAction === 'function') { window.__pplNativeMediaAction('"
                        + safeAction + "', " + seekMs + "); }";
                webView.evaluateJavascript(js, null);
            }
        });
    }

    @Override
    public void onBackPressed() {
        if (customFullscreenView != null) {
            exitCustomFullscreen();
            return;
        }
        if (webView != null) {
            webView.evaluateJavascript(
                    "(function(){ if (typeof window.__pplHandleAndroidBack === 'function') { return window.__pplHandleAndroidBack() ? 'handled' : 'exit'; } return 'legacy'; })()",
                    new ValueCallback<String>() {
                        @Override
                        public void onReceiveValue(String value) {
                            if (value != null && (value.contains("handled") || value.contains("1"))) {
                                return;
                            }
                            if (value != null && value.contains("exit")) {
                                moveTaskToBack(true);
                                return;
                            }
                            if (isMediaActive) {
                                // Mídia tocando: minimiza para segundo plano sem interromper o som!
                                moveTaskToBack(true);
                            } else if (webView.canGoBack()) {
                                webView.goBack();
                            } else {
                                moveTaskToBack(true);
                            }
                        }
                    }
            );
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        isVoicePromptActive = false;
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
            webView.evaluateJavascript(
                    "if (typeof window.__pplNativeVisibilityChange === 'function') window.__pplNativeVisibilityChange(false);",
                    null
            );
        }
        if (shouldRunBackgroundOtaCheck()) {
            AppUpdater.checkForUpdate(this, false);
        }
        if (foregroundNeuronHelper != null) {
            foregroundNeuronHelper.setPausedForMedia(isMediaActive);
            foregroundNeuronHelper.start();
        }
    }

    @Override
    protected void onPause() {
        if (foregroundNeuronHelper != null) {
            foregroundNeuronHelper.stop();
        }
        if (isMediaActive && customFullscreenView != null && !isVoicePromptActive) {
            // Retorna o vídeo para o KeepAliveWebView inline antes de onStop destruir a surface de tela cheia
            exitCustomFullscreen();
        }
        if (webView != null && !isVoicePromptActive) {
            webView.evaluateJavascript(
                    "if (typeof window.__pplNativeVisibilityChange === 'function') window.__pplNativeVisibilityChange(true);",
                    null
            );
            // Enquanto houver música ou vídeo ativo, NUNCA pausa o WebView nem os timers!
            if (!isMediaActive) {
                webView.onPause();
            }
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        // Zero atividade em segundo plano após fechar o app
        EdgeAiJobService.cancelScheduled(this);
        if (foregroundNeuronHelper != null) {
            foregroundNeuronHelper.stop();
            foregroundNeuronHelper = null;
        }
        MediaPlaybackService.setActionListener(null);
        try {
            Intent stopIntent = new Intent(this, MediaPlaybackService.class);
            stopIntent.setAction(MediaPlaybackService.ACTION_STOP);
            startService(stopIntent);
        } catch (Throwable ignored) {}
        if (localAiEngine != null) {
            localAiEngine.shutdown();
            localAiEngine = null;
        }
        if (webView != null) {
            webView.setKeepAliveInBackground(false);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private class PapaleguasJsBridge {

        @JavascriptInterface
        public boolean isNativeApp() {
            return true;
        }

        @JavascriptInterface
        public String getEdgeAiStatus() {
            if (!isTrustedMainFrame) return "{\"ok\":false}";
            return EdgeAiHelper.getGlobalStatusJson();
        }

        @JavascriptInterface
        public String getLocalAiStatus() {
            if ((!isTrustedMainFrame && !isBundledOfflineChatLoaded) || localAiEngine == null) {
                return "{\"supported\":false,\"downloaded\":false,\"loaded\":false,\"downloading\":false}";
            }
            return localAiEngine.getStatusJsonString();
        }

        @JavascriptInterface
        public String pollLocalAiEvents() {
            if ((!isTrustedMainFrame && !isBundledOfflineChatLoaded) || localAiEngine == null) {
                return "[]";
            }
            return localAiEngine.pollPendingEventsJson();
        }

        @JavascriptInterface
        public void startLocalAiDownload() {
            if ((!isTrustedMainFrame && !isBundledOfflineChatLoaded) || localAiEngine == null) return;
            localAiEngine.startDownload("pro");
        }

        @JavascriptInterface
        public void startLocalAiDownloadTier(final String tier) {
            if ((!isTrustedMainFrame && !isBundledOfflineChatLoaded) || localAiEngine == null) return;
            localAiEngine.startDownload(tier);
        }

        @JavascriptInterface
        public void cancelLocalAiDownload() {
            if ((!isTrustedMainFrame && !isBundledOfflineChatLoaded) || localAiEngine == null) return;
            localAiEngine.cancelDownload();
        }

        @JavascriptInterface
        public void deleteLocalAiModel() {
            if ((!isTrustedMainFrame && !isBundledOfflineChatLoaded) || localAiEngine == null) return;
            localAiEngine.deleteModel();
        }

        @JavascriptInterface
        public void loadLocalAiModel() {
            if ((!isTrustedMainFrame && !isBundledOfflineChatLoaded) || localAiEngine == null) return;
            localAiEngine.loadModelAsync();
        }

        @JavascriptInterface
        public void unloadLocalAiModel() {
            if ((!isTrustedMainFrame && !isBundledOfflineChatLoaded) || localAiEngine == null) return;
            localAiEngine.unloadModelAsync();
        }

        @JavascriptInterface
        public boolean startLocalAiChatStream(final String reqId, final String message, final String historyJson, final String uiLang) {
            return false;
        }

        @JavascriptInterface
        public void stopLocalAiGeneration() {
            if (localAiEngine != null) localAiEngine.stopGeneration();
        }

        @JavascriptInterface
        public void openChat() {
            // Chat removido do APK — mantido apenas no navegador web.
        }

        @JavascriptInterface
        public void openOfflineChatPage() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (webView != null) {
                        startedInChatMode = true;
                        applyTaskManagerBranding(true);
                        loadBundledOfflineChat(webView);
                    }
                }
            });
        }

        @JavascriptInterface
        public boolean supportsPinChatShortcut() {
            if (Build.VERSION.SDK_INT < 26) return false;
            try {
                ShortcutManager sm = getSystemService(ShortcutManager.class);
                return sm != null && sm.isRequestPinShortcutSupported();
            } catch (Throwable t) {
                return false;
            }
        }

        @JavascriptInterface
        public void pinChatShortcut() {
            if (!isTrustedMainFrame || Build.VERSION.SDK_INT < 26) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        ShortcutManager sm = getSystemService(ShortcutManager.class);
                        if (sm == null || !sm.isRequestPinShortcutSupported()) return;
                        Intent launch = new Intent(Intent.ACTION_VIEW, Uri.parse(CHAT_URL));
                        launch.setClass(MainActivity.this, MainActivity.class);
                        ShortcutInfo info = new ShortcutInfo.Builder(MainActivity.this, "papaleguas_ai_chat_pin")
                                .setShortLabel(getString(R.string.chat_app_name))
                                .setLongLabel(getString(R.string.shortcut_chat_long))
                                .setIcon(Icon.createWithResource(MainActivity.this, R.mipmap.ic_chat_launcher))
                                .setIntent(launch)
                                .build();
                        sm.requestPinShortcut(info, null);
                    } catch (Throwable ignored) {}
                }
            });
        }

        @JavascriptInterface
        public String getAppVersion() {
            return AppUpdater.getInstalledVersionName(MainActivity.this);
        }

        @JavascriptInterface
        public long getAppVersionCode() {
            return AppUpdater.getInstalledVersionCode(MainActivity.this);
        }

        @JavascriptInterface
        public boolean supportsInAppUpdate() {
            return false;
        }

        @JavascriptInterface
        public void checkForAppUpdate() {
            if (!isTrustedMainFrame) return;
            AppUpdater.checkForUpdate(MainActivity.this, true);
        }

        @JavascriptInterface
        public String getNotificationStatus() {
            if (!isTrustedMainFrame) return "{}";
            try {
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                boolean enabled = nm == null || nm.areNotificationsEnabled();
                boolean permGranted = true;
                if (Build.VERSION.SDK_INT >= 33) {
                    permGranted = checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
                }
                JSONObject res = new JSONObject();
                res.put("version", AppUpdater.getInstalledVersionName(MainActivity.this));
                res.put("versionCode", AppUpdater.getInstalledVersionCode(MainActivity.this));
                res.put("enabled", enabled);
                res.put("permGranted", permGranted);
                res.put("serviceRunning", MediaPlaybackService.isRunning());
                res.put("foregroundStarted", MediaPlaybackService.isForegroundStarted());
                res.put("lastError", MediaPlaybackService.getLastError());
                return res.toString();
            } catch (Throwable t) {
                return "{\"enabled\":true,\"permGranted\":true}";
            }
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            if (!isTrustedMainFrame) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent();
                        if (Build.VERSION.SDK_INT >= 26) {
                            intent.setAction(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                            intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                        } else {
                            intent.setAction(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                            intent.setData(Uri.fromParts("package", getPackageName(), null));
                        }
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                    } catch (Throwable ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void updateMediaState(final String jsonPayload) {
            if (!isTrustedMainFrame || TextUtils.isEmpty(jsonPayload)) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        JSONObject obj = new JSONObject(jsonPayload);
                        String title = obj.optString("title", "Papaléguas");
                        String artist = obj.optString("artist", "Papaléguas Player");
                        String album = obj.optString("album", "Papaléguas");
                        String artworkUrl = obj.optString("artworkUrl", "");
                        boolean isPlaying = obj.optBoolean("isPlaying", false);
                        long posMs = Math.round(Math.max(0.0, obj.optDouble("positionSec", 0.0)) * 1000.0);
                        long durMs = Math.round(Math.max(0.0, obj.optDouble("durationSec", 0.0)) * 1000.0);

                        isMediaActive = isPlaying;
                        if (webView != null) {
                            webView.setKeepAliveInBackground(isPlaying);
                        }

                        if (isPlaying && !notifRequestedOnPlay) {
                            notifRequestedOnPlay = true;
                            requestNotificationPermissionIfNeeded();
                        }

                        // Evita iniciar o serviço em 2º plano apenas para reportar pausa quando nada tocou ainda
                        if (!isPlaying && !MediaPlaybackService.isRunning()) {
                            return;
                        }

                        Intent svc = new Intent(MainActivity.this, MediaPlaybackService.class);
                        svc.setAction(MediaPlaybackService.ACTION_UPDATE);
                        svc.putExtra(MediaPlaybackService.EXTRA_TITLE, title);
                        svc.putExtra(MediaPlaybackService.EXTRA_ARTIST, artist);
                        svc.putExtra(MediaPlaybackService.EXTRA_ALBUM, album);
                        svc.putExtra(MediaPlaybackService.EXTRA_ARTWORK_URL, artworkUrl);
                        svc.putExtra(MediaPlaybackService.EXTRA_IS_PLAYING, isPlaying);
                        svc.putExtra(MediaPlaybackService.EXTRA_POSITION_MS, posMs);
                        svc.putExtra(MediaPlaybackService.EXTRA_DURATION_MS, durMs);
                        lastMediaServiceIntent = svc;

                        if (Build.VERSION.SDK_INT >= 26 && isPlaying && !MediaPlaybackService.isRunning()) {
                            startForegroundService(svc);
                        } else {
                            try {
                                startService(svc);
                            } catch (IllegalStateException bgErr) {
                                if (Build.VERSION.SDK_INT >= 26 && isPlaying) {
                                    startForegroundService(svc);
                                }
                            }
                        }
                    } catch (Throwable ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void clearMediaState() {
            if (!isTrustedMainFrame) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    isMediaActive = false;
                    if (webView != null) {
                        webView.setKeepAliveInBackground(false);
                    }
                    try {
                        Intent svc = new Intent(MainActivity.this, MediaPlaybackService.class);
                        svc.setAction(MediaPlaybackService.ACTION_STOP);
                        startService(svc);
                    } catch (Throwable ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void share(final String title, final String text, final String url) {
            if (!isTrustedMainFrame) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        String body = TextUtils.isEmpty(text) ? "" : text;
                        if (!TextUtils.isEmpty(url)) {
                            body = TextUtils.isEmpty(body) ? url : (body + "\n" + url);
                        }
                        Intent send = new Intent(Intent.ACTION_SEND);
                        send.setType("text/plain");
                        if (!TextUtils.isEmpty(title)) send.putExtra(Intent.EXTRA_SUBJECT, title);
                        send.putExtra(Intent.EXTRA_TEXT, body);
                        startActivity(Intent.createChooser(send, "Compartilhar via Papaléguas"));
                    } catch (Throwable ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void openExternalUrl(final String url) {
            if (!isTrustedMainFrame || TextUtils.isEmpty(url)) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Uri parsed = Uri.parse(url.trim());
                        String scheme = parsed.getScheme();
                        if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) return;
                        Intent i = new Intent(Intent.ACTION_VIEW, parsed);
                        i.addCategory(Intent.CATEGORY_BROWSABLE);
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                    } catch (Throwable ignored) {}
                }
            });
        }

        @JavascriptInterface
        public String getBundledWasmBase64(final String moduleName) {
            if (!isTrustedMainFrame) return "";
            return readBundledPplWasmBase64(moduleName);
        }

        @JavascriptInterface
        public String listBundledWasmModules() {
            if (!isTrustedMainFrame) return "[]";
            JSONArray arr = new JSONArray();
            for (String name : listBundledPplWasmNames()) {
                arr.put(name);
            }
            return arr.toString();
        }

        @JavascriptInterface
        public String getDeviceTelemetry() {
            if (!isTrustedMainFrame) return "{}";
            return readDeviceTelemetryJson();
        }

        @JavascriptInterface
        public void setWebViewCacheMode(final int mode) {
            if (!isTrustedMainFrame) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (webView == null) return;
                    try {
                        int target = WebSettings.LOAD_DEFAULT;
                        if (mode == 1) target = WebSettings.LOAD_CACHE_ELSE_NETWORK;
                        else if (mode == 2) target = WebSettings.LOAD_CACHE_ONLY;
                        webView.getSettings().setCacheMode(target);
                    } catch (Throwable ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void setFullscreenMode(final boolean enable) {
            if (!isTrustedMainFrame) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        setImmersiveFullscreen(enable);
                        setRequestedOrientation(enable
                                ? ActivityInfo.SCREEN_ORIENTATION_SENSOR
                                : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                    } catch (Throwable ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void vibrate(final int ms) {
            if (!isTrustedMainFrame) return;
            try {
                Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                if (v == null) return;
                int dur = Math.max(5, Math.min(200, ms));
                if (Build.VERSION.SDK_INT >= 26) {
                    v.vibrate(VibrationEffect.createOneShot(dur, VibrationEffect.DEFAULT_AMPLITUDE));
                } else {
                    v.vibrate(dur);
                }
            } catch (Throwable ignored) {}
        }

        @JavascriptInterface
        public boolean supportsNativeVoice() {
            return isSpeechRecognizerIntentAvailable();
        }

        @JavascriptInterface
        public boolean hasRecordAudioPermission() {
            if (Build.VERSION.SDK_INT < 23) return true;
            return checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface
        public void requestRecordAudioPermission() {
            if (!isTrustedMainFrame) return;
            if (Build.VERSION.SDK_INT >= 23
                    && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_RECORD_AUDIO);
                        } catch (Throwable ignored) {}
                    }
                });
            }
        }

        @JavascriptInterface
        public void startVoiceRecognition(final String lang, final String promptText) {
            if (!isTrustedMainFrame) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                        String effectiveLang = TextUtils.isEmpty(lang) ? "pt-BR" : lang.trim();
                        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, effectiveLang);
                        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, effectiveLang);
                        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
                        intent.putExtra(
                                RecognizerIntent.EXTRA_PROMPT,
                                TextUtils.isEmpty(promptText) ? "Fale o que deseja buscar no Papaléguas..." : promptText
                        );
                        isVoicePromptActive = true;
                        startActivityForResult(intent, REQ_VOICE_RECOGNITION);
                    } catch (Throwable err) {
                        isVoicePromptActive = false;
                        deliverNativeVoiceResult("", "unavailable");
                    }
                }
            });
        }

        @JavascriptInterface
        public void openSystemCastSettings() {
            if (!isTrustedMainFrame) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    String[] actions = new String[]{
                            Settings.ACTION_CAST_SETTINGS,
                            "android.settings.WIFI_DISPLAY_SETTINGS",
                            "com.samsung.wfd.LAUNCH_WFD_PICKER_DLG",
                            Settings.ACTION_WIRELESS_SETTINGS
                    };
                    for (String act : actions) {
                        try {
                            Intent i = new Intent(act);
                            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(i);
                            return;
                        } catch (Throwable ignored) {}
                    }
                }
            });
        }

        @JavascriptInterface
        public void scanLanTvsAsync() {
            if (!isTrustedMainFrame) return;
            new Thread(new Runnable() {
                @Override
                public void run() {
                    JSONArray out = new JSONArray();
                    WifiManager.MulticastLock mLock = null;
                    DatagramSocket sock = null;
                    try {
                        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                        if (wm != null) {
                            mLock = wm.createMulticastLock("papaleguas_ssdp");
                            mLock.setReferenceCounted(true);
                            mLock.acquire();
                        }
                        sock = new DatagramSocket();
                        sock.setSoTimeout(350);
                        InetAddress group = InetAddress.getByName("239.255.255.250");
                        String[] targets = new String[]{
                                "roku:ecp",
                                "urn:dial-multiscreen-org:service:dial:1",
                                "urn:schemas-upnp-org:device:MediaRenderer:1",
                                "ssdp:all"
                        };
                        for (String st : targets) {
                            String msg = "M-SEARCH * HTTP/1.1\r\n"
                                    + "HOST: 239.255.255.250:1900\r\n"
                                    + "MAN: \"ssdp:discover\"\r\n"
                                    + "MX: 2\r\n"
                                    + "ST: " + st + "\r\n\r\n";
                            byte[] data = msg.getBytes(StandardCharsets.UTF_8);
                            sock.send(new DatagramPacket(data, data.length, group, 1900));
                        }
                        Map<String, JSONObject> found = new LinkedHashMap<>();
                        long deadline = System.currentTimeMillis() + 2600L;
                        byte[] buf = new byte[2048];
                        while (System.currentTimeMillis() < deadline) {
                            try {
                                DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                                sock.receive(pkt);
                                String ip = pkt.getAddress() != null ? pkt.getAddress().getHostAddress() : "";
                                if (TextUtils.isEmpty(ip) || ip.startsWith("127.") || ip.contains(":")) continue;
                                String resp = new String(pkt.getData(), 0, pkt.getLength(), StandardCharsets.UTF_8);
                                String lower = resp.toLowerCase(Locale.US);
                                String loc = extractHeaderValue(resp, "LOCATION");
                                boolean isRoku = lower.contains("roku") || (loc != null && loc.contains(":8060"));
                                boolean isDial = lower.contains("dial-multiscreen") || (loc != null && (loc.contains(":8008") || loc.contains(":8009") || loc.contains(":60000")));
                                boolean isDlna = lower.contains("mediarenderer") || lower.contains("avtransport");
                                if (!isRoku && !isDial && !isDlna) continue;
                                if (found.containsKey(ip)) continue;

                                String friendly = "";
                                if (isRoku) {
                                    friendly = fetchXmlTag("http://" + ip + ":8060/query/device-info", "user-device-name");
                                    if (TextUtils.isEmpty(friendly)) friendly = fetchXmlTag("http://" + ip + ":8060/query/device-info", "friendly-device-name");
                                } else if (!TextUtils.isEmpty(loc)) {
                                    friendly = fetchXmlTag(loc, "friendlyName");
                                }

                                JSONObject dev = new JSONObject();
                                dev.put("id", (isRoku ? "roku-" : (isDial ? "cast-" : "dlna-")) + ip);
                                dev.put("ip", ip);
                                dev.put("type", isRoku ? "roku" : (isDial ? "chromecast" : "dlna"));
                                dev.put("protocol", isRoku ? "roku-ecp" : (isDial ? "dial" : "dlna"));
                                dev.put("name", TextUtils.isEmpty(friendly) ? ("Smart TV (" + ip + ")") : (friendly + " (" + ip + ")"));
                                found.put(ip, dev);
                            } catch (Throwable ignored) {}
                        }
                        for (JSONObject dev : found.values()) {
                            out.put(dev);
                        }
                    } catch (Throwable ignored) {
                    } finally {
                        if (sock != null) { try { sock.close(); } catch (Throwable ignored) {} }
                        if (mLock != null && mLock.isHeld()) { try { mLock.release(); } catch (Throwable ignored) {} }
                    }
                    final String jsonResult = out.toString();
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (webView == null) return;
                            try {
                                webView.evaluateJavascript(
                                        "if (typeof window.__pplDeliverNativeCastScan === 'function') window.__pplDeliverNativeCastScan("
                                                + JSONObject.quote(jsonResult) + ");",
                                        null
                                );
                            } catch (Throwable ignored) {}
                        }
                    });
                }
            }).start();
        }

        @JavascriptInterface
        public void castToLanTvAsync(final String ip, final String videoId, final String streamUrl, final String title) {
            if (!isTrustedMainFrame) return;
            new Thread(new Runnable() {
                @Override
                public void run() {
                    JSONObject result = new JSONObject();
                    try {
                        String cleanIp = ip == null ? "" : ip.trim();
                        String cleanVid = videoId == null ? "" : videoId.trim();
                        if (TextUtils.isEmpty(cleanIp)) {
                            result.put("success", false);
                            result.put("error", "Informe o IP da TV no seu Wi-Fi.");
                        } else {
                            boolean sent = false;
                            String msg = "";
                            String encVid = TextUtils.isEmpty(cleanVid) ? "" : URLEncoder.encode(cleanVid, "UTF-8");

                            // 1) Roku ECP (:8060/launch/837)
                            String rokuUrl = "http://" + cleanIp + ":8060/launch/837"
                                    + (TextUtils.isEmpty(encVid) ? "" : ("?contentID=" + encVid + "&contentId=" + encVid + "&mediaType=live"));
                            int rokuCode = httpPostSimple(rokuUrl, "", null);
                            if (rokuCode >= 200 && rokuCode < 300) {
                                sent = true;
                                msg = "Transmitindo na TV Roku (" + cleanIp + ")!";
                            }

                            // 2) DIAL oficial (Roku OS 14+/16+ :8060/dial/YouTube, Fire TV :8009/apps/YouTube, Smart TV :8008/apps/YouTube)
                            if (!sent) {
                                String pairingCode = TextUtils.isEmpty(cleanVid) ? "" : UUID.randomUUID().toString();
                                String dialBody = TextUtils.isEmpty(cleanVid) ? "" : ("pairingCode=" + URLEncoder.encode(pairingCode, "UTF-8") + "&v=" + encVid + "&t=0");
                                String[] dialUrls = new String[]{
                                        "http://" + cleanIp + ":8060/dial/YouTube",
                                        "http://" + cleanIp + ":8009/apps/YouTube",
                                        "http://" + cleanIp + ":8008/apps/YouTube"
                                };
                                for (String dUrl : dialUrls) {
                                    int code = httpPostSimple(dUrl, dialBody, "https://www.youtube.com");
                                    if (code >= 200 && code < 300) {
                                        sent = true;
                                        msg = "Transmitindo no YouTube da TV (" + cleanIp + ")!";
                                        if (!TextUtils.isEmpty(pairingCode) && !TextUtils.isEmpty(cleanVid)) {
                                            bindYoutubeLoungeFromApk(pairingCode, cleanVid);
                                        }
                                        break;
                                    }
                                }
                            }

                            result.put("success", sent);
                            if (sent) {
                                result.put("message", msg);
                            } else {
                                result.put("error", "Não foi possível conectar diretamente à TV " + cleanIp + ". Confirme se o celular e a TV estão no mesmo Wi-Fi.");
                            }
                        }
                    } catch (Throwable err) {
                        try {
                            result.put("success", false);
                            result.put("error", "Falha ao transmitir: " + err.getMessage());
                        } catch (Throwable ignored) {}
                    }
                    final String jsonRes = result.toString();
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (webView == null) return;
                            try {
                                webView.evaluateJavascript(
                                        "if (typeof window.__pplDeliverNativeCastResult === 'function') window.__pplDeliverNativeCastResult("
                                                + JSONObject.quote(jsonRes) + ");",
                                        null
                                );
                            } catch (Throwable ignored) {}
                        }
                    });
                }
            }).start();
        }
    }

    private String extractHeaderValue(String raw, String headerName) {
        if (TextUtils.isEmpty(raw)) return "";
        String[] lines = raw.split("\r?\n");
        String prefix = headerName.toLowerCase(Locale.US) + ":";
        for (String line : lines) {
            if (line.toLowerCase(Locale.US).startsWith(prefix)) {
                return line.substring(prefix.length()).trim();
            }
        }
        return "";
    }

    private String fetchXmlTag(String urlStr, String tag) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setConnectTimeout(1200);
            conn.setReadTimeout(1200);
            conn.setRequestMethod("GET");
            if (conn.getResponseCode() >= 400) return "";
            InputStream is = conn.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[1024];
            int n;
            while ((n = is.read(buf)) > 0 && out.size() < 24576) {
                out.write(buf, 0, n);
            }
            String xml = new String(out.toByteArray(), StandardCharsets.UTF_8);
            Matcher m = Pattern.compile("<" + tag + "[^>]*>([^<]+)</" + tag + ">", Pattern.CASE_INSENSITIVE).matcher(xml);
            if (m.find()) return m.group(1).trim();
        } catch (Throwable ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return "";
    }

    private int httpPostSimple(String urlStr, String body, String origin) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setConnectTimeout(2200);
            conn.setReadTimeout(2200);
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            if (!TextUtils.isEmpty(origin)) {
                conn.setRequestProperty("Origin", origin);
            }
            conn.setRequestProperty("Content-Type", "text/plain; charset=utf-8");
            byte[] bytes = body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            OutputStream os = conn.getOutputStream();
            if (bytes.length > 0) os.write(bytes);
            os.flush();
            os.close();
            return conn.getResponseCode();
        } catch (Throwable ignored) {
            return -1;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void bindYoutubeLoungeFromApk(final String pairingCode, final String videoId) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    String token = "";
                    for (int i = 0; i < 6; i++) {
                        Thread.sleep(i == 0 ? 1100L : 850L);
                        HttpURLConnection c = null;
                        try {
                            c = (HttpURLConnection) new URL("https://www.youtube.com/api/lounge/pairing/get_screen?pairing_code=" + URLEncoder.encode(pairingCode, "UTF-8")).openConnection();
                            c.setConnectTimeout(3000);
                            c.setReadTimeout(3000);
                            if (c.getResponseCode() == 200) {
                                InputStream is = c.getInputStream();
                                ByteArrayOutputStream out = new ByteArrayOutputStream();
                                byte[] b = new byte[1024];
                                int n;
                                while ((n = is.read(b)) > 0) out.write(b, 0, n);
                                JSONObject obj = new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
                                JSONObject screen = obj.optJSONObject("screen");
                                if (screen != null && !TextUtils.isEmpty(screen.optString("loungeToken"))) {
                                    token = screen.optString("loungeToken");
                                    break;
                                }
                            }
                        } catch (Throwable ignored) {
                        } finally {
                            if (c != null) c.disconnect();
                        }
                    }
                    if (TextUtils.isEmpty(token)) return;
                    String bindUrl = "https://www.youtube.com/api/lounge/bc/bind?device=REMOTE_CONTROL&id=papaleguas&name=Papaleguas&app=youtube-desktop&mdx-version=3&loungeIdToken="
                            + URLEncoder.encode(token, "UTF-8") + "&VER=8&v=2&RID=1&CVER=1";
                    String form = "count=1&ofs=0&req0__sc=setPlaylist&req0_videoId=" + URLEncoder.encode(videoId, "UTF-8") + "&req0_currentTime=0&req0_currentIndex=0";
                    HttpURLConnection c2 = null;
                    try {
                        c2 = (HttpURLConnection) new URL(bindUrl).openConnection();
                        c2.setConnectTimeout(3500);
                        c2.setReadTimeout(3500);
                        c2.setRequestMethod("POST");
                        c2.setDoOutput(true);
                        c2.setRequestProperty("Origin", "https://www.youtube.com");
                        c2.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=utf-8");
                        byte[] fb = form.getBytes(StandardCharsets.UTF_8);
                        c2.setFixedLengthStreamingMode(fb.length);
                        OutputStream os = c2.getOutputStream();
                        os.write(fb);
                        os.flush();
                        os.close();
                        c2.getResponseCode();
                    } finally {
                        if (c2 != null) c2.disconnect();
                    }
                } catch (Throwable ignored) {}
            }
        }).start();
    }
}
