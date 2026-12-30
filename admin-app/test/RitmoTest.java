package __PKG__;

import java.io.IOException;
import java.util.*;

/** Ritmo do automático: lotes cheios com várias obras, fila que não trava em obra impossível e nenhum pedido à toa. */
public class RitmoTest {
    static long now = 1_800_000_000_000L;
    static int fails = 0;
    static void check(boolean ok, String what) { System.out.println((ok ? "ok   " : "FALHA ") + what); if (!ok) fails++; }

    /**
     * Site com as obras 1..60 (cada uma com 3 capítulos novos na fonte). Fila: 901..905 têm o título de obra do site
     * ligada a outro código (nunca entram), 906 falha sempre e 1001.. são obras novas de 40 capítulos.
     */
    static class World implements EnvioEngine.Http, EnvioEngine.Host {
        EnvioEngine engine; Map<String, Object> pull, review;
        long start = now, limitMs = 6 * 3600_000L; int works = 1, clashTries = 0, api = 0, maxHour = 0;
        boolean sameTitle = false;
        final List<Long> queue = new ArrayList<>(), removed = new ArrayList<>(); final Set<Long> running = new HashSet<>();
        final Map<Long, Set<Long>> sent = new HashMap<>(); final Map<Long, Long> first = new HashMap<>(); final List<String> logs = new ArrayList<>();
        final List<Integer> lots = new ArrayList<>(); final ArrayDeque<Long> last = new ArrayDeque<>(); final List<List<Map<String, Object>>> seen = new ArrayList<>();
        World() { for (long i = 901; i <= 906; i++) queue.add(i); for (long i = 1001; i <= 1080; i++) queue.add(i); }
        long caps(long id) { return id <= 60 ? 13 : 40; }
        long have(long id) { return (id <= 60 ? 10 : 0) + (sent.containsKey(id) ? sent.get(id).size() : 0); }
        boolean clash(long id) { return id >= 901 && id <= 905; }
        String title(long id) { return clash(id) && sameTitle ? "Óbra " + (id - 900) : clash(id) ? "Outro nome " + id : "Obra " + id; }
        public EnvioEngine.Response send(EnvioEngine.Request q) throws IOException {
            EnvioEngine.Response r = new EnvioEngine.Response(); r.status = 200;
            if (now - start > limitMs) engine.requestStop();
            if (!q.url.startsWith("https://site.test")) { r.body = source(q.url); return r; }
            Map<String, Object> b;
            try { b = Json.obj(Json.parse(q.body)); } catch (Exception e) { throw new IOException(e); }
            String act = Json.str(b.get("action"));
            Long id = Json.whole(b.get("obraId"));
            if ("site_list".equals(act)) {
                List<Object> l = new ArrayList<>(); long p = Json.whole(b.get("page"));
                for (long i = (p - 1) * 30 + 1; i <= Math.min(60, p * 30); i++) l.add(Json.map("source_mediocre_id", i, "title", "Obra " + i, "slug", "obra-" + i, "kind", "Shoujo", "status", "Em andamento", "views", 100 - i, "chapter_count", have(i)));
                r.body = Json.stringify(Json.map("items", l, "total", 60, "pageSize", 30));
            } else if ("check".equals(act)) {
                List<Object> in = new ArrayList<>(), qd = new ArrayList<>();
                for (Object o : Json.arr(b.get("ids"))) { long i = Json.whole(o); if (i <= 60) in.add(i); else if (queue.contains(i)) qd.add(i); }
                r.body = Json.stringify(Json.map("imported", in, "queued", qd, "failed", new ArrayList<Object>()));
            } else if ("plan".equals(act)) {
                List<Object> ids = new ArrayList<>(), items = new ArrayList<>();
                for (Long i : queue) { if (ids.size() >= 50) break; ids.add(i); items.add(Json.map("id", i, "title", title(i), "status", running.contains(i) ? "running" : "waiting", "priority", 0, "chapters_on_site", have(i))); }
                r.body = Json.stringify(Json.map("queue", ids, "items", items, "sync", new ArrayList<Object>()));
            } else if ("queue_remove".equals(act)) {
                for (Object o : Json.arr(b.get("obraIds"))) { queue.remove(Json.whole(o)); removed.add(Json.whole(o)); }
                r.body = "{\"removed\":1}";
            } else if ("enqueue".equals(act)) {
                for (Object o : Json.arr(b.get("items"))) { Long i = Json.whole(Json.obj(o).get("obraId")); if (!queue.contains(i)) queue.add(i); }
                r.body = "{\"added\":1}";
            } else if ("work".equals(act)) {
                if (id == 906) { r.status = 400; r.body = "{\"error\":\"Não foi possível criar.\"}"; return r; }
                List<Object> pend = new ArrayList<>();
                for (long c = have(id) + 1; c <= caps(id); c++) pend.add(id * 1000 + c);
                r.body = Json.stringify(Json.map("slug", clash(id) ? "obra-" + (id - 900) : "obra-" + id, "created", false, "pendingCapIds", pend, "remaining", pend.size()));
            } else if ("chapters".equals(act)) {
                if (clash(id)) { clashTries++; r.status = 400; r.body = "{\"error\":\"Envie primeiro os dados da obra.\"}"; return r; }
                List<Object> ch = Json.arr(b.get("chapters"));
                if (!sent.containsKey(id)) { sent.put(id, new HashSet<Long>()); first.put(id, now); }
                for (Object c : ch) sent.get(id).add(Json.whole(Json.obj(c).get("capId")));
                r.body = Json.stringify(Json.map("added", ch.size(), "skipped", 0));
            } else if ("finish".equals(act)) {
                if (Json.whole(b.get("remaining")) == 0) { queue.remove(id); running.remove(id); } else if (queue.contains(id)) running.add(id);
                r.body = "{\"ok\":true}";
            } else r.body = "{\"ok\":true}";
            return r;
        }
        String source(String u) {
            if (!u.contains("cdn")) {
                api++; last.add(now);
                while (now - last.peek() > 3600_000L) last.poll();
                maxHour = Math.max(maxHour, last.size());
            }
            if (u.endsWith("/formatos")) return "[{\"formt_id\":3,\"formt_nome\":\"Shoujo\"}]";
            if (u.contains("/atualizadas-recentes?formato=3")) {
                long off = u.contains("offset=") ? Long.parseLong(u.substring(u.indexOf("offset=") + 7)) : 0;
                List<Object> l = new ArrayList<>();
                for (long i = off + 1; i <= Math.min(60, off + 30); i++) l.add(Json.map("obr_id", i, "obr_nome", "Obra " + i, "formato", Json.map("formt_id", 3, "formt_nome", "Shoujo"),
                    "capitulos", new ArrayList<Object>(Arrays.asList((Object) Json.map("cap_id", i * 1000 + caps(i), "cap_num", caps(i))))));
                return Json.stringify(l);
            }
            if (u.matches(".*/obras/\\d+$")) {
                long id = Long.parseLong(u.substring(u.lastIndexOf('/') + 1));
                List<Object> caps = new ArrayList<>();
                for (long c = 1; c <= caps(id); c++) caps.add(Json.map("cap_id", id * 1000 + c, "cap_num", c));
                return Json.stringify(Json.map("obr_id", id, "obr_nome", title(id), "formato", Json.map("formt_id", 3, "formt_nome", "Shoujo"), "capitulos", caps));
            }
            if (u.matches(".*/capitulos/\\d+$")) {
                long c = Long.parseLong(u.substring(u.lastIndexOf('/') + 1));
                return Json.stringify(Json.map("cap_id", c, "cap_num", c % 1000, "cap_paginas", new ArrayList<Object>(Arrays.asList((Object) Json.map("src", "1.webp")))));
            }
            return "[]";
        }
        public void abort() { }
        public void emit(Map<String, Object> e) {
            String t = String.valueOf(e.get("type"));
            if (t.equals("log")) logs.add((now - start) / 60000 + " min: " + e.get("text"));
            if (t.equals("wheel-lote")) lots.add(((Number) e.get("batch")).intValue());
        }
        public void savePace(long a, long b, long c) { }
        public void saveSession(EnvioEngine.Session s) { }
        public void moved(String o) { }
        public void workDone(int i) { }
        public Map<String, Object> loadPull() { return pull; }
        public void savePull(Map<String, Object> p) { pull = p; }
        public Map<String, Object> loadReview() { return review; }
        public void saveReview(Map<String, Object> m) { review = m; }
        long total() { long n = 0; for (Set<Long> s : sent.values()) n += s.size(); return n; }
        World run() {
            Map<String, Object> c = Json.map("site", "https://site.test", "token", "t", "session", Json.map("mode", "code", "code", "abc"), "cycle", Json.map("batch", 15, "gap", 33, "batches", 1, "pause", 180));
            engine = new EnvioEngine(EnvioEngine.Config.from(c), this, this, this, new EnvioEngine.Clock() {
                public long now() { return now; } public void sleep(long ms) { now += Math.max(1, ms); } }, this);
            engine.runAuto(EnvioEngine.AutoOptions.from(Json.map("type", "auto", "review", true, "requests", false, "discover", false, "works", works, "perWork", works > 1 ? 10 : 0, "pull", new ArrayList<Object>(Arrays.asList((Object) "shoujo")))));
            engine.close();
            return this;
        }
        String line() {
            long up = 0; for (long i = 1; i <= 60; i++) if (have(i) >= 13) up++;
            long q0 = Long.MAX_VALUE; for (Map.Entry<Long, Long> e : first.entrySet()) if (e.getKey() > 1000) q0 = Math.min(q0, e.getValue());
            return total() / (limitMs / 3600_000L) + " cap/h, " + up + "/60 atualizadas, fila começou em " + (q0 == Long.MAX_VALUE ? -1 : (q0 - start) / 60000) + " min, no máximo " + maxHour + " pedidos à API por hora, " + clashTries + " tentativas nas impossíveis";
        }
    }

