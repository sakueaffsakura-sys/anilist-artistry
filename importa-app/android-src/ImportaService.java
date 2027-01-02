package __PKG__;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import java.util.ArrayList;
import java.util.LinkedList;
import java.util.List;
import java.util.Map;

/** Serviço em primeiro plano: a cópia continua com o app minimizado, a tela apagada ou o app fechado. */
public class ImportaService extends Service {
    static final String ACTION_START = "importa.START", ACTION_STOP = "importa.STOP", ACTION_TICK = "importa.TICK";
    /** Revisão automática: depois de cada volta, espera este tanto (minutos) e confere tudo de novo. */
    static final int DEFAULT_INTERVAL = 30;
    static final String CHANNEL = "importa", CHANNEL_DONE = "importa-fim";
    static final int NOTIFICATION_ID = 7310;
    static final String PREFS = "importa";

    interface Listener { void onState(String json); }
    static volatile Listener listener;
    static volatile ImportaService current;

    private volatile ImportaEngine engine;
    private Thread worker;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private final LinkedList<String> logs = new LinkedList<>();
    private long lastNotify = 0, lastSave = 0;

    static boolean running() {
        ImportaService s = current;
        return s != null && s.worker != null && s.worker.isAlive();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public void onCreate() {
        super.onCreate();
        current = this;
        String saved = prefs(this).getString("log", null);
        if (saved != null) for (String l : saved.split("\n")) if (!l.isEmpty()) logs.add(l);
    }

    @Override
    public void onDestroy() {
        ImportaEngine e = engine;
        if (e != null) e.requestStop();
        releaseLocks();
        if (current == this) current = null;
        super.onDestroy();
    }

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, MODE_PRIVATE); }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            prefs(this).edit().putBoolean("auto", false).remove("nextAt").apply();
            cancelAlarm();
            ImportaEngine e = engine;
            if (e != null && running()) {
                e.requestStop();
                show(build("Parando a cópia…", "Terminando o pedido atual.", -1, 0, false));
                prefs(this).edit().remove("job").apply();
                return START_NOT_STICKY;
            }
            prefs(this).edit().remove("job").apply();
            stopSelf();
            return START_NOT_STICKY;
        }
        String code, mids;
        if (ACTION_START.equals(action)) {
            code = intent.getStringExtra("code");
            mids = intent.getStringExtra("mids");
            boolean auto = intent.getBooleanExtra("auto", false) && (mids == null || mids.isEmpty());
            int every = intent.getIntExtra("interval", DEFAULT_INTERVAL);
            prefs(this).edit().putBoolean("auto", auto).putInt("interval", Math.max(10, Math.min(24 * 60, every))).putString("autoCode", code).apply();
        } else if (ACTION_TICK.equals(action)) {
            // Hora da próxima volta da revisão automática (alarme ou celular ligado de novo).
            SharedPreferences p = prefs(this);
            code = p.getString("autoCode", null);
            mids = "";
            if (!p.getBoolean("auto", false) || code == null) { if (!running()) stopSelf(); return START_NOT_STICKY; }
        } else {
            // O Android recriou o serviço (app encerrado pela falta de memória): continua a cópia guardada.
            SharedPreferences p = prefs(this);
            boolean job = p.getBoolean("job", false), auto = p.getBoolean("auto", false);
            code = job ? p.getString("jobCode", null) : p.getString("autoCode", null);
            mids = job ? p.getString("jobMids", "") : "";
            if ((!job && !auto) || code == null) { stopSelf(); return START_NOT_STICKY; }
        }
        if (!goForeground(build("BA Importa", "Preparando a cópia…", -1, 0, true))) { stopSelf(); return START_NOT_STICKY; }
        if (running()) return START_STICKY;
        cancelAlarm();
        prefs(this).edit().remove("nextAt").putBoolean("job", true).putString("jobCode", code).putString("jobMids", mids == null ? "" : mids).apply();
        launch(code, mids);
        return START_STICKY;
    }

    private void launch(String code, String midsCsv) {
        final List<Long> only = new ArrayList<>();
        if (midsCsv != null) for (String s : midsCsv.split(",")) { try { if (!s.trim().isEmpty()) only.add(Long.parseLong(s.trim())); } catch (NumberFormatException ignored) { /* ok */ } }
        final ImportaEngine e = new ImportaEngine(code, null, null, new ImportaEngine.Host() {
            @Override public void changed(ImportaEngine x) { onChanged(x, false); }
            @Override public void log(String line) { addLog(line); }
        });
        e.deepCursor = prefs(this).getInt("deepCursor", 0);
        // Capítulos sem páginas já vistos antes: não são contados como faltando.
        try {
            Map<String, Object> np = Json.obj(Json.parse(prefs(this).getString("noPages", "{}")));
            if (np != null) for (Map.Entry<String, Object> x : np.entrySet()) { Long v = Json.whole(x.getValue()); if (v != null) e.noPages.put(Long.parseLong(x.getKey()), v); }
        } catch (Json.ParseError | NumberFormatException ignored) { /* começa do zero */ }
        engine = e;
        acquireLocks();
        worker = new Thread(() -> {
            boolean auto = prefs(this).getBoolean("auto", false) && only.isEmpty();
            try { e.run(only, auto ? ImportaEngine.DEEP_PER_RUN : 0); }
            finally {
                SharedPreferences p = prefs(ImportaService.this);
                SharedPreferences.Editor ed = p.edit();
                ed.putBoolean("job", false).putInt("deepCursor", e.deepCursor);
                ed.putString("noPages", Json.stringify(e.snapshot().get("noPages")));
                boolean authFail = "erro".equals(e.phase) && e.status.contains("código");
                boolean again = p.getBoolean("auto", false) && only.isEmpty() && !e.stopping() && !authFail;
                if (authFail) ed.putBoolean("auto", false);
                if (again) {
                    long next = System.currentTimeMillis() + p.getInt("interval", DEFAULT_INTERVAL) * 60_000L;
                    ed.putLong("nextAt", next);
                    ed.apply();
                    onChanged(e, true);
                    waitNext(e, next);
                } else {
                    ed.remove("nextAt").apply();
                    onChanged(e, true);
                    finishForeground(e);
                }
            }
        }, "importa");
        worker.start();
    }

    private synchronized void addLog(String line) {
        String t = new java.text.SimpleDateFormat("HH:mm", java.util.Locale.ROOT).format(new java.util.Date()) + " · " + line;
        logs.addFirst(t);
        while (logs.size() > 200) logs.removeLast();
        prefs(this).edit().putString("log", String.join("\n", logs)).apply();
    }

    private void onChanged(ImportaEngine e, boolean force) {
        long now = System.currentTimeMillis();
        Map<String, Object> snap = e.snapshot();
        snap.put("running", !force && running());
        SharedPreferences pp = prefs(this);
        snap.put("auto", pp.getBoolean("auto", false));
        snap.put("interval", (long) pp.getInt("interval", DEFAULT_INTERVAL));
        snap.put("nextAt", pp.getLong("nextAt", 0));
        synchronized (this) { snap.put("log", new ArrayList<Object>(logs)); }
        String json = Json.stringify(snap);
        if (force || now - lastSave > 3000) { lastSave = now; prefs(this).edit().putString("state", json).apply(); }
        Listener l = listener;
        if (l != null) { try { l.onState(json); } catch (RuntimeException ignored) { /* tela fechada */ } }
        if (!force && now - lastNotify > 1500) {
            lastNotify = now;
            long max = e.capsTotal.get(), done = e.capsDone.get();
            String title = e.currentTitle.isEmpty() ? "BA Importa" : e.currentTitle;
            String text = "copiando".equals(e.phase)
                ? "Obra " + Math.min(e.worksDone.get() + 1, Math.max(1, e.worksTotal.get())) + " de " + e.worksTotal.get() + " · " + e.capsAdded.get() + " capítulos copiados"
                : e.status;
            show(build(title, text, (int) Math.min(Integer.MAX_VALUE, done), (int) Math.min(Integer.MAX_VALUE, max), true));
        }
    }

    /* ---------- notificação ---------- */

    private void ensureChannels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel c = new NotificationChannel(CHANNEL, "Cópia em andamento", NotificationManager.IMPORTANCE_LOW);
            c.setShowBadge(false);
            nm.createNotificationChannel(c);
        }
        if (nm.getNotificationChannel(CHANNEL_DONE) == null) nm.createNotificationChannel(new NotificationChannel(CHANNEL_DONE, "Cópia terminada", NotificationManager.IMPORTANCE_DEFAULT));
    }

    private PendingIntent openApp(int flags) {
        Intent i = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (i == null) i = new Intent();
        i.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 1, i, flags);
    }

    private Notification build(String title, String text, int progress, int max, boolean withStop) {
        ensureChannels();
        int f = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
            .setOngoing(true).setOnlyAlertOnce(true).setSilent(true).setShowWhen(false)
            .setColor(0xFF14E0C8)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setContentIntent(openApp(f))
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE);
        if (withStop) {
            Intent stop = new Intent(this, ImportaService.class).setAction(ACTION_STOP);
            b.addAction(0, "Parar", PendingIntent.getService(this, 2, stop, f));
        }
        if (max > 0 && progress >= 0) b.setProgress(max, Math.min(progress, max), false);
        else if (progress < 0) b.setProgress(0, 0, true);
        return b.build();
    }

    private void show(Notification n) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(NOTIFICATION_ID, n);
    }

    private boolean goForeground(Notification n) {
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(NOTIFICATION_ID, n);
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }

    private void finishForeground(ImportaEngine e) {
        releaseLocks();
        try {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
            else stopForeground(true);
        } catch (RuntimeException ignored) { /* ok */ }
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) {
            ensureChannels();
            int f = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            String title = "pronto".equals(e.phase) ? "Cópia terminada" : "parado".equals(e.phase) ? "Cópia parada" : "A cópia parou com erro";
            nm.notify(NOTIFICATION_ID + 1, new NotificationCompat.Builder(this, CHANNEL_DONE)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(title).setContentText(e.status)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(e.status))
                .setColor(0xFF7C4DFF).setAutoCancel(true).setContentIntent(openApp(f)).build());
        }
        stopSelf();
    }

    /* ---------- revisão automática ---------- */

    /** Fica em primeiro plano avisando a próxima volta e marca o alarme; sem trava de CPU enquanto espera. */
    private void waitNext(ImportaEngine e, long at) {
        releaseLocks();
        String hora = new java.text.SimpleDateFormat("HH:mm", java.util.Locale.ROOT).format(new java.util.Date(at));
        String text = e.status + " Próxima revisão às " + hora + ".";
        show(build("Revisão automática ligada", text, 0, 0, true));
        android.app.AlarmManager am = (android.app.AlarmManager) getSystemService(ALARM_SERVICE);
        if (am != null) {
            PendingIntent pi = tickIntent(this);
            try {
                if (Build.VERSION.SDK_INT >= 23) am.setAndAllowWhileIdle(android.app.AlarmManager.RTC_WAKEUP, at, pi);
                else am.set(android.app.AlarmManager.RTC_WAKEUP, at, pi);
            } catch (RuntimeException ignored) { /* sem alarme: volta quando o app abrir */ }
        }
    }

    static PendingIntent tickIntent(Context c) {
        int f = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        Intent i = new Intent(c, ImportaService.class).setAction(ACTION_TICK);
        return Build.VERSION.SDK_INT >= 26 ? PendingIntent.getForegroundService(c, 3, i, f) : PendingIntent.getService(c, 3, i, f);
    }

    private void cancelAlarm() {
        android.app.AlarmManager am = (android.app.AlarmManager) getSystemService(ALARM_SERVICE);
        if (am != null) { try { am.cancel(tickIntent(this)); } catch (RuntimeException ignored) { /* ok */ } }
    }

    private void acquireLocks() {
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null && wakeLock == null) { wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "baimporta:copia"); wakeLock.setReferenceCounted(false); }
            if (wakeLock != null) wakeLock.acquire(6 * 60 * 60_000L);
        } catch (RuntimeException ignored) { /* segue sem trava */ }
        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null && wifiLock == null) {
                @SuppressWarnings("deprecation") int mode = WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                wifiLock = wm.createWifiLock(mode, "baimporta:copia");
                wifiLock.setReferenceCounted(false);
            }
            if (wifiLock != null) wifiLock.acquire();
        } catch (RuntimeException ignored) { /* ok */ }
    }

    private void releaseLocks() {
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (RuntimeException ignored) { /* ok */ }
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (RuntimeException ignored) { /* ok */ }
    }

    /** Estado guardado (para a tela ao abrir o app). */
    static String savedState(Context c) { return prefs(c).getString("state", null); }
    static String savedLog(Context c) { return prefs(c).getString("log", ""); }
}
