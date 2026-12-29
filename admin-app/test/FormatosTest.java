package __PKG__;

import java.io.IOException;
import java.util.*;

/** Formatos puxados pelo automático: ligar um formato novo (Comic) procura o número dele na hora e põe as obras na fila. */
public class FormatosTest {
    static long now = 1_800_000_000_000L;
    static int fails = 0;
    static void check(boolean ok, String what) { System.out.println((ok ? "ok   " : "FALHA ") + what); if (!ok) fails++; }

    static class World implements EnvioEngine.Http, EnvioEngine.Host {
        boolean comic = false; Map<String, Object> pull; EnvioEngine engine; List<String> asked = new ArrayList<>(), enq = new ArrayList<>(); int plans = 0;
        public EnvioEngine.Response send(EnvioEngine.Request q) throws IOException {
            EnvioEngine.Response r = new EnvioEngine.Response(); r.status = 200;
            if (!q.url.startsWith("https://site.test")) {
                asked.add(q.url);
                if (q.url.endsWith("/formatos")) r.body = "[{\"formt_id\":3,\"formt_nome\":\"Shoujo\"}" + (comic ? ",{\"formt_id\":1,\"formt_nome\":\"Comic\"},{\"formt_id\":2,\"formt_nome\":\"Comic 2\"}" : "") + "]";
                else if (q.url.contains("formato=1") && !q.url.contains("offset")) r.body = "[{\"obr_id\":500,\"obr_nome\":\"Obra Comic\",\"formato\":{\"formt_id\":1,\"formt_nome\":\"Comic\"}}]";
                else r.body = "[]";
                return r;
            }
            if (q.body.contains("\"enqueue\"")) enq.add(q.body);
            if (q.body.contains("\"plan\"") && ++plans >= 2) engine.requestStop();
            r.body = "{\"ok\":true,\"queue\":[],\"items\":[],\"sync\":[],\"imported\":[],\"queued\":[],\"added\":1}";
            return r;
        }
        public void abort() { }
        public void emit(Map<String, Object> e) { }
        public void savePace(long a, long b, long c) { }
        public void saveSession(EnvioEngine.Session s) { }
        public void moved(String o) { }
        public void workDone(int i) { }
        public Map<String, Object> loadPull() { return pull; }
        public void savePull(Map<String, Object> p) { pull = p; }
        void run(String... keys) {
            plans = 0; asked.clear();
            Map<String, Object> c = Json.map("site", "https://site.test", "token", "t", "session", Json.map("mode", "code", "code", "abc"));
            engine = new EnvioEngine(EnvioEngine.Config.from(c), this, this, this, new EnvioEngine.Clock() {
                public long now() { return now; } public void sleep(long ms) { now += Math.max(1, ms); } }, this);
            engine.runAuto(EnvioEngine.AutoOptions.from(Json.map("type", "auto", "review", false, "requests", false, "discover", false, "pull", new ArrayList<Object>(Arrays.asList((Object[]) keys)))));
            engine.close();
        }
    }

    public static void main(String[] a) {
        check(EnvioEngine.AutoOptions.from(new HashMap<String, Object>()).pull.contains("comic"), "trabalho guardado sem a opção também puxa Comic");
        World w = new World();
        w.run("shoujo");
        check(w.enq.isEmpty(), "só Shoujo: nenhum Comic na fila");
        w.comic = true;
        w.run("comic", "shoujo");
        check(w.asked.stream().anyMatch(u -> u.contains("formato=1")) && w.asked.stream().anyMatch(u -> u.contains("formato=2")), "ligou Comic: acha Comic e Comic 2 na hora");
        check(w.enq.size() == 1 && w.enq.get(0).contains("500"), "a obra Comic entrou na fila");
        w.run("comic", "shoujo");
        check(w.asked.stream().noneMatch(u -> u.endsWith("/formatos")), "depois não procura os formatos de novo");
        System.exit(fails == 0 ? 0 : 1);
    }
}
