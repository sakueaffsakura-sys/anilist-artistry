package __PKG__;

import android.app.ActivityManager;
import android.app.AlarmManager;
import android.app.ApplicationExitInfo;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import java.util.List;
import java.util.Map;

/**
 * Vigia do modo automático: o Android roda este serviço a cada ~15 min, só quando há internet.
 * Se o automático estava ligado (trabalho "auto" guardado) e o serviço de envio não está rodando
 * (o Android encerrou, o app travou, a internet voltou depois de muito tempo), religa sozinho.
 * Com o app liberado da economia de bateria, o Android deixa iniciar o serviço em primeiro plano daqui.
 */
public class EnvioWatch extends JobService {
    static final int JOB_ID = 4207;
    static final long PERIOD_MS = 15 * 60_000L;

    /**
     * Despertador exato: diferente do vigia de 15 min, o Android deixa religar o envio a partir dele mesmo sem a
     * bateria "Sem restrições". Enquanto houver envio guardado, ele se marca de novo.
     */
    static final long ALARM_MS = 10 * 60_000L;

    private static PendingIntent alarmIntent(Context context) {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getBroadcast(context, JOB_ID, new Intent(context, EnvioAlarm.class), flags);
    }

    static void alarm(Context context, long ms) {
        try {
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            long at = System.currentTimeMillis() + ms;
            boolean exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
            if (Build.VERSION.SDK_INT < 23) am.set(AlarmManager.RTC_WAKEUP, at, alarmIntent(context));
            else if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarmIntent(context));
            else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarmIntent(context));
        } catch (RuntimeException ignored) { /* fica só o vigia de 15 min */ }
    }

    /** Escreve na Atividade por que o Android encerrou o app no meio de um envio (uma vez por encerramento). */
    static void noteExit(Context context) {
        if (Build.VERSION.SDK_INT < 30) return;
        try {
            EnvioStore store = EnvioStore.get(context);
            ActivityManager am = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
            if (am == null) return;
            List<ApplicationExitInfo> list = am.getHistoricalProcessExitReasons(context.getPackageName(), 0, 8);
            for (ApplicationExitInfo i : list) {
                if (!context.getPackageName().equals(i.getProcessName())) continue;
                if (i.getTimestamp() <= store.exitSeen()) return;
                store.exitSeen(i.getTimestamp());
                if (store.loadJob() == null) return;
                String when = new java.text.SimpleDateFormat("HH:mm", java.util.Locale.ROOT).format(new java.util.Date(i.getTimestamp()));
                store.append(Json.map("type", "log", "text", "O app foi encerrado às " + when + " no meio do envio: " + why(i) + "."), System.currentTimeMillis());
                return;
            }
        } catch (RuntimeException ignored) { /* só um aviso */ }
    }

    private static String why(ApplicationExitInfo i) {
        switch (i.getReason()) {
            case ApplicationExitInfo.REASON_LOW_MEMORY: return "faltou memória no celular";
            case ApplicationExitInfo.REASON_USER_REQUESTED: return "fechado pelo usuário ou pela limpeza do Samsung";
            case ApplicationExitInfo.REASON_USER_STOPPED: return "forçado a parar";
            case ApplicationExitInfo.REASON_CRASH:
            case ApplicationExitInfo.REASON_CRASH_NATIVE: return "o app travou (" + i.getDescription() + ")";
            case ApplicationExitInfo.REASON_ANR: return "o app não respondeu";
            case ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE: return "o Android achou que gastava demais";
            case 16: return "o app foi atualizado";
            default: return "motivo " + i.getReason() + " do Android" + (i.getDescription() == null ? "" : " (" + i.getDescription() + ")");
        }
    }

    static void schedule(Context context) {
        alarm(context, ALARM_MS);
        try {
            JobScheduler js = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js == null) return;
            for (JobInfo j : js.getAllPendingJobs()) if (j.getId() == JOB_ID) return;
            JobInfo info = new JobInfo.Builder(JOB_ID, new ComponentName(context, EnvioWatch.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(PERIOD_MS)
                .setPersisted(true)
                .build();
            js.schedule(info);
        } catch (RuntimeException ignored) {
            // Sem o vigia, o automático ainda volta ao abrir o app, ao reiniciar o celular ou ao atualizar.
        }
    }

    static void cancel(Context context) {
        try {
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (am != null) am.cancel(alarmIntent(context));
        } catch (RuntimeException ignored) { /* ok */ }
        try {
            JobScheduler js = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js != null) js.cancel(JOB_ID);
        } catch (RuntimeException ignored) { /* ok */ }
    }

    /** Religa o automático guardado se o serviço não estiver rodando. Devolve true se pediu para religar. */
    static boolean wake(Context context) {
        try {
            if (EnvioService.engineRunning()) return false;
            Map<String, Object> job = EnvioStore.get(context).loadJob();
            if (job == null) return false;
            // Envio comum só volta se parou há pouco; o automático volta sempre.
            if (!"auto".equals(Json.str(job.get("type")))
                && System.currentTimeMillis() - EnvioStore.get(context).beat() > EnvioService.RESUME_MAX_AGE_MS) return false;
            noteExit(context);
            Intent i = new Intent(context, EnvioService.class).setAction(EnvioService.ACTION_RESUME);
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i);
            else context.startService(i);
            return true;
        } catch (RuntimeException e) {
            // O Android não deixou iniciar daqui (app com economia de bateria): volta ao abrir o app.
            return false;
        }
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        wake(getApplicationContext());
        return false;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }
}
