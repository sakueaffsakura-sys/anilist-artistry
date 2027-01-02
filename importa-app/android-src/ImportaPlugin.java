package __PKG__;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONException;

/** Ponte entre a tela e o serviço que copia em segundo plano. */
@CapacitorPlugin(name = "Importa")
public class ImportaPlugin extends Plugin {
    private final ImportaService.Listener relay = json -> {
        try { notifyListeners("state", new JSObject(json)); } catch (JSONException ignored) { /* ok */ }
    };

    @Override
    public void load() { ImportaService.listener = relay; }

    @Override
    protected void handleOnDestroy() {
        if (ImportaService.listener == relay) ImportaService.listener = null;
        super.handleOnDestroy();
    }

    /** Começa a cópia: { code, mids: "1,2,3" (vazio = tudo que falta) }. */
    @PluginMethod
    public void start(PluginCall call) {
        String code = call.getString("code", "");
        if (code == null || code.isEmpty()) { call.reject("Sem código de envio."); return; }
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED && getActivity() != null) {
            ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 4031);
        }
        Intent i = new Intent(getContext(), ImportaService.class).setAction(ImportaService.ACTION_START)
            .putExtra("code", code).putExtra("mids", call.getString("mids", ""))
            .putExtra("auto", Boolean.TRUE.equals(call.getBoolean("auto", false)) || Boolean.TRUE.equals(call.getBoolean("on", false)))
            .putExtra("interval", call.getInt("interval", ImportaService.DEFAULT_INTERVAL));
        try {
            if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(i);
            else getContext().startService(i);
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("O Android não deixou começar a cópia: " + e.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        try { getContext().startService(new Intent(getContext(), ImportaService.class).setAction(ImportaService.ACTION_STOP)); }
        catch (RuntimeException ignored) { /* serviço já parado */ }
        call.resolve();
    }

    /** Liga ou desliga a revisão automática: { on, interval (min), code }. Ligar com o serviço parado já começa uma volta. */
    @PluginMethod
    public void setAuto(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        int every = Math.max(10, Math.min(24 * 60, call.getInt("interval", ImportaService.DEFAULT_INTERVAL)));
        android.content.SharedPreferences p = ImportaService.prefs(getContext());
        p.edit().putBoolean("auto", on).putInt("interval", every).apply();
        if (!on) {
            p.edit().remove("nextAt").apply();
            if (!ImportaService.running()) {
                try { getContext().startService(new Intent(getContext(), ImportaService.class).setAction(ImportaService.ACTION_STOP)); }
                catch (RuntimeException ignored) { /* serviço já parado */ }
            }
            call.resolve();
            return;
        }
        if (ImportaService.running()) { call.resolve(); return; }
        start(call);
    }

    /** Estado atual (o último guardado pelo serviço) e se ele está rodando. */
    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        r.put("running", ImportaService.running());
        String s = ImportaService.savedState(getContext());
        if (s != null) { try { r.put("state", new JSObject(s)); } catch (JSONException ignored) { /* ok */ } }
        r.put("log", ImportaService.savedLog(getContext()));
        android.content.SharedPreferences p = ImportaService.prefs(getContext());
        r.put("auto", p.getBoolean("auto", false));
        r.put("interval", p.getInt("interval", ImportaService.DEFAULT_INTERVAL));
        r.put("nextAt", p.getLong("nextAt", 0));
        call.resolve(r);
    }

    /** Economia de bateria: sem a liberação, alguns celulares pausam o serviço com a tela apagada. */
    @PluginMethod
    public void battery(PluginCall call) {
        JSObject r = new JSObject();
        Context c = getContext();
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        boolean free = Build.VERSION.SDK_INT < 23 || (pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName()));
        if (!free && call.getBoolean("ask", false)) {
            try {
                Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + c.getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                c.startActivity(i);
            } catch (RuntimeException ignored) { /* celular sem essa tela */ }
        }
        r.put("free", free);
        call.resolve(r);
    }
}
