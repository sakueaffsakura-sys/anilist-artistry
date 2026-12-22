package __PKG__;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.wifi.WifiManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Serviço em primeiro plano que faz o envio de verdade (motor nativo EnvioEngine numa thread própria).
 * Continua com o app minimizado, com a tela apagada e mesmo se o Android fechar a tela do app; se o
 * Android encerrar o processo, o sistema recria o serviço e ele continua de onde parou.
 *
 * Modo antigo (jsMode): quando o envio roda na tela (navegador/teste), o serviço só segura o processo
 * vivo e mostra a notificação que a tela manda.
 */
public class EnvioService extends Service {
    static final String ACTION_START = "estudio.START";
    static final String ACTION_UPDATE = "estudio.UPDATE";
    static final String ACTION_STOP = "estudio.STOP_REQUEST";
    static final String ACTION_JOB = "estudio.JOB";
    /** Celular ligou de novo ou o app foi atualizado: retoma o automático guardado (EnvioBoot). */
    static final String ACTION_RESUME = "estudio.RESUME";
    private static final String CHANNEL = "envio";
    private static final String CHANNEL_DONE = "envio-fim";
    private static final int NOTIFICATION_ID = 7310;
    private static final int DONE_ID = 7311;
    static final long RESUME_MAX_AGE_MS = 24 * 60 * 60_000L;
    private static final long WAKE_MS = 6L * 60L * 60L * 1000L;

    /** Serviço em primeiro plano (qualquer modo). */
    static volatile boolean running = false;
    /** true quando quem envia é a tela (modo antigo); false com o motor nativo. */
    static volatile boolean jsMode = false;
    static volatile EnvioService current;

    interface Listener { void onEvent(String json); }
    static volatile Listener listener;

    private static final EnvioEngine.Clock CLOCK = new EnvioEngine.Clock() {
        @Override public long now() { return System.currentTimeMillis(); }
        @Override public void sleep(long ms) throws InterruptedException { Thread.sleep(Math.max(1, ms)); }
    };

    private EnvioStore store;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private volatile EnvioEngine engine;
    private Thread worker;
    private volatile long locksAt = 0;
    private static final long LOCK_RENEW_MS = 30 * 60_000L;
    /** O Android derrubou o serviço (não foi o botão Parar): o envio guardado fica para o vigia retomar. */
    private volatile boolean systemStop = false;

    // Estado da notificação.
    private String workName = "Enviando obras";
    private long done = 0, total = 0;
    /** Revisão das obras do site em andamento (para a notificação): obras conferidas e total; total 0 = sem revisão. */
    private long reviewDone = 0, reviewTotal = 0;
    private String endTitle, endText;

