package app.papaleguas.browser;

import android.app.ActivityManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.text.TextUtils;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Motor Nativo ARM64 NEON da Papaléguas IA (C11 via JNI libpapaleguas_ai.so).
 * - Baixa o modelo .pplmodel completo (com retomada HTTP 206 Range) para o armazenamento privado do app.
 * - Carrega na RAM nativa e mede tempo de carregamento + velocidade em tok/s.
 * - Gera respostas em streaming UTF-8 100% offline no processador do celular.
 */
public final class LocalAiEngine {

    public interface EventListener {
        void onEvent(JSONObject payload);
    }

    private static final String PREFS = "papaleguas_local_ai_prefs";
    private static final String KEY_TIER = "model_tier";
    private static final String KEY_TOTAL_BYTES = "model_total_bytes";
    private static final String MODEL_BASE_URL = "https://papaleguas.app/api/android-app/offline-model";
    private static final String MODEL_FILE_NAME = "papaleguas_local.pplmodel";
    private static final String PART_FILE_NAME = "papaleguas_local.pplmodel.part";
    private static final String BUNDLED_ASSET_PATH = "models/papaleguas.pplmodel";

    private static volatile boolean jniLoaded = false;
    private static volatile String jniError = "";

    static {
        if (isArm64SupportedStatic()) {
            try {
                System.loadLibrary("papaleguas_ai");
                jniLoaded = true;
            } catch (Throwable t) {
                jniLoaded = false;
                jniError = t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName();
            }
        }
    }

    private static native boolean nativeLoadModel(String path);
    private static native void nativeUnloadModel();
    private static native boolean nativeIsReady();
    private static native byte[] nativeGetModelInfoBytes();
    private static native byte[] nativeSetProfileBytes(String mode);
    private static native boolean nativeStreamStart(byte[] promptBytes, long maxTokens, double temperature, double topP);
    private static native byte[] nativeStreamNextBytes();
    private static native double nativeLastSpeedTps();
    private static native void nativeSetSampling(double repeatPenalty, double freqPenalty, double presencePenalty, double minP, long topK);

