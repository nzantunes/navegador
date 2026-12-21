package app.papaleguas.browser;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Process;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Papaléguas Edge AI Contributor (Worker Cooperativo de Baixa Prioridade)
 *
 * Usa ciclos ociosos da CPU do celular Android para ajudar o servidor Papaléguas IA a:
 *  - Limpar e sumarizar (TF-IDF) textos/artigos para a memória .pplmem
 *  - Pontuar e higienizar pares de treino SFT/LoRA (score_sft)
 *  - Calcular SimHash 64-bit para deduplicação semântica (simhash_dedup)
 *
 * Guardiões obrigatórios:
 *  - Roda apenas em Wi-Fi (nunca consome 4G/5G)
 *  - Bateria >= 35% (ou carregando) e temperatura < 40°C
 *  - Thread em THREAD_PRIORITY_BACKGROUND (~50-200ms a cada 45s)
 */
public final class EdgeAiHelper {

    private static final String TASK_URL = "https://papaleguas.app/api/ai-grid/task";
    private static final String RESULT_URL = "https://papaleguas.app/api/ai-grid/result";
    private static final String HEARTBEAT_URL = "https://papaleguas.app/api/ai-grid/heartbeat";
    private static final String PREFS_NAME = "papaleguas_edge_ai_v1";

    private static final Set<String> PT_STOPWORDS = new HashSet<>(Arrays.asList(
            "a", "o", "as", "os", "de", "da", "do", "das", "dos", "em", "no", "na", "nos", "nas",
            "um", "uma", "uns", "umas", "para", "por", "com", "sem", "que", "se", "ou", "e",
            "mas", "como", "mais", "menos", "muito", "muita", "foi", "sao", "ser", "esta", "este",
            "essa", "esse", "isso", "isto", "seu", "sua", "seus", "suas", "entre", "sobre", "ate",
            "apos", "pelos", "pelas", "pelo", "pela", "tambem", "ja", "nao", "sim", "ao", "aos"
    ));

    private final Context appContext;
    private final String deviceId;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile boolean pausedForMedia = false;
    private volatile int tasksCompleted = 0;
    private volatile long totalCpuMs = 0L;
    private volatile String lastKind = "";
    private volatile String lastStatus = "idle";
    private Thread workerThread = null;

    private static volatile String sLastStatusJson = "{\"ok\":false}";

    public EdgeAiHelper(Context context) {
        this.appContext = context.getApplicationContext();
        this.deviceId = resolveDeviceId(this.appContext);
        sLastStatusJson = getStatusJson();
    }

    public static String getGlobalStatusJson() {
        return sLastStatusJson;
    }

    /** Executa um ciclo curto único (usado pelo JobScheduler quando o app está fechado). */
    public void runOneShotCycle() {
        try {
            Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
        } catch (Throwable ignored) {}
        try {
            if (isDeviceHealthyForCompute()) {
                runSingleContributionCycle();
            } else {
                lastStatus = "waiting_wifi_battery";
                sendHeartbeat(lastStatus);
            }
        } catch (Throwable ignored) {
            lastStatus = "retry_wait";
        }
        sLastStatusJson = getStatusJson();
    }

