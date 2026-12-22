package __PKG__;

import java.io.IOException;
import java.util.*;

/** Login da MediocreScan no envio: renovação, quedas passageiras, recusa e login novo feito na tela. */
public class LoginTest {
    static long now = 1_800_000_000_000L;
    static int fails = 0;
    static void check(boolean ok, String what) { System.out.println((ok ? "ok   " : "FALHA ") + what); if (!ok) fails++; }

    static class World implements EnvioEngine.Http, EnvioEngine.Host {
        String goodRefresh = "R1", goodToken = "T0"; int refreshStatus = 200; String refreshBody = null; int badTimes = 0, refreshes = 0, n = 0;
        List<String> types = new ArrayList<>(), holds = new ArrayList<>(); Map<String, Object> saved; EnvioEngine engine; Runnable onHold;
        public EnvioEngine.Response send(EnvioEngine.Request q) throws IOException {
            EnvioEngine.Response r = new EnvioEngine.Response(); r.status = 200;
            if (q.url.endsWith("/auth/refresh")) {
                refreshes++;
                if (badTimes != 0) { badTimes--; r.status = refreshStatus; r.body = refreshBody; return r; }
                if (!q.body.contains("\"" + goodRefresh + "\"")) { r.status = 401; r.body = "{\"message\":\"invalid\"}"; return r; }
                n++; goodToken = "T" + n; goodRefresh = "R" + (n + 1);
                r.body = "{\"data\":{\"access_token\":\"" + goodToken + "\",\"refresh_token\":\"" + goodRefresh + "\"}}"; return r;
            }
            if (q.url.contains("/obras/")) {
                if (!("Bearer " + goodToken).equals(q.headers.get("Authorization"))) { r.status = 401; r.body = "{}"; return r; }
                r.body = "{\"obr_id\":5,\"obr_nome\":\"X\",\"capitulos\":[]}"; return r;
            }
            r.body = "{\"slug\":\"x\",\"pendingCapIds\":[],\"remaining\":0}"; return r;
        }
        public void abort() { }
        public void emit(Map<String, Object> e) { String t = String.valueOf(e.get("type")); types.add(t);
            if (t.equals("run-hold")) { holds.add(String.valueOf(e.get("reason"))); if (holds.size() > 20) engine.requestStop(); if (onHold != null) onHold.run(); } }
        public void savePace(long a, long b, long c) { }
        public void saveSession(EnvioEngine.Session s) { }
        public void moved(String o) { }
        public void workDone(int i) { }
        public void saveMediocreAuth(Map<String, Object> a) { saved = a; }
    }

    static World run(World w, String refresh) {
        Map<String, Object> c = Json.map("site", "https://site.test", "session", Json.map("mode", "code", "code", "abc"),
            "mauth", Json.map("refreshToken", refresh, "idToken", "velho", "idExp", now - 1000));
        EnvioEngine e = new EnvioEngine(EnvioEngine.Config.from(c), w, w, w, new EnvioEngine.Clock() {
            public long now() { return now; } public void sleep(long ms) { now += Math.max(1, ms); } }, w);
        w.engine = e;
        e.runWorks(Arrays.asList(new EnvioEngine.WorkRef(5, "X"), new EnvioEngine.WorkRef(6, "Y")), 0);
        e.close();
        return w;
    }

    public static void main(String[] a) {
        World w = run(new World(), "R1");
        check(w.types.contains("run-done") && w.holds.isEmpty() && w.refreshes == 1, "login vencido renova sozinho e a lista termina");
        check("R2".equals(w.saved.get("refreshToken")) && w.saved.get("at") != null, "guarda a chave nova com a hora");

        w = new World(); w.badTimes = 3; w.refreshStatus = 503; w.refreshBody = "<html>fora do ar</html>"; run(w, "R1");
        check(w.types.contains("run-done") && w.holds.size() == 1 && !w.holds.get(0).contains("login de novo"), "renovação fora do ar espera e continua: " + w.holds);

        w = new World(); w.badTimes = 3; w.refreshStatus = 403; w.refreshBody = "<html>Just a moment</html>"; run(w, "R1");
        check(w.types.contains("run-done") && w.holds.size() == 1 && !w.holds.get(0).contains("login de novo"), "bloqueio 403 não vira 'login vencido'");

        final World v = new World(); final long[] t = new long[1];
        v.onHold = () -> { t[0] = now; v.engine.updateMauth(Json.map("refreshToken", "R1", "at", now)); };
        run(v, "chave-morta");
        check(v.types.contains("run-done") && v.holds.size() == 1 && v.holds.get(0).contains("Precisa de você"), "login recusado avisa e não mata a lista: " + v.holds);
        check(now - t[0] < 5 * 60_000L, "login novo na tela acorda o envio sem esperar 15 min");

        w = run(new World(), "chave-morta");
        check(w.types.contains("run-stopped") && w.holds.size() > 20, "sem login novo continua tentando até parar");
        System.exit(fails == 0 ? 0 : 1);
    }
}