    @Override
    public void onCreate() {
        super.onCreate();
        current = this;
        store = EnvioStore.get(this);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    boolean engineAlive() {
        Thread w = worker;
        return engine != null && w != null && w.isAlive();
    }

    static boolean engineRunning() {
        EnvioService s = current;
        return s != null && s.engineAlive();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (intent == null) {
            // O Android recriou o serviço depois de encerrar o app: continua o envio guardado.
            if (engineAlive()) return START_STICKY;
            if (resumeSaved()) return START_STICKY;
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_RESUME.equals(action)) {
            if (engineAlive() || resumeSaved()) return START_STICKY;
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_JOB.equals(action)) {
            startJob(intent.getStringExtra("job"), intent.getStringExtra("config"));
            return START_STICKY;
        }
        if (ACTION_STOP.equals(action)) {
            if (engineAlive()) {
                engine.requestStop();
                show(build("Parando o envio…", "Terminando o passo atual.", -1, 0, 0, false));
                return START_STICKY;
            }
            EstudioPlugin.emitStop();
            return START_NOT_STICKY;
        }
        // Modo antigo: a tela envia e manda o texto da notificação.
        if (engineAlive()) return START_STICKY;
        String title = intent.getStringExtra("title");
        String text = intent.getStringExtra("text");
        int progress = intent.getIntExtra("progress", -1);
        int max = intent.getIntExtra("max", 0);
        Notification n = build(title != null ? title : "Enviando obras", text != null ? text : "", progress, max, 0, false);
        if (!running) {
            if (!goForeground(n)) { stopSelf(); return START_NOT_STICKY; }
            jsMode = true;
            acquireLocks();
        } else {
            show(n);
        }
        return START_NOT_STICKY;
    }

    /* ---------- trabalho nativo ---------- */

    private void startJob(String jobJson, String configJson) {
        // Pedido com startForegroundService: precisa entrar em primeiro plano já (mesmo se já estiver enviando).
        boolean busy = engineAlive();
        Notification first = busy
                ? build(workName, done + " de " + total + " capítulos", (int) Math.min(Integer.MAX_VALUE, done), (int) Math.min(Integer.MAX_VALUE, total), 0, true)
                : build("Preparando o envio…", "", -1, 0, 0, false);
        if (!goForeground(first)) {
            if (!busy) {
                emitLocal("run-error", "message", "O Android não deixou o envio rodar em segundo plano. Abra o app e toque em Continuar.", "works", 0, "added", 0);
                stopSelf();
            }
            return;
        }
        if (busy) {
            emitLocal("log", "text", "Já existe um envio em andamento; o novo pedido foi ignorado.");
            return;
        }
        Map<String, Object> job, config;
        try {
            job = Json.obj(Json.parse(jobJson));
            config = Json.obj(Json.parse(configJson));
        } catch (Json.ParseError e) {
            job = null;
            config = null;
        }
        if (job == null || config == null) {
            emitLocal("run-error", "message", "Dados do envio inválidos.", "works", 0, "added", 0);
            finishForeground("Envio não iniciado", "Dados do envio inválidos.");
            return;
        }
        store.saveJob(job);
        // O serviço pode ter renovado o login depois da última vez que a tela olhou: vale o mais novo.
        Map<String, Object> mine = store.loadMauth(), theirs = Json.obj(config.get("mauth"));
        Long a = mine == null ? null : Json.whole(mine.get("at")), b = theirs == null ? null : Json.whole(theirs.get("at"));
        if (a != null && a > (b == null ? 0 : b)) config.put("mauth", mine);
        store.saveConfig(config);
        store.saveMauth(Json.obj(config.get("mauth")));
        launch(job, config);
    }

    private boolean resumeSaved() {
        Map<String, Object> job = store.loadJob();
        Map<String, Object> config = store.loadConfig();
        if (job == null || config == null) return false;
        // O automático volta sempre (mesmo depois de horas com o celular desligado); envios comuns só se recentes.
        boolean auto = "auto".equals(Json.str(job.get("type")));
        if (!auto && System.currentTimeMillis() - store.beat() > RESUME_MAX_AGE_MS) {
            store.clearJob();
            return false;
        }
        if (!goForeground(build(auto ? "Modo automático" : "Continuando o envio…", auto ? "Religando o automático…" : "O Android reiniciou o app; o envio continua de onde parou.", -1, 0, 0, false))) return false;
        emitLocal("log", "text", auto ? "O automático foi religado sozinho (celular reiniciado, app atualizado ou fechado pelo Android)." : "O Android reiniciou o app durante o envio. Continuando de onde parou…");
        launch(job, config);
        return true;
    }

    private void launch(final Map<String, Object> job, Map<String, Object> config) {
        EnvioEngine.Config c = EnvioEngine.Config.from(config);
        long[] p = store.loadPace();
        c.paceApi = p[0];
        c.pacePair = p[1];
        c.paceLock = p[2];
        long[] sp = store.loadSpeed();
        c.speedGap = sp[0];
        c.speedMin = sp[1];
        c.speedMinUntil = sp[2];
        // Um vigia do Android religa o serviço quando houver internet, se ele for encerrado no meio.
        EnvioWatch.schedule(this);
        // Terceira conexão: páginas dos capítulos (CDN) numa thread à parte, enquanto o próximo capítulo pede à API.
        final EnvioEngine e = new EnvioEngine(c, new HttpConn(null), new HttpConn(null), new HttpConn(null), CLOCK, host);
        engine = e;
        jsMode = false;
        systemStop = false;
        endTitle = null;
        endText = null;
        acquireLocks();
        worker = new Thread(new Runnable() {
            @Override
            public void run() {
                runJob(e, job);
            }
        }, "estudio-envio");
        worker.start();
    }

    private void runJob(EnvioEngine e, Map<String, Object> job) {
        try {
            String type = Json.str(job.get("type"));
            if ("works".equals(type)) {
                List<EnvioEngine.WorkRef> works = new ArrayList<>();
                List<Object> list = Json.arr(job.get("works"));
                if (list != null) {
                    for (Object o : list) {
                        Map<String, Object> w = Json.obj(o);
                        Long id = w == null ? null : Json.whole(w.get("id"));
                        if (id != null && id > 0) works.add(new EnvioEngine.WorkRef(id, Json.str(w.get("title"))));
                    }
                }
                Long index = Json.whole(job.get("index"));
                e.runWorks(works, index == null ? 0 : (int) Math.max(0, index));
            } else if ("chapters".equals(type)) {
                Long id = Json.whole(job.get("workId"));
                List<Long> caps = new ArrayList<>();
                List<Object> list = Json.arr(job.get("capIds"));
                if (list != null) for (Object o : list) { Long c = Json.whole(o); if (c != null) caps.add(c); }
                if (id == null) throw new IllegalArgumentException("obra");
                e.runChapters(id, Json.str(job.get("title")), caps);
            } else if ("auto".equals(type)) {
                e.runAuto(EnvioEngine.AutoOptions.from(job));
            } else {
                emitLocal("run-error", "message", "Tipo de envio desconhecido.", "works", 0, "added", 0);
            }
        } catch (Throwable t) {
            emitLocal("run-error", "message", "Erro inesperado no envio (" + t.getClass().getSimpleName() + ").", "works", 0, "added", 0);
        } finally {
            // O automático só sai da memória quando o admin desliga; se caiu por erro, o vigia religa.
            boolean auto = "auto".equals(Json.str(job.get("type")));
            if (systemStop) {
                EnvioWatch.alarm(this, 60_000L);
            } else if (!auto || e.stopRequested()) {
                store.clearJob();
                EnvioWatch.cancel(this);
            }
            e.close();
            engine = null;
            finishForeground(endTitle != null ? endTitle : "Envio encerrado", endText != null ? endText : "");
        }
    }

    private final EnvioEngine.Host host = new EnvioEngine.Host() {
        @Override public void emit(Map<String, Object> event) { onEvent(event); }
        @Override public void savePace(long api, long pair, long lock) { store.savePace(api, pair, lock); }
        @Override public void saveSession(EnvioEngine.Session s) { store.saveSession(s.toMap()); }
        @Override public void saveMediocreAuth(Map<String, Object> auth) { store.saveMauth(auth); }
        @Override public void moved(String origin) { store.saveSite(origin); }
        @Override public void workDone(int index) { store.advanceJob(index + 1); }
        @Override public EnvioEngine.Device device() { return readDevice(); }
        @Override public void saveSpeed(long gap, long min, long minUntil) { store.saveSpeed(gap, min, minUntil); }
        @Override public Map<String, Object> loadReview() { return store.loadReview(); }
        @Override public void saveReview(Map<String, Object> review) { store.saveReview(review); }
        @Override public Map<String, Object> loadPull() { return store.loadPull(); }
        @Override public void savePull(Map<String, Object> pull) { store.savePull(pull); }
        @Override public Map<String, Object> loadUserFormats() { return store.loadUserFormats(); }
    };

    private void emitLocal(String type, Object... kv) {
        Map<String, Object> e = Json.map("type", type);
        for (int i = 0; i + 1 < kv.length; i += 2) e.put(String.valueOf(kv[i]), kv[i + 1]);
        onEvent(e);
    }

    /** Rede e bateria agora, para as condições do automático (só no Wi-Fi, só carregando, bateria baixa). */
    private EnvioEngine.Device readDevice() {
        EnvioEngine.Device d = new EnvioEngine.Device();
        try {
            Intent b = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (b != null) {
                int level = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), scale = b.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
                d.battery = level >= 0 && scale > 0 ? level * 100 / scale : -1;
                d.charging = b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0;
            }
        } catch (RuntimeException ignored) { /* sem dados de bateria: não segura */ }
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            if (cm != null && Build.VERSION.SDK_INT >= 23) {
                Network n = cm.getActiveNetwork();
                NetworkCapabilities c = n == null ? null : cm.getNetworkCapabilities(n);
                d.online = c != null && c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                d.wifi = c != null && (c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET));
            }
        } catch (RuntimeException ignored) { /* sem permissão ou sem dados: não segura */ }
        return d;
    }

    /** Capítulos enviados hoje por este celular (para a notificação do automático). */
    private long addToday(long added) {
        SharedPreferences p = getSharedPreferences("estudio-dia", MODE_PRIVATE);
        String day = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.ROOT).format(new java.util.Date());
        long n = (day.equals(p.getString("day", "")) ? p.getLong("added", 0) : 0) + Math.max(0, added);
        p.edit().putString("day", day).putLong("added", n).apply();
        return n;
    }

    /** Eventos vêm do motor e, às vezes, da thread das páginas: um de cada vez. */
    private synchronized void onEvent(Map<String, Object> e) {
        long at = System.currentTimeMillis();
        String kind = String.valueOf(e.get("type"));
        if ("work-done".equals(kind) || "chapters-done".equals(kind)) addToday(num(e, "added"));
        // A trava que mantém o celular acordado vale 6 h: renova durante o envio, senão ele dorme no meio.
        if (engine != null && at - locksAt > LOCK_RENEW_MS) acquireLocks();
        String line = store.append(e, at);
        try { updateNotification(e, at); } catch (RuntimeException ignored) { /* a notificação nunca para o envio */ }
        Listener l = listener;
        if (l != null) {
            try { l.onEvent(line); } catch (RuntimeException ignored) { /* tela fechada */ }
        }
    }

    private static long num(Map<String, Object> e, String k) {
        Long v = Json.whole(e.get(k));
        return v == null ? 0 : v;
    }

    private static String clock(long ms) {
        long s = Math.max(0, (ms + 999) / 1000);
        return s >= 60 ? (s / 60) + " min " + String.format(java.util.Locale.ROOT, "%02d", s % 60) + " s" : s + " s";
    }

    private void updateNotification(Map<String, Object> e, long at) {
        String type = String.valueOf(e.get("type"));
        String text = null;
        long countdownEnd = 0;
        switch (type) {
            case "run-start":
                reviewDone = 0;
                reviewTotal = 0;
                if (Json.truthy(e.get("auto"))) { workName = "Modo automático"; text = "Ligado: olhando a fila do site…"; }
                else text = num(e, "count") + " obra(s) na vez";
                break;
            case "auto-scan":
                workName = "Modo automático";
                text = "Olhando as listas da MediocreScan e os pedidos…";
                break;
            case "speed":
                return;
            case "review-scan":
                workName = "Revisão das obras do site";
                text = "Listando as obras que já estão no site…";
                break;
            case "review-start":
                reviewTotal = num(e, "total");
                reviewDone = num(e, "done");
                workName = "Revisão das obras do site";
                done = reviewDone;
                total = reviewTotal;
                text = reviewTotal + " obra(s) para conferir" + (reviewDone > 0 ? " · " + reviewDone + " já conferidas" : "") + ". Depois vem a fila.";
                break;
            case "review-progress":
                reviewDone = num(e, "done");
                reviewTotal = num(e, "total");
                workName = "Revisão das obras do site";
                done = reviewDone;
                total = reviewTotal;
                text = reviewDone + " de " + reviewTotal + " obras conferidas · " + num(e, "news") + " com capítulos novos (+" + num(e, "added") + ")";
                break;
            case "review-done":
                reviewDone = 0;
                reviewTotal = 0;
                workName = "Modo automático";
                done = 0;
                total = 0;
                text = "Revisão concluída: " + num(e, "checked") + " obra(s), " + num(e, "news") + " com capítulos novos (+" + num(e, "added") + "). Agora a fila.";
                break;
            case "auto-idle":
                workName = "Modo automático";
                done = 0;
                total = 0;
                countdownEnd = at + num(e, "ms");
                text = "Tudo em dia. Hoje: " + addToday(0) + " capítulo(s). Olha de novo em " + clock(num(e, "ms"));
                if (wakeLock != null) { try { wakeLock.acquire(WAKE_MS); } catch (RuntimeException ignored) { /* ok */ } }
                break;
            case "auto-hold":
                workName = "Modo automático";
                done = 0;
                total = 0;
                text = e.get("reason") + ". Continua sozinho quando der.";
                break;
            case "run-hold":
                countdownEnd = at + num(e, "ms");
                text = e.get("reason") + " Tenta de novo sozinho.";
                break;
            case "pull-probe":
                workName = "Obras " + e.get("label");
                done = 0;
                total = 0;
                text = "Procurando os formatos na MediocreScan (só desta vez)…";
                break;
            case "pull-progress":
                workName = "Obras " + e.get("label");
                done = 0;
                total = 0;
                text = num(e, "seen") + " olhada(s) · " + num(e, "queued") + " nova(s) na fila · " + num(e, "onSite") + " já no site";
                break;
            case "pull-start":
            case "pull-done":
                return;
            case "work-start": {
                workName = String.valueOf(e.get("name"));
                total = num(e, "total");
                done = 0;
                long left = num(e, "left");
                if (reviewTotal > 0) {
                    // Revisão: a barra mostra as obras conferidas; o texto diz se esta tem capítulo novo.
                    text = "Revisão " + Math.min(reviewTotal, reviewDone + 1) + " de " + reviewTotal + ": "
                        + (total > 0 ? total + " capítulo(s) novo(s)" : "sem capítulo novo");
                    if (total == 0) { done = reviewDone; total = reviewTotal; }
                } else text = total + " capítulo(s) para enviar" + (left > 1 ? " · mais " + (left - 1) + " obra(s) depois" : "");
                if (wakeLock != null) { try { wakeLock.acquire(WAKE_MS); } catch (RuntimeException ignored) { /* ok */ } }
                break;
            }
            case "chapters-start":
                workName = String.valueOf(e.get("name"));
                total = num(e, "count");
                done = 0;
                text = total + " capítulo(s) escolhido(s)";
                break;
            case "sending":
                text = e.get("works") != null && num(e, "works") > 1
                    ? "Baixando " + num(e, "total") + " capítulos de " + num(e, "works") + " obras"
                    : "Enviando capítulos " + num(e, "from") + " a " + num(e, "to") + " de " + num(e, "total");
                break;
            case "wheel": {
                List<Object> slots = Json.arr(e.get("slots"));
                int n = slots == null ? 0 : slots.size();
                if (n == 0) return;
                long got = 0, want = 0;
                String focusName = null;
                for (Object o : slots) {
                    Map<String, Object> m = Json.obj(o);
                    if (m == null) continue;
                    got += num(m, "got");
                    want += num(m, "total");
                    if (m != null && Json.truthy(m.get("focus"))) focusName = String.valueOf(m.get("name"));
                }
                workName = focusName != null ? "Escolhida: " + focusName : n + " obra(s) ao mesmo tempo";
                done = got;
                total = want;
                return;
            }
            case "wheel-lote":
                text = "Lote de " + num(e, "batch") + " capítulos em " + num(e, "works") + " obra(s) · +" + num(e, "added")
                    + " · " + clock(num(e, "batchMs")) + ". Hoje: " + addToday(0);
                break;
            case "focus-start":
                workName = "Escolhida: " + e.get("name");
                text = (num(e, "chapters") > 0 ? num(e, "chapters") + " capítulos" : "Todos os capítulos que faltam") + " na frente de tudo";
                break;
            case "focus-done":
                workName = "Modo automático";
                text = e.get("name") + ": +" + num(e, "added") + " capítulo(s). O automático continua.";
                break;
            case "fetching":
                text = "Baixando capítulo " + num(e, "pos") + " de " + num(e, "total");
                break;
            case "api-wait":
                countdownEnd = at + num(e, "ms");
                text = "Próximo pedido à MediocreScan em " + clock(num(e, "ms")) + (num(e, "gapMs") >= 60_000 ? " (1 por minuto)" : "");
                break;
            case "posting":
                text = "Publicando " + num(e, "count") + " capítulo(s) no site…";
                break;
            case "progress":
                done = num(e, "done");
                total = num(e, "total");
                text = done + " de " + total + " capítulos · +" + num(e, "added") + " no site"
                    + (e.get("batchMs") != null ? " · lote de " + num(e, "batch") + " em " + clock(num(e, "batchMs")) : "");
                break;
            case "waiting":
                countdownEnd = at + num(e, "ms");
                text = Json.truthy(e.get("cycle"))
                    ? "Pausa do ciclo: próximos " + (num(e, "next") * Math.max(1, num(e, "batches"))) + " capítulos em " + clock(num(e, "ms"))
                    : "Próximos " + (e.get("next") != null ? num(e, "next") : 5) + " capítulos em " + clock(num(e, "ms"));
                break;
            case "pause":
                countdownEnd = at + num(e, "ms");
                text = "A MediocreScan recusou (" + e.get("reason") + "). Tentativa " + num(e, "count") + " de " + num(e, "max") + " em " + clock(num(e, "ms"));
                break;
            case "net-retry":
                countdownEnd = at + num(e, "ms");
                text = "Sem conexão " + e.get("where") + " (" + e.get("detail") + "). Tentando de novo (" + num(e, "attempt") + "/" + num(e, "max") + ")";
                break;
            case "resume":
                text = "Continuando…";
                break;
            case "work-done":
                text = "Concluída: +" + num(e, "added") + " capítulo(s)" + (num(e, "later") > 0 ? " (o resto vem depois)" : "") + ". Hoje: " + addToday(0);
                break;
            case "run-done":
                endTitle = "Envio concluído";
                endText = num(e, "works") + " obra(s), " + num(e, "added") + " capítulo(s) enviados.";
                return;
            case "chapters-done":
                endTitle = "Capítulos enviados";
                endText = e.get("name") + ": +" + num(e, "added") + " capítulo(s)" + (num(e, "already") > 0 ? ", " + num(e, "already") + " já estavam no site" : "") + ".";
                return;
            case "run-stopped":
                endTitle = "Envio parado";
                endText = num(e, "added") + " capítulo(s) enviados. Continua de onde parou na próxima vez.";
                return;
            case "run-error":
                endTitle = "Envio parou com erro";
                endText = String.valueOf(e.get("message"));
                return;
            default:
                return;
        }
        if (!engineAlive() && engine == null) return;
        show(build(workName, text, (int) Math.min(Integer.MAX_VALUE, done), (int) Math.min(Integer.MAX_VALUE, total), countdownEnd, true));
    }

    /* ---------- notificação ---------- */

    private void ensureChannels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Envio de obras", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Mostra o andamento enquanto o app envia obras ao site.");
            nm.createNotificationChannel(ch);
        }
        if (nm.getNotificationChannel(CHANNEL_DONE) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_DONE, "Fim do envio", NotificationManager.IMPORTANCE_DEFAULT);
            ch.setDescription("Avisa quando um envio termina, para ou dá erro.");
            nm.createNotificationChannel(ch);
        }
    }

    private PendingIntent openApp(int flags) {
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (open == null) open = new Intent(this, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        return PendingIntent.getActivity(this, 1, open, flags);
    }

    private Notification build(String title, String text, int progress, int max, long countdownEnd, boolean withStop) {
        ensureChannels();
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        Intent stop = new Intent(this, EnvioService.class);
        stop.setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 2, stop, piFlags);
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_PROGRESS)
                .setContentIntent(openApp(piFlags))
                .addAction(0, "Parar", stopPi)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE);
        if (max > 0 && progress >= 0) b.setProgress(max, Math.min(progress, max), false);
        if (countdownEnd > System.currentTimeMillis()) {
            // Contagem regressiva ao vivo na notificação, sem precisar atualizar a cada segundo.
            b.setWhen(countdownEnd).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true);
        } else {
            b.setShowWhen(false);
        }
        return b.build();
    }

    private void show(Notification n) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(NOTIFICATION_ID, n);
    }

    private boolean goForeground(Notification n) {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                // "Uso especial": sem o limite de 6 h por dia que o Android 15 impõe à sincronização de dados.
                startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } else if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIFICATION_ID, n);
            }
            running = true;
            return true;
        } catch (RuntimeException e) {
            // O Android não deixou entrar em primeiro plano (ex.: app em segundo plano no Android 12+).
            // O trabalho continua guardado e é retomado quando o app for aberto.
            return false;
        }
    }

    private void finishForeground(String title, String text) {
        releaseLocks();
        running = false;
        try {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
            else stopForeground(true);
        } catch (RuntimeException ignored) { /* já fora do primeiro plano */ }
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null && title != null) {
            ensureChannels();
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            Notification n = new NotificationCompat.Builder(this, CHANNEL_DONE)
                    .setSmallIcon(android.R.drawable.stat_sys_upload_done)
                    .setContentTitle(title)
                    .setContentText(text)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                    .setAutoCancel(true)
                    .setContentIntent(openApp(piFlags))
                    .build();
            nm.notify(DONE_ID, n);
        }
        stopSelf();
    }

    /* ---------- energia ---------- */

    private void acquireLocks() {
        locksAt = System.currentTimeMillis();
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bmestudio:envio");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null) wakeLock.acquire(WAKE_MS);
        } catch (RuntimeException ignored) { /* segue sem trava */ }
        try {
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    // Mantém o Wi-Fi acordado com a tela apagada (senão o Android derruba a conexão).
                    @SuppressWarnings("deprecation") int mode = WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    wifiLock = wm.createWifiLock(mode, "bmestudio:envio");
                    wifiLock.setReferenceCounted(false);
                }
            }
            if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire();
        } catch (RuntimeException ignored) { /* segue sem trava */ }
    }

    private void releaseLocks() {
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (RuntimeException ignored) { /* ok */ }
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (RuntimeException ignored) { /* ok */ }
    }

    /* ---------- chamadas do plugin ---------- */

    /** Modo automático: o app pôs obras na fila; sai da espera agora. */
    static boolean wakeJob() {
        EnvioService s = current;
        if (s == null || !s.engineAlive()) return false;
        s.engine.wake();
        return true;
    }

    /**
     * Automático rodando: a obra escolhida passa na frente de tudo e recebe `chapters` capítulos (0 = todos).
     * Devolve false se o automático não está rodando (a tela liga o automático já com a obra escolhida).
     */
    static boolean focusJob(long id, String title, int chapters) {
        EnvioService s = current;
        if (s == null || !s.engineAlive() || !s.engine.autoRunning()) return false;
        s.engine.requestFocus(id, title, chapters);
        return true;
    }

    /** Automático rodando: revisa as obras do site (`force`: agora; senão só se a última foi há mais de 1 h). */
    static boolean reviewJob(boolean force) {
        EnvioService s = current;
        if (s == null || !s.engineAlive()) return false;
        s.engine.requestReview(force);
        return true;
    }

    static boolean stopJob() {
        EnvioService s = current;
        if (s == null || !s.engineAlive()) return false;
        s.engine.requestStop();
        return true;
    }

    static void updateSession(Map<String, Object> session) {
        EnvioService s = current;
        EnvioEngine e = s == null ? null : s.engine;
        if (e != null) e.updateSession(EnvioEngine.Session.from(session));
    }

    /** Login feito, renovado ou apagado na tela: vale já para o envio em andamento. */
    static void updateMauth(Map<String, Object> mauth) {
        EnvioService s = current;
        EnvioEngine e = s == null ? null : s.engine;
        if (e != null) e.updateMauth(mauth == null ? new java.util.LinkedHashMap<String, Object>() : mauth);
    }

    /** Pedido da tela à API enquanto o envio roda: mesma fila de 1 pedido por minuto. */
    static EnvioEngine.Response uiGet(Context context, String path, String token) throws IOException {
        EnvioService s = current;
        EnvioEngine e = s == null ? null : s.engine;
        if (e != null && e.isRunning()) return e.uiGet(path, token);
        EnvioEngine.Request rq = new EnvioEngine.Request();
        rq.url = EnvioEngine.API + path;
        rq.headers.put("Accept", "application/json");
        if (token != null && !token.isEmpty()) rq.headers.put("Authorization", "Bearer " + token.replaceFirst("(?i)^Bearer\\s+", ""));
        return new HttpConn(null).send(rq);
    }

    /** Login por e-mail e senha (feito no nativo para não esbarrar em CORS). Devolve a resposta crua; a tela lê. */
    static EnvioEngine.Response uiLogin(String base, String email, String senha) throws IOException {
        String b = base == null || base.trim().isEmpty() ? EnvioEngine.API : base.trim().replaceAll("/+$", "");
        EnvioEngine.Request rq = new EnvioEngine.Request();
        rq.method = "POST";
        rq.url = b + "/auth/login";
        rq.headers.put("content-type", "application/json");
        rq.headers.put("accept", "application/json");
        java.util.Map<String, Object> body = new java.util.LinkedHashMap<>();
        body.put("email", email);
        body.put("senha", senha);
        rq.body = Json.stringify(body);
        rq.timeoutMs = 30_000;
        return new HttpConn(null).send(rq);
    }

    /** Android 15: fim do tempo permitido em segundo plano (não deve acontecer com "uso especial"). */
    public void onTimeout(int startId, int fgsType) {
        systemStop = true;
        EnvioEngine e = engine;
        if (e != null) e.requestStop();
        emitLocal("log", "text", "O Android encerrou o envio em segundo plano por limite de tempo. Abra o app para continuar.");
        finishForeground("Envio pausado pelo Android", "Limite de tempo em segundo plano. Abra o app para continuar.");
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // App tirado da lista de recentes: o envio segue; se o Samsung encerrar tudo, o despertador religa.
        if (engineAlive()) EnvioWatch.alarm(this, 60_000L);
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        EnvioEngine e = engine;
        if (e != null && !e.stopRequested()) systemStop = true;
        if (e != null) e.requestStop();
        running = false;
        jsMode = false;
        releaseLocks();
        if (current == this) current = null;
        super.onDestroy();
    }
}
