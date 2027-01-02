package __PKG__;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/** Celular ligado de novo ou app atualizado: com a revisão automática ligada, ela volta sozinha. */
public class ImportaBoot extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent intent) {
        if (!ImportaService.prefs(c).getBoolean("auto", false)) return;
        Intent i = new Intent(c, ImportaService.class).setAction(ImportaService.ACTION_TICK);
        try {
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
            else c.startService(i);
        } catch (RuntimeException ignored) { /* o Android não deixou: volta quando o app abrir */ }
    }
}