    private final Context appCtx;
    private final EventListener listener;
    private final ExecutorService downloadExec = Executors.newSingleThreadExecutor();
    private final ExecutorService inferExec = Executors.newSingleThreadExecutor();
    private final AtomicBoolean downloading = new AtomicBoolean(false);
    private final AtomicBoolean extractingBundled = new AtomicBoolean(false);
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);
    private final AtomicBoolean generating = new AtomicBoolean(false);
    private final AtomicBoolean stopGenRequested = new AtomicBoolean(false);
    private final Object modelLock = new Object();
    private final Object extractWaitLock = new Object();
    private final Object eventQueueLock = new Object();
    private final java.util.ArrayList<JSONObject> pendingEvents = new java.util.ArrayList<JSONObject>();
    private final java.util.concurrent.atomic.AtomicLong eventSeq = new java.util.concurrent.atomic.AtomicLong(0L);

    private volatile long totalBytesExpected = 0L;
    private volatile long bundledAssetBytes = 0L;
    private volatile long lastLoadTimeMs = 0L;
    private volatile double lastTps = 0.0;
    private volatile String lastError = "";
    private volatile String activeTier = "lite";

    public LocalAiEngine(Context ctx, EventListener listener) {
        this.appCtx = ctx.getApplicationContext();
        this.listener = listener;
        SharedPreferences sp = appCtx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        this.bundledAssetBytes = detectBundledAssetLength();
        this.activeTier = sp.getString(KEY_TIER, bundledAssetBytes > 0L ? "lite" : "pro");
        this.totalBytesExpected = sp.getLong(KEY_TOTAL_BYTES, bundledAssetBytes);
    }

    private long detectBundledAssetLength() {
        try {
            android.content.res.AssetFileDescriptor afd = appCtx.getAssets().openFd(BUNDLED_ASSET_PATH);
            if (afd != null) {
                long len = afd.getLength();
                afd.close();
                if (len > (1024L * 1024L)) return len;
            }
        } catch (Throwable ignored) {}
        InputStream testIn = null;
        try {
            testIn = appCtx.getAssets().open(BUNDLED_ASSET_PATH);
            byte[] magic = new byte[4];
            int n = testIn.read(magic);
            if (n == 4 && magic[0] == 'P' && magic[1] == 'P' && magic[2] == 'L' && magic[3] == 'M') {
                return 310902976L;
            }
        } catch (Throwable ignored) {
        } finally {
            try { if (testIn != null) testIn.close(); } catch (Throwable ignored) {}
        }
        return 0L;
    }

    public boolean hasBundledModelInApk() {
        return bundledAssetBytes > (1024L * 1024L);
    }

    public void ensureBundledModelInstalledAsync() {
        if (!isSupported() || !hasBundledModelInApk()) return;
        if (isModelDownloaded()) {
            loadModelAsync();
            return;
        }
        if (!extractingBundled.compareAndSet(false, true)) return;
        totalBytesExpected = bundledAssetBytes;
        activeTier = "lite";
        lastError = "";
        emitEvent("download_progress", null);

        downloadExec.execute(new Runnable() {
            @Override
            public void run() {
                InputStream in = null;
                FileOutputStream fos = null;
                try {
                    File partFile = getPartFile();
                    File finalFile = getModelFile();
                    in = new BufferedInputStream(appCtx.getAssets().open(BUNDLED_ASSET_PATH), 262144);
                    fos = new FileOutputStream(partFile, false);
                    byte[] buf = new byte[262144];
                    long copied = 0L;
                    long lastEmit = 0L;
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        fos.write(buf, 0, read);
                        copied += read;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit >= 250L) {
                            lastEmit = now;
                            emitEvent("download_progress", null);
                        }
                    }
                    fos.flush();
                    fos.close();
                    fos = null;
                    if (finalFile.exists()) finalFile.delete();
                    if (!partFile.renameTo(finalFile)) {
                        throw new Exception("Falha ao concluir extração da IA embutida no APK.");
                    }
                    totalBytesExpected = finalFile.length();
                    appCtx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                            .putString(KEY_TIER, "lite")
                            .putLong(KEY_TOTAL_BYTES, totalBytesExpected)
                            .apply();
                    extractingBundled.set(false);
                    emitEvent("download_done", null);
                    loadModelAsync();
                } catch (Throwable t) {
                    lastError = t.getMessage() != null ? t.getMessage() : "Erro ao extrair IA embutida no APK.";
                    extractingBundled.set(false);
                    emitEvent("download_error", null);
                } finally {
                    try { if (fos != null) fos.close(); } catch (Throwable ignored) {}
                    try { if (in != null) in.close(); } catch (Throwable ignored) {}
                    synchronized (extractWaitLock) {
                        extractWaitLock.notifyAll();
                    }
                }
            }
        });
    }

    private static boolean isArm64SupportedStatic() {
        try {
            if (Build.SUPPORTED_64_BIT_ABIS != null) {
                for (String abi : Build.SUPPORTED_64_BIT_ABIS) {
                    if ("arm64-v8a".equalsIgnoreCase(abi)) return true;
                }
            }
            if (Build.SUPPORTED_ABIS != null) {
                for (String abi : Build.SUPPORTED_ABIS) {
                    if ("arm64-v8a".equalsIgnoreCase(abi)) return true;
                }
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private static String primaryAbi() {
        try {
            if (Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0) {
                return Build.SUPPORTED_ABIS[0];
            }
        } catch (Throwable ignored) {}
        return "unknown";
    }

    public boolean isSupported() {
        return isArm64SupportedStatic() && jniLoaded;
    }

    private File getModelsDir() {
        File dir = new File(appCtx.getFilesDir(), "models");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private File getModelFile() {
        return new File(getModelsDir(), MODEL_FILE_NAME);
    }

    private File getPartFile() {
        return new File(getModelsDir(), PART_FILE_NAME);
    }

    public boolean isModelDownloaded() {
        File f = getModelFile();
        return f.exists() && f.isFile() && f.length() > (1024L * 1024L);
    }

    public boolean isModelLoaded() {
        if (!isSupported()) return false;
        try {
            return nativeIsReady();
        } catch (Throwable t) {
            return false;
        }
    }

    private long[] readRamMb() {
        long totalMb = 4096L;
        long availMb = 1536L;
        try {
            ActivityManager am = (ActivityManager) appCtx.getSystemService(Context.ACTIVITY_SERVICE);
            if (am != null) {
                ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(mi);
                if (mi.totalMem > 0) totalMb = mi.totalMem / (1024L * 1024L);
                if (mi.availMem > 0) availMb = mi.availMem / (1024L * 1024L);
            }
        } catch (Throwable ignored) {}
        return new long[]{totalMb, availMb};
    }

    public JSONObject buildStatusJson() {
        JSONObject obj = new JSONObject();
        try {
            File mf = getModelFile();
            File pf = getPartFile();
            boolean dlDone = isModelDownloaded();
            boolean isExt = extractingBundled.get();
            boolean isDl = downloading.get() || isExt;
            long curBytes = dlDone ? mf.length() : (pf.exists() ? pf.length() : 0L);
            long totBytes = dlDone ? mf.length() : Math.max(totalBytesExpected, Math.max(bundledAssetBytes, curBytes));
            int pct = 0;
            if (dlDone) {
                pct = 100;
            } else if (totBytes > 0) {
                pct = (int) Math.max(0, Math.min(99, (curBytes * 100L) / totBytes));
            }
            long[] ram = readRamMb();
            int cpuCores = Math.max(1, Runtime.getRuntime().availableProcessors());
            String manuf = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
            String mdl = Build.MODEL != null ? Build.MODEL.trim() : "Android";
            String deviceModel = (!manuf.isEmpty() && !mdl.toLowerCase(Locale.US).startsWith(manuf.toLowerCase(Locale.US)))
                    ? (manuf + " " + mdl)
                    : mdl;
            String socModel = Build.HARDWARE != null ? Build.HARDWARE : "";
            if (Build.VERSION.SDK_INT >= 31 && Build.SOC_MODEL != null && !Build.SOC_MODEL.trim().isEmpty()) {
                socModel = Build.SOC_MODEL.trim();
            }
            String recTier;
            String recReason;
            if (!isSupported()) {
                recTier = "cloud";
                recReason = "Processador 32-bit (" + primaryAbi() + ") — usar modo leve/nuvem.";
            } else if (ram[0] >= 7400L && cpuCores >= 6) {
                recTier = "max";
                recReason = String.format(Locale.US, "%s (%.1f GB RAM, %d núcleos) aguenta a versão Completa 3B com alta qualidade.", deviceModel, ram[0] / 1024.0, cpuCores);
            } else if (ram[0] >= 5100L && cpuCores >= 4) {
                recTier = "pro";
                recReason = String.format(Locale.US, "%s (%.1f GB RAM, %d núcleos) tem equilíbrio ideal na versão Pro 1.5B.", deviceModel, ram[0] / 1024.0, cpuCores);
            } else {
                recTier = "lite";
                recReason = String.format(Locale.US, "%s (%.1f GB RAM, %d núcleos) roda mais fluido na versão Leve 0.5B sem travar.", deviceModel, ram[0] / 1024.0, cpuCores);
            }
            obj.put("supported", isSupported());
            obj.put("jniLoaded", jniLoaded);
            obj.put("bundledInApk", hasBundledModelInApk());
            obj.put("extractingBundled", isExt);
            obj.put("abi", primaryAbi());
            obj.put("deviceModel", deviceModel);
            obj.put("socModel", socModel);
            obj.put("cpuCores", cpuCores);
            obj.put("androidSdk", Build.VERSION.SDK_INT);
            obj.put("recommendedTier", recTier);
            obj.put("recommendReason", recReason);
            obj.put("totalRamMb", ram[0]);
            obj.put("availRamMb", ram[1]);
            obj.put("downloaded", dlDone);
            obj.put("downloading", isDl);
            obj.put("loaded", isModelLoaded());
            obj.put("generating", generating.get());
            obj.put("tier", activeTier);
            obj.put("downloadedMb", Math.round((curBytes / (1024.0 * 1024.0)) * 10.0) / 10.0);
            obj.put("totalMb", Math.round((totBytes / (1024.0 * 1024.0)) * 10.0) / 10.0);
            obj.put("progressPct", pct);
            obj.put("loadTimeMs", lastLoadTimeMs);
            obj.put("lastTps", Math.round(lastTps * 10.0) / 10.0);
            String err = !TextUtils.isEmpty(lastError) ? lastError : (!jniLoaded && isArm64SupportedStatic() ? ("JNI: " + jniError) : "");
            obj.put("lastError", err);
            if (isModelLoaded()) {
                try {
                    byte[] infoBytes = nativeGetModelInfoBytes();
                    if (infoBytes != null && infoBytes.length > 0) {
                        obj.put("engineInfo", new String(infoBytes, StandardCharsets.UTF_8));
                    }
                } catch (Throwable ignored) {}
            }
        } catch (Throwable ignored) {}
        return obj;
    }

    public String getStatusJsonString() {
        return buildStatusJson().toString();
    }

    private void emitEvent(String type, JSONObject extra) {
        try {
            JSONObject ev = extra != null ? extra : new JSONObject();
            ev.put("seq", eventSeq.incrementAndGet());
            ev.put("type", type);
            ev.put("status", buildStatusJson());
            synchronized (eventQueueLock) {
                if (pendingEvents.size() > 300) {
                    pendingEvents.remove(0);
                }
                pendingEvents.add(ev);
            }
            if (listener != null) {
                listener.onEvent(ev);
            }
        } catch (Throwable ignored) {}
    }

    public String pollPendingEventsJson() {
        JSONArray arr = new JSONArray();
        synchronized (eventQueueLock) {
            for (int i = 0; i < pendingEvents.size(); i++) {
                arr.put(pendingEvents.get(i));
            }
            pendingEvents.clear();
        }
        return arr.toString();
    }

    public void startDownload(final String requestedTier) {
        if (!isSupported()) {
            lastError = "Aparelho não suporta binário ARM64 nativo.";
            emitEvent("download_error", null);
            return;
        }
        if (!downloading.compareAndSet(false, true)) {
            emitEvent("download_progress", null);
            return;
        }
        final String tier = ("lite".equalsIgnoreCase(requestedTier) || "max".equalsIgnoreCase(requestedTier))
                ? requestedTier.toLowerCase(Locale.US)
                : "pro";
        if (!tier.equals(activeTier)) {
            File part = getPartFile();
            if (part.exists()) part.delete();
        }
        activeTier = tier;
        cancelRequested.set(false);
        lastError = "";
        appCtx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_TIER, tier).apply();
        emitEvent("download_progress", null);

        downloadExec.execute(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                InputStream in = null;
                FileOutputStream fos = null;
                try {
                    File partFile = getPartFile();
                    File finalFile = getModelFile();
                    long existing = partFile.exists() ? partFile.length() : 0L;

                    String downloadUrl = MODEL_BASE_URL + "?tier=" + tier;
                    conn = (HttpURLConnection) new URL(downloadUrl).openConnection();
                    conn.setInstanceFollowRedirects(true);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setRequestProperty("User-Agent", "PapaleguasAndroidApp/1.0");
                    if (existing > 0) {
                        conn.setRequestProperty("Range", "bytes=" + existing + "-");
                    }

                    int code = conn.getResponseCode();
                    boolean append = false;
                    long total = 0L;
                    if (code == 206) {
                        append = true;
                        String cr = conn.getHeaderField("Content-Range");
                        if (cr != null && cr.contains("/")) {
                            try {
                                total = Long.parseLong(cr.substring(cr.lastIndexOf('/') + 1).trim());
                            } catch (Throwable ignored) {}
                        }
                        if (total <= 0) {
                            long cl = conn.getContentLengthLong();
                            total = existing + Math.max(0L, cl);
                        }
                    } else if (code == 200) {
                        append = false;
                        existing = 0L;
                        total = conn.getContentLengthLong();
                    } else if (code == 416 && existing > (1024L * 1024L)) {
                        // Arquivo parcial já está completo
                        if (finalFile.exists()) finalFile.delete();
                        partFile.renameTo(finalFile);
                        downloading.set(false);
                        emitEvent("download_done", null);
                        loadModelAsync();
                        return;
                    } else {
                        throw new Exception("Servidor respondeu HTTP " + code + " ao baixar modelo (" + tier + ").");
                    }

                    if (total > 0) {
                        totalBytesExpected = total;
                        appCtx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong(KEY_TOTAL_BYTES, total).apply();
                    }

                    in = new BufferedInputStream(conn.getInputStream(), 65536);
                    fos = new FileOutputStream(partFile, append);
                    byte[] buf = new byte[65536];
                    long written = existing;
                    long lastEmit = 0L;
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        if (cancelRequested.get()) {
                            fos.flush();
                            downloading.set(false);
                            emitEvent("download_paused", null);
                            return;
                        }
                        fos.write(buf, 0, read);
                        written += read;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit >= 350L) {
                            lastEmit = now;
                            emitEvent("download_progress", null);
                        }
                    }
                    fos.flush();
                    fos.close();
                    fos = null;

                    if (total > 0 && written < total) {
                        throw new Exception("Download interrompido em " + (written / (1024 * 1024)) + " MB. Toque em Retomar.");
                    }
                    if (finalFile.exists()) {
                        unloadModelSync();
                        finalFile.delete();
                    }
                    if (!partFile.renameTo(finalFile)) {
                        throw new Exception("Não foi possível salvar o arquivo final do modelo.");
                    }
                    downloading.set(false);
                    lastError = "";
                    emitEvent("download_done", null);
                    // Carrega automaticamente na RAM para o usuário já ver o tempo de carga no Android!
                    loadModelAsync();
                } catch (Throwable t) {
                    lastError = t.getMessage() != null ? t.getMessage() : "Falha no download do modelo.";
                    downloading.set(false);
                    emitEvent("download_error", null);
                } finally {
                    try { if (fos != null) fos.close(); } catch (Throwable ignored) {}
                    try { if (in != null) in.close(); } catch (Throwable ignored) {}
                    try { if (conn != null) conn.disconnect(); } catch (Throwable ignored) {}
                }
            }
        });
    }

    public void cancelDownload() {
        cancelRequested.set(true);
    }

    public void deleteModel() {
        cancelRequested.set(true);
        inferExec.execute(new Runnable() {
            @Override
            public void run() {
                unloadModelSync();
                try {
                    File mf = getModelFile();
                    if (mf.exists()) mf.delete();
                    File pf = getPartFile();
                    if (pf.exists()) pf.delete();
                } catch (Throwable ignored) {}
                totalBytesExpected = 0L;
                lastLoadTimeMs = 0L;
                lastError = "";
                appCtx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(KEY_TOTAL_BYTES).apply();
                emitEvent("model_deleted", null);
            }
        });
    }

    public void unloadModelAsync() {
        inferExec.execute(new Runnable() {
            @Override
            public void run() {
                unloadModelSync();
                emitEvent("model_unloaded", null);
            }
        });
    }

    private void unloadModelSync() {
        synchronized (modelLock) {
            if (isSupported()) {
                try {
                    nativeUnloadModel();
                } catch (Throwable ignored) {}
            }
        }
    }

    public void loadModelAsync() {
        if (!isSupported() || !isModelDownloaded()) return;
        inferExec.execute(new Runnable() {
            @Override
            public void run() {
                ensureModelLoadedSync(null);
                emitEvent(isModelLoaded() ? "model_loaded" : "model_error", null);
            }
        });
    }

    private boolean ensureModelLoadedSync(String reqId) {
        synchronized (modelLock) {
            if (isModelLoaded()) return true;
            if (!isSupported() || !isModelDownloaded()) {
                lastError = "Modelo não baixado no aparelho.";
                return false;
            }
            if (reqId != null) {
                try {
                    JSONObject st = new JSONObject();
                    st.put("reqId", reqId);
                    st.put("text", "📱 Carregando modelo na RAM do Android...");
                    emitEvent("chat_status", st);
                } catch (Throwable ignored) {}
            }
            long t0 = System.currentTimeMillis();
            boolean ok = false;
            try {
                // Libera memória JVM antes de mapear modelos maiores (1.5B / 3B) para evitar OOM no Android
                if ("max".equalsIgnoreCase(activeTier) || "pro".equalsIgnoreCase(activeTier)) {
                    try { System.gc(); } catch (Throwable ignored) {}
                }
                ok = nativeLoadModel(getModelFile().getAbsolutePath());
                if (ok) {
                    nativeSetProfileBytes("turbo");
                    try { nativeSetSampling(1.12, 0.05, 0.02, 0.06, 40L); } catch (Throwable ignored) {}
                }
            } catch (Throwable t) {
                lastError = "Erro ao carregar na RAM: " + (t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName());
                ok = false;
            }
            long dt = Math.max(1L, System.currentTimeMillis() - t0);
            if (ok) {
                lastLoadTimeMs = dt;
                lastError = "";
                if (reqId != null) {
                    try {
                        JSONObject st = new JSONObject();
                        st.put("reqId", reqId);
                        st.put("text", String.format(Locale.US, "⚡ Modelo carregado em %.1fs! Gerando resposta...", dt / 1000.0));
                        emitEvent("chat_status", st);
                    } catch (Throwable ignored) {}
                }
            } else if (TextUtils.isEmpty(lastError)) {
                lastError = "Falha ao carregar o modelo na memória (tente o modelo Leve 0.5B se o celular tiver pouca RAM).";
            }
            return ok;
        }
    }

    private String buildChatMlPrompt(String userMsg, String historyJson, String uiLang) {
        StringBuilder sb = new StringBuilder();
        String todayStr = new java.text.SimpleDateFormat("dd/MM/yyyy", Locale.US).format(new java.util.Date());
        String sys = "en".equalsIgnoreCase(uiLang)
                ? ("Today is " + todayStr + ". You are Niara (Papaleguas AI) running locally on Android. When live internet results are provided, answer faithfully using them. Be clear, direct and never repeat yourself.")
                : ("Hoje é " + todayStr + ". Você é a Niara (Papaléguas IA) rodando localmente no celular. Quando receber resultados da internet ao vivo, responda com base neles de forma clara, atualizada, objetiva e sem repetir frases em PT-BR.");
        sb.append("<|im_start|>system\n").append(sys).append("<|im_end|>\n");
        if (!TextUtils.isEmpty(historyJson)) {
            try {
                JSONArray arr = new JSONArray(historyJson);
                int start = Math.max(0, arr.length() - 3);
                for (int i = start; i < arr.length(); i++) {
                    JSONObject item = arr.optJSONObject(i);
                    if (item == null) continue;
                    String role = item.optString("role", "user");
                    String content = item.optString("content", "").trim();
                    if (content.isEmpty()) continue;
                    if (content.length() > 220) content = content.substring(0, 220);
                    String cleanRole = "assistant".equalsIgnoreCase(role) ? "assistant" : "user";
                    sb.append("<|im_start|>").append(cleanRole).append("\n").append(content).append("<|im_end|>\n");
                }
            } catch (Throwable ignored) {}
        }
        sb.append("<|im_start|>user\n").append(userMsg == null ? "" : userMsg.trim()).append("<|im_end|>\n");
        sb.append("<|im_start|>assistant\n");
        return sb.toString();
    }

    private static int findCompleteUtf8Length(byte[] data, int len) {
        if (len <= 0) return 0;
        int i = len - 1;
        int cont = 0;
        while (i >= 0 && cont < 3 && (data[i] & 0xC0) == 0x80) {
            cont++;
            i--;
        }
        if (i < 0) return 0;
        int lead = data[i] & 0xFF;
        int needed = 1;
        if ((lead & 0x80) == 0) needed = 1;
        else if ((lead & 0xE0) == 0xC0) needed = 2;
        else if ((lead & 0xF0) == 0xE0) needed = 3;
        else if ((lead & 0xF8) == 0xF0) needed = 4;
        else return len;
        int avail = len - i;
        return avail >= needed ? len : i;
    }

    public void stopGeneration() {
        stopGenRequested.set(true);
    }

    public boolean startChatStream(final String reqId, final String userMsg, final String historyJson, final String uiLang) {
        if (!isSupported()) return false;
        if (!isModelDownloaded() && !hasBundledModelInApk() && !extractingBundled.get()) return false;
        if (!generating.compareAndSet(false, true)) return false;
        stopGenRequested.set(false);

        if (!isModelDownloaded() && hasBundledModelInApk()) {
            ensureBundledModelInstalledAsync();
        }

        inferExec.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    if (!isModelDownloaded() && extractingBundled.get()) {
                        try {
                            JSONObject st = new JSONObject();
                            st.put("reqId", reqId);
                            st.put("text", "📦 Instalando IA embutida do APK pela 1ª vez...");
                            emitEvent("chat_status", st);
                        } catch (Throwable ignored) {}
                        long waitDeadline = System.currentTimeMillis() + 45000L;
                        while (extractingBundled.get() && !isModelDownloaded() && System.currentTimeMillis() < waitDeadline) {
                            synchronized (extractWaitLock) {
                                try { extractWaitLock.wait(300L); } catch (InterruptedException ignored) {}
                            }
                        }
                    }
                    if (!ensureModelLoadedSync(reqId)) {
                        JSONObject errEv = new JSONObject();
                        errEv.put("reqId", reqId);
                        errEv.put("error", !TextUtils.isEmpty(lastError) ? lastError : "Não foi possível carregar o modelo na memória.");
                        emitEvent("chat_error", errEv);
                        return;
                    }
                    String prompt = buildChatMlPrompt(userMsg, historyJson, uiLang);
                    byte[] promptBytes = prompt.getBytes(StandardCharsets.UTF_8);
                    boolean hasLiveWeb = userMsg != null && userMsg.contains("[Internet ao vivo");
                    long tierMaxTok = "max".equalsIgnoreCase(activeTier) ? 280L : ("pro".equalsIgnoreCase(activeTier) ? 220L : 160L);
                    double genTemp = hasLiveWeb ? 0.22 : 0.38;
                    try { nativeSetSampling(hasLiveWeb ? 1.14 : 1.12, 0.05, 0.02, 0.06, 40L); } catch (Throwable ignored) {}
                    boolean started = nativeStreamStart(promptBytes, tierMaxTok, genTemp, 0.90);
                    if (!started) {
                        JSONObject errEv = new JSONObject();
                        errEv.put("reqId", reqId);
                        errEv.put("error", "Falha ao iniciar geração no motor nativo ARM64.");
                        emitEvent("chat_error", errEv);
                        return;
                    }

                    ByteArrayOutputStream pendingUtf8 = new ByteArrayOutputStream();
                    StringBuilder fullReply = new StringBuilder();
                    int maxSteps = (int) tierMaxTok + 12;
                    for (int step = 0; step < maxSteps; step++) {
                        if (stopGenRequested.get()) break;
                        byte[] tokBytes = nativeStreamNextBytes();
                        if (tokBytes == null || tokBytes.length == 0) break;
                        pendingUtf8.write(tokBytes);
                        byte[] cur = pendingUtf8.toByteArray();
                        int validLen = findCompleteUtf8Length(cur, cur.length);
                        if (validLen <= 0) continue;
                        String piece = new String(cur, 0, validLen, StandardCharsets.UTF_8);
                        pendingUtf8.reset();
                        if (validLen < cur.length) {
                            pendingUtf8.write(cur, validLen, cur.length - validLen);
                        }
                        if (piece.contains("<|im_end|>") || piece.contains("<|endoftext|>") || piece.contains("<|im_start|>")) {
                            piece = piece.replace("<|im_end|>", "").replace("<|endoftext|>", "").replace("<|im_start|>", "");
                            if (!piece.isEmpty()) {
                                fullReply.append(piece);
                                JSONObject tokEv = new JSONObject();
                                tokEv.put("reqId", reqId);
                                tokEv.put("token", piece);
                                emitEvent("chat_token", tokEv);
                            }
                            break;
                        }
                        if (!piece.isEmpty()) {
                            fullReply.append(piece);
                            JSONObject tokEv = new JSONObject();
                            tokEv.put("reqId", reqId);
                            tokEv.put("token", piece);
                            emitEvent("chat_token", tokEv);
                            // Anti-loop de segurança: se repetir exatamente os últimos 36 chars seguidos, encerra limpo
                            int flen = fullReply.length();
                            if (flen >= 90) {
                                String tail = fullReply.substring(flen - 36);
                                String prev = fullReply.substring(flen - 72, flen - 36);
                                if (tail.equals(prev)) break;
                            }
                        }
                    }

                    double tps = 0.0;
                    try {
                        tps = nativeLastSpeedTps();
                        if (tps > 0) lastTps = tps;
                    } catch (Throwable ignored) {}

                    JSONObject doneEv = new JSONObject();
                    doneEv.put("reqId", reqId);
                    doneEv.put("reply", fullReply.toString().trim());
                    doneEv.put("tps", tps > 0 ? String.format(Locale.US, "%.1f", tps) : "");
                    doneEv.put("loadMs", lastLoadTimeMs);
                    emitEvent("chat_done", doneEv);
                } catch (Throwable t) {
                    try {
                        JSONObject errEv = new JSONObject();
                        errEv.put("reqId", reqId);
                        errEv.put("error", t.getMessage() != null ? t.getMessage() : "Erro interno na IA offline.");
                        emitEvent("chat_error", errEv);
                    } catch (Throwable ignored) {}
                } finally {
                    generating.set(false);
                }
            }
        });
        return true;
    }

    public void shutdown() {
        cancelRequested.set(true);
        try { unloadModelSync(); } catch (Throwable ignored) {}
        try { downloadExec.shutdownNow(); } catch (Throwable ignored) {}
        try { inferExec.shutdownNow(); } catch (Throwable ignored) {}
    }
}
