package __PKG__;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Despertador do envio: a cada ~10 min confere se o serviço está vivo e religa se o Android o encerrou. */
public class EnvioAlarm extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (EnvioStore.get(context).loadJob() == null) return;
        EnvioWatch.alarm(context, EnvioWatch.ALARM_MS);
        EnvioWatch.wake(context);
    }
}