    private static String resolveDeviceId(Context ctx) {
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String id = prefs.getString("device_id", "");
            if (id == null || id.isEmpty()) {
                id = "apk_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
                prefs.edit().putString("device_id", id).apply();
            }
            return id;
        } catch (Throwable ignored) {
            return "apk_" + Math.abs((Build.MODEL + Build.BOARD).hashCode());
        }
    }

    public void setPausedForMedia(boolean paused) {
        this.pausedForMedia = paused;
    }

    public void start() {
        if (!running.compareAndSet(false, true)) return;
        workerThread = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
                } catch (Throwable ignored) {}
                // Envia heartbeat imediato após 3s para aparecer ao vivo no painel /ai-grid
                sleepQuietly(3000L);
                if (running.get()) {
                    sendHeartbeat("online");
                }
                sleepQuietly(8000L);
                while (running.get()) {
                    long nextWaitMs = 45000L;
                    try {
                        if (!pausedForMedia && isDeviceHealthyForCompute()) {
                            nextWaitMs = runSingleContributionCycle();
                        } else {
                            lastStatus = pausedForMedia ? "paused_media" : "waiting_wifi_battery";
                            sendHeartbeat(lastStatus);
                            nextWaitMs = 60000L;
                        }
                    } catch (Throwable ignored) {
                        lastStatus = "retry_wait";
                        nextWaitMs = 60000L;
                    }
                    sleepQuietly(Math.max(30000L, Math.min(180000L, nextWaitMs)));
                }
            }
        }, "PapaleguasEdgeAiHelper");
        workerThread.setDaemon(true);
        workerThread.start();
    }

    public void stop() {
        running.set(false);
        if (workerThread != null) {
            try { workerThread.interrupt(); } catch (Throwable ignored) {}
            workerThread = null;
        }
    }

    public String getStatusJson() {
        JSONObject obj = new JSONObject();
        try {
            obj.put("ok", true);
            obj.put("running", running.get());
            obj.put("deviceId", deviceId);
            obj.put("tasksCompleted", tasksCompleted);
            obj.put("totalCpuMs", totalCpuMs);
            obj.put("lastKind", lastKind);
            obj.put("lastStatus", lastStatus);
            obj.put("cores", Runtime.getRuntime().availableProcessors());
        } catch (Throwable ignored) {}
        return obj.toString();
    }

    private boolean isDeviceHealthyForCompute() {
        try {
            // 1. Apenas em Wi-Fi (nunca gasta 4G/5G)
            ConnectivityManager cm = (ConnectivityManager) appContext.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            Network net = cm.getActiveNetwork();
            if (net == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(net);
            if (caps == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return false;

            // 2. Bateria >= 35% (ou carregando) e temperatura < 40.0°C
            Intent bat = appContext.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (bat != null) {
                int level = bat.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = bat.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                int status = bat.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
                int tempTenths = bat.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 300);
                boolean charging = (status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL);
                int pct = (level >= 0 && scale > 0) ? (level * 100 / scale) : 50;
                if (!charging && pct < 35) return false;
                if (tempTenths >= 400) return false;
            }
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private JSONObject buildTelemetryPayload(String statusText) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("deviceId", deviceId);
            obj.put("deviceModel", (Build.MANUFACTURER + " " + Build.MODEL).trim());
            obj.put("cores", Runtime.getRuntime().availableProcessors());
            obj.put("appVersion", AppUpdater.getInstalledVersionName(appContext));
            obj.put("status", statusText != null ? statusText : lastStatus);
            boolean wifi = false;
            try {
                ConnectivityManager cm = (ConnectivityManager) appContext.getSystemService(Context.CONNECTIVITY_SERVICE);
                Network net = cm != null ? cm.getActiveNetwork() : null;
                NetworkCapabilities caps = (cm != null && net != null) ? cm.getNetworkCapabilities(net) : null;
                wifi = caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
            } catch (Throwable ignored) {}
            obj.put("wifi", wifi);
            Intent bat = appContext.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (bat != null) {
                int level = bat.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = bat.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                int status = bat.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
                int tempTenths = bat.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 300);
                boolean charging = (status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL);
                int pct = (level >= 0 && scale > 0) ? (level * 100 / scale) : 50;
                obj.put("batteryPct", pct);
                obj.put("charging", charging);
                obj.put("tempC", Math.round(tempTenths) / 10.0);
            }
        } catch (Throwable ignored) {}
        return obj;
    }

    private void sendHeartbeat(String statusText) {
        try {
            httpJson(HEARTBEAT_URL, "POST", buildTelemetryPayload(statusText));
        } catch (Throwable ignored) {}
    }

    private long runSingleContributionCycle() throws Exception {
        sendHeartbeat("requesting_task");
        JSONObject taskResp = httpJson(TASK_URL + "?deviceId=" + deviceId, "GET", null);
        if (taskResp == null || !taskResp.optBoolean("ok", false)) {
            lastStatus = "server_unreachable";
            return 60000L;
        }
        if (!taskResp.optBoolean("hasTask", false)) {
            lastStatus = "idle_no_tasks";
            return taskResp.optLong("nextPollSec", 90L) * 1000L;
        }

        String taskId = taskResp.optString("taskId", "");
        String kind = taskResp.optString("kind", "");
        JSONArray items = taskResp.optJSONArray("items");
        if (taskId.isEmpty() || items == null || items.length() == 0) {
            return 60000L;
        }

        long t0 = System.currentTimeMillis();
        JSONArray outResults = new JSONArray();
        for (int i = 0; i < items.length(); i++) {
            if (!running.get()) return 60000L;
            JSONObject it = items.optJSONObject(i);
            if (it == null) continue;
            if ("clean_extract".equals(kind)) {
                outResults.put(processCleanExtract(it));
            } else if ("score_sft".equals(kind)) {
                outResults.put(processScoreSft(it));
            } else if ("simhash_dedup".equals(kind)) {
                outResults.put(processSimhashDedup(it));
            }
        }
        long cpuMs = Math.max(1L, System.currentTimeMillis() - t0);

        JSONObject submitBody = new JSONObject();
        submitBody.put("taskId", taskId);
        submitBody.put("deviceId", deviceId);
        submitBody.put("deviceModel", (Build.MANUFACTURER + " " + Build.MODEL).trim());
        submitBody.put("cores", Runtime.getRuntime().availableProcessors());
        submitBody.put("cpuMs", cpuMs);
        submitBody.put("results", outResults);

        JSONObject ack = httpJson(RESULT_URL, "POST", submitBody);
        if (ack != null && ack.optBoolean("ok", false)) {
            tasksCompleted++;
            totalCpuMs += cpuMs;
            lastKind = kind;
            lastStatus = "contributed_ok";
            sLastStatusJson = getStatusJson();
            return ack.optLong("nextPollSec", 45L) * 1000L;
        }
        lastStatus = "submit_retry";
        sLastStatusJson = getStatusJson();
        return 60000L;
    }

    /** Motor 1: Limpeza de texto + sumarização extrativa TF-IDF + palavras-chave na CPU do celular */
    private JSONObject processCleanExtract(JSONObject it) throws Exception {
        String raw = it.optString("text", "")
                .replaceAll("<[^>]+>", " ")
                .replaceAll("https?://\\S+", " ")
                .replaceAll("\\s+", " ")
                .trim();

        String[] sentences = raw.split("(?<=[.!?])\\s+");
        Map<String, Integer> freq = new HashMap<>();
        for (String tok : tokenize(raw)) {
            freq.put(tok, (freq.containsKey(tok) ? freq.get(tok) : 0) + 1);
        }

        List<Map.Entry<String, Integer>> kwList = new ArrayList<>(freq.entrySet());
        Collections.sort(kwList, new Comparator<Map.Entry<String, Integer>>() {
            @Override
            public int compare(Map.Entry<String, Integer> a, Map.Entry<String, Integer> b) {
                return Integer.compare(b.getValue(), a.getValue());
            }
        });
        JSONArray keywords = new JSONArray();
        for (int i = 0; i < Math.min(6, kwList.size()); i++) {
            keywords.put(kwList.get(i).getKey());
        }

        // Pontua cada frase pelo peso de palavras-chave úteis
        List<double[]> scored = new ArrayList<>();
        for (int i = 0; i < sentences.length; i++) {
            String s = sentences[i].trim();
            if (s.length() < 25 || s.length() > 320) continue;
            List<String> toks = tokenize(s);
            if (toks.isEmpty()) continue;
            double score = 0.0;
            for (String tk : toks) {
                Integer c = freq.get(tk);
                if (c != null) score += c;
            }
            score = score / Math.sqrt(toks.size());
            if (i == 0) score *= 1.15; // bônus de introdução
            scored.add(new double[]{ i, score });
        }
        Collections.sort(scored, new Comparator<double[]>() {
            @Override
            public int compare(double[] a, double[] b) {
                return Double.compare(b[1], a[1]);
            }
        });
        List<Integer> pickIdx = new ArrayList<>();
        for (int i = 0; i < Math.min(3, scored.size()); i++) {
            pickIdx.add((int) scored.get(i)[0]);
        }
        Collections.sort(pickIdx);
        StringBuilder summary = new StringBuilder();
        for (int idx : pickIdx) {
            if (summary.length() > 0) summary.append(" ");
            summary.append(sentences[idx].trim());
        }
        String finalSummary = summary.length() >= 40 ? summary.toString() : raw.substring(0, Math.min(raw.length(), 420));

        JSONObject out = new JSONObject();
        out.put("key", it.optString("key", ""));
        out.put("topic", it.optString("topic", ""));
        out.put("url", it.optString("url", ""));
        out.put("cleanSummary", finalSummary.substring(0, Math.min(finalSummary.length(), 540)));
        out.put("keywords", keywords);
        return out;
    }

    /** Motor 2: Avaliação multi-critério de qualidade de pares Q&A para curadoria SFT/LoRA */
    private JSONObject processScoreSft(JSONObject it) throws Exception {
        String q = it.optString("question", "").replaceAll("\\s+", " ").trim();
        String a = it.optString("answer", "")
                .replaceAll("<\\|im_(?:start|end)\\|>", "")
                .replaceAll("\\s+", " ")
                .trim();

        double score = 0.50;
        if (a.length() >= 45 && a.length() <= 1100) score += 0.18;
        if (a.endsWith(".") || a.endsWith("!") || a.endsWith("?")) score += 0.10;
        String lower = a.toLowerCase(Locale.ROOT);
        if (lower.contains("peço desculpas") || lower.contains("não tenho informações") || lower.contains("desculpe pela travamento")) {
            score -= 0.45;
        }
        List<String> qToks = tokenize(q);
        Set<String> aSet = new HashSet<>(tokenize(a));
        if (!qToks.isEmpty()) {
            int overlap = 0;
            for (String qt : qToks) {
                if (aSet.contains(qt)) overlap++;
            }
            score += 0.22 * ((double) overlap / (double) qToks.size());
        }
        // Penaliza repetição excessiva de palavras
        List<String> aToks = tokenize(a);
        if (aToks.size() >= 10) {
            double uniqueRatio = (double) aSet.size() / (double) aToks.size();
            if (uniqueRatio < 0.45) score -= 0.30;
            else if (uniqueRatio >= 0.65) score += 0.08;
        }
        score = Math.max(0.0, Math.min(1.0, score));

        JSONObject out = new JSONObject();
        out.put("key", it.optString("key", ""));
        out.put("question", q);
        out.put("cleanAnswer", a);
        out.put("qualityScore", Math.round(score * 100.0) / 100.0);
        return out;
    }

    /** Motor 3: Fingerprint SimHash 64-bit na CPU do celular para deduplicação semântica do .pplmem */
    private JSONObject processSimhashDedup(JSONObject it) throws Exception {
        String text = it.optString("text", "");
        List<String> toks = tokenize(text);
        int[] bits = new int[64];
        for (String tok : toks) {
            long h = fnv1a64(tok);
            for (int b = 0; b < 64; b++) {
                if (((h >>> b) & 1L) != 0L) bits[b] += 1;
                else bits[b] -= 1;
            }
        }
        long fp = 0L;
        for (int b = 0; b < 64; b++) {
            if (bits[b] > 0) fp |= (1L << b);
        }
        JSONObject out = new JSONObject();
        out.put("key", it.optString("key", ""));
        out.put("topic", it.optString("topic", ""));
        out.put("simhash64", String.format(Locale.ROOT, "%016x", fp));
        out.put("tokenCount", toks.size());
        return out;
    }

    private static List<String> tokenize(String s) {
        List<String> out = new ArrayList<>();
        if (s == null || s.isEmpty()) return out;
        String clean = s.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9\\u00c0-\\u00ff\\s]", " ");
        String[] parts = clean.split("\\s+");
        for (String p : parts) {
            if (p.length() >= 3 && !PT_STOPWORDS.contains(p)) {
                out.add(p);
            }
        }
        return out;
    }

    private static long fnv1a64(String s) {
        long h = 0xcbf29ce484222325L;
        byte[] bytes = s.getBytes(StandardCharsets.UTF_8);
        for (byte b : bytes) {
            h ^= (b & 0xFFL);
            h *= 0x100000001b3L;
        }
        return h;
    }

    private static JSONObject httpJson(String urlStr, String method, JSONObject payload) {
        HttpURLConnection conn = null;
        InputStream in = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(12000);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("User-Agent", "PapaleguasAndroidEdge/1.0");
            if (payload != null) {
                byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setFixedLengthStreamingMode(bytes.length);
                OutputStream os = conn.getOutputStream();
                os.write(bytes);
                os.flush();
                os.close();
            }
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return null;
            in = new BufferedInputStream(conn.getInputStream());
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) != -1) baos.write(buf, 0, n);
            return new JSONObject(baos.toString("UTF-8"));
        } catch (Throwable ignored) {
            return null;
        } finally {
            try { if (in != null) in.close(); } catch (Throwable ignored) {}
            if (conn != null) conn.disconnect();
        }
    }

    private static void sleepQuietly(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) {}
    }
}