    public static void main(String[] a) {
        World one = new World().run();
        System.out.println("     1 obra por vez: " + one.line());
        World many = new World(); many.works = 15; many.run();
        System.out.println("     15 obras: " + many.line());
        World t = new World(); t.sameTitle = true; t.run();
        System.out.println("     título igual: " + t.line());
        for (World w : new World[] { one, many }) {
            String k = w == one ? "1 obra: " : "15 obras: ";
            check(w.total() >= 150 * 6, k + "pelo menos 150 capítulos por hora com lote de 15");
            check(w.sent.entrySet().stream().filter(e -> e.getKey() <= 60 && e.getValue().size() == 3).count() == 60, k + "as 60 obras do site recebem os capítulos novos");
            check(w.first.entrySet().stream().anyMatch(e -> e.getKey() > 1000 && e.getValue() - w.start < 20 * 60_000L), k + "a fila anda desde o começo");
            check(w.clashTries == 0 && w.removed.containsAll(Arrays.asList(901L, 902L, 903L, 904L, 905L)), k + "obra de título repetido sai da fila sem gastar capítulos");
            check(w.maxHour <= 260, k + "pedidos à API continuam moderados (" + w.maxHour + "/h)");
        }
        long full = one.lots.stream().filter(n -> n == 15).count();
        check(full * 10 >= one.lots.size() * 9, "9 em cada 10 lotes saem cheios (" + full + " de " + one.lots.size() + ")");
        check(t.removed.containsAll(Arrays.asList(901L, 902L, 903L, 904L, 905L)) && t.logs.stream().anyMatch(l -> l.contains("já está no site com outro código")), "título igual é visto sem abrir a obra");
        if (fails > 0) for (String l : one.logs.subList(0, Math.min(30, one.logs.size()))) System.out.println("  · " + l);
        System.exit(fails == 0 ? 0 : 1);
    }
}
