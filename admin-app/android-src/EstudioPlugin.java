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
import java.util.Map;
import org.json.JSONException;

/** Ponte entre a tela (JavaScript) e o serviço que envia em segundo plano. */
@CapacitorPlugin(name = "Estudio")
public class EstudioPlugin extends Plugin {
    private static volatile EstudioPlugin instance;
    private final EnvioService.Listener relay = new EnvioService.Listener() {
        @Override
        public void onEvent(String json) {
            try { notifyListeners("engine", new JSObject(json)); } catch (JSONException ignored) { /* evento malformado */ }
        }
    };

    @Override
    public void load() {
        instance = this;
        EnvioService.listener = relay;
        if (!EnvioService.engineRunning()) EnvioWatch.noteExit(getContext());
    }

    @Override
    protected void handleOnDestroy() {
        if (instance == this) instance = null;
        if (EnvioService.listener == relay) EnvioService.listener = null;
        super.handleOnDestroy();
    }

    private void askNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33
                && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && getActivity() != null) {
            ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 4021);
        }
    }

    /* ---------- envio nativo ---------- */

    /** Começa um envio no serviço: { job: {type:"works"|"chapters", ...}, config: {site, token, session, ...} }. */
    @PluginMethod
    public void startJob(PluginCall call) {
        JSObject job = call.getObject("job");
        JSObject config = call.getObject("config");
        if (job == null || config == null) {
            call.reject("Faltam os dados do envio.");
            return;
        }
        askNotificationPermission();
        Intent intent = new Intent(getContext(), EnvioService.class);
        intent.setAction(EnvioService.ACTION_JOB);
        intent.putExtra("job", job.toString());
        intent.putExtra("config", config.toString());
        try {
            ContextCompat.startForegroundService(getContext(), intent);
            JSObject r = new JSObject();
            r.put("started", true);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("O Android não deixou começar o envio em segundo plano (" + e.getClass().getSimpleName() + ").");
        }
    }

    @PluginMethod
    public void stopJob(PluginCall call) {
        JSObject r = new JSObject();
        r.put("stopping", EnvioService.stopJob());
        call.resolve(r);
    }

    /** Modo automático ligado: revisa as obras do site (force = agora; sem force, só se a última foi há mais de 1 h). */
    @PluginMethod
    public void reviewJob(PluginCall call) {
        JSObject r = new JSObject();
        r.put("ok", EnvioService.reviewJob(Boolean.TRUE.equals(call.getBoolean("force", false))));
        call.resolve(r);
    }

    /** Modo automático ligado: a obra escolhida vai na frente (chapters 0 = todos). ok=false se ele não está rodando. */
    @PluginMethod
    public void focusJob(PluginCall call) {
        Long id = call.getLong("id");
        JSObject r = new JSObject();
        if (id == null || id <= 0) { call.reject("Obra inválida."); return; }
        Integer ch = call.getInt("chapters", 0);
        r.put("ok", EnvioService.focusJob(id, call.getString("title"), ch == null ? 0 : Math.max(0, ch)));
        call.resolve(r);
    }

    /** Modo automático ligado: acorda da espera porque há obras novas na fila. */
    @PluginMethod
    public void wakeJob(PluginCall call) {
        JSObject r = new JSObject();
        r.put("woken", EnvioService.wakeJob());
        call.resolve(r);
    }

    /** Números dos formatos da MediocreScan que o automático descobriu (ex.: {"7": "Shoujo"}), para as abas da tela. */
    @PluginMethod
    public void formats(PluginCall call) {
        JSObject r = new JSObject();
        try {
            EnvioStore st = EnvioStore.get(getContext());
            java.util.Map<String, Object> p = st.loadPull();
            java.util.Map<String, Object> out = new java.util.LinkedHashMap<>();
            Object f = p == null ? null : p.get("formats");
            if (f instanceof java.util.Map) for (java.util.Map.Entry<?, ?> e : ((java.util.Map<?, ?>) f).entrySet()) out.put(String.valueOf(e.getKey()), e.getValue());
            java.util.Map<String, Object> u = st.loadUserFormats();
            if (u != null) out.putAll(u);
            r.put("formats", new JSObject(Json.stringify(out)));
        } catch (JSONException | RuntimeException e) {
            r.put("formats", new JSObject());
        }
        call.resolve(r);
    }

    /** Catálogo guardado no celular, para a busca da tela. */
    @PluginMethod
    public void catalog(PluginCall call) {
        JSObject r = new JSObject();
        try {
            Catalogo c = Catalogo.get(getContext().getFilesDir());
            r.put("size", c.size());
            r.put("json", c.json());
        } catch (RuntimeException e) {
            r.put("size", 0);
            r.put("json", "[]");
        }
        call.resolve(r);
    }

    /** O dono confirmou na tela que o número `id` é o formato `name` (vale para a tela e para o automático). */
    @PluginMethod
    public void setFormat(PluginCall call) {
        Long id = call.getLong("id");
        String name = call.getString("name");
        if (id == null || id <= 0 || name == null || name.trim().isEmpty()) { call.reject("Formato inválido."); return; }
        EnvioStore.get(getContext()).saveUserFormat(id, name.trim());
        call.resolve(new JSObject());
    }

    /** Eventos desde `since` + estado (rodando, trabalho guardado, sessão renovada). */
    @PluginMethod
    public void events(PluginCall call) {
        long since = (long) Math.max(0, call.getDouble("since", 0d));
        String json = EnvioStore.get(getContext()).eventsJson(since, EnvioService.engineRunning());
        try {
            call.resolve(new JSObject(json));
        } catch (JSONException e) {
            call.reject("Não foi possível ler o andamento do envio.");
        }
    }

    /** A tela renovou a sessão: o serviço passa a usar a nova (evita usar um token de renovação vencido). */
    @PluginMethod
    public void setSession(PluginCall call) {
        JSObject s = call.getObject("session");
        if (s != null) {
            try {
                Map<String, Object> m = Json.obj(Json.parse(s.toString()));
                if (m != null) {
                    EnvioStore.get(getContext()).saveSession(m);
                    EnvioService.updateSession(m);
                }
            } catch (Json.ParseError ignored) { /* sessão malformada */ }
        }
        call.resolve();
    }

    /** Login da MediocreScan feito, renovado ou apagado na tela: o serviço passa a usar o mesmo. */
    @PluginMethod
    public void setMauth(PluginCall call) {
        JSObject s = call.getObject("mauth");
        try {
            Map<String, Object> m = s == null ? null : Json.obj(Json.parse(s.toString()));
            EnvioStore.get(getContext()).saveMauth(m);
            EnvioService.updateMauth(m);
        } catch (Json.ParseError ignored) { /* login malformado */ }
        call.resolve();
    }

    /** Pedido da tela à API da MediocreScan durante um envio (entra na fila de 1 por minuto do envio). */
    @PluginMethod
    public void mediocreGet(final PluginCall call) {
        final String path = call.getString("path", "");
        final String token = call.getString("token", "");
        if (path == null || !path.startsWith("/") || path.length() > 400 || path.contains("://") || path.matches(".*\\s.*")) {
            call.reject("Endereço inválido.");
            return;
        }
        final Context context = getContext();
        // Thread própria: a espera pela vez pode levar até 1 minuto e não pode travar os outros plugins.
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    EnvioEngine.Response r = EnvioService.uiGet(context, path, token);
                    JSObject o = new JSObject();
                    o.put("status", r.status);
                    o.put("body", r.body);
                    call.resolve(o);
                } catch (Exception e) {
                    call.reject("Sem conexão com a MediocreScan. Confira a internet do celular.");
                }
            }
        }, "estudio-tela-api").start();
    }

    /** Login por e-mail e senha, feito no nativo (sem CORS). Devolve {status, body}; a tela lê o token/refresh. */
    @PluginMethod
    public void mediocreLogin(final PluginCall call) {
        final String base = call.getString("base", "");
        final String email = call.getString("email", "");
        final String senha = call.getString("senha", "");
        if (email == null || email.isEmpty() || senha == null || senha.isEmpty()) {
            call.reject("Digite o e-mail e a senha.");
            return;
        }
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    EnvioEngine.Response r = EnvioService.uiLogin(base, email, senha);
                    JSObject o = new JSObject();
                    o.put("status", r.status);
                    o.put("body", r.body);
                    call.resolve(o);
                } catch (Exception e) {
                    call.reject("Sem conexão com a MediocreScan. Confira a internet do celular.");
                }
            }
        }, "estudio-login").start();
    }

    /* ---------- modo antigo (a tela envia; o serviço só mostra a notificação) ---------- */

    @PluginMethod
    public void start(PluginCall call) {
        if (EnvioService.engineRunning()) {
            call.resolve();
            return;
        }
        askNotificationPermission();
        Intent intent = new Intent(getContext(), EnvioService.class);
        intent.setAction(EnvioService.ACTION_START);
        intent.putExtra("title", call.getString("title", "Enviando obras"));
        intent.putExtra("text", call.getString("text", ""));
        try {
            ContextCompat.startForegroundService(getContext(), intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Não foi possível iniciar o envio em segundo plano.");
        }
    }

    @PluginMethod
    public void update(PluginCall call) {
        if (!EnvioService.running || !EnvioService.jsMode) {
            call.resolve();
            return;
        }
        Intent intent = new Intent(getContext(), EnvioService.class);
        intent.setAction(EnvioService.ACTION_UPDATE);
        intent.putExtra("title", call.getString("title", "Enviando obras"));
        intent.putExtra("text", call.getString("text", ""));
        intent.putExtra("progress", call.getInt("progress", -1));
        intent.putExtra("max", call.getInt("max", 0));
        try {
            getContext().startService(intent);
        } catch (Exception ignored) {
            // A notificação só deixa de atualizar; o envio continua.
        }
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        // Nunca derruba o motor nativo: só encerra a notificação do modo antigo.
        if (!EnvioService.engineRunning() && EnvioService.jsMode) {
            getContext().stopService(new Intent(getContext(), EnvioService.class));
        }
        call.resolve();
    }

    /* ---------- bateria ---------- */

    @PluginMethod
    public void batteryStatus(PluginCall call) {
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        JSObject result = new JSObject();
        result.put("ignoring", pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        call.resolve(result);
    }

    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        } catch (Exception e) {
            Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(fallback);
        }
        call.resolve();
    }

    /** Abre a tela de bateria do app (Samsung: "Sem restrições"). */
    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Não foi possível abrir as configurações do app.");
        }
    }

    /** Botão "Parar" da notificação no modo antigo. */
    static void emitStop() {
        EstudioPlugin p = instance;
        if (p != null) p.notifyListeners("stopRequested", new JSObject());
    }
}
