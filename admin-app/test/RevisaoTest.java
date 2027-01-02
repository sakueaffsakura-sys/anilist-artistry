package __PKG__;

import java.io.File;
import java.io.IOException;
import java.util.*;

/** Revisão das obras do site: anda junto com a fila, usa as listas (30 obras por pedido) e não para por erro. */
public class RevisaoTest {
    static long now = 1_800_000_000_000L;
    static int fails = 0;
    static void check(boolean ok, String what) { System.out.println((ok ? "ok   " : "FALHA ") + what); if (!ok) fails++; }

    /** Site com as obras 1..60 (10 capítulos cada) e a obra 900 na fila com 40 capítulos. Na fonte, a 45 tem 12. */
    static class World implements EnvioEngine.Http, EnvioEngine.Host {
        EnvioEngine engine; Map<String, Object> pull, review; boolean listsDown = false, oldSite = false, clash = false; long start = now, limitMs = 3 * 3600_000L, reviewEnd = 0;
        int opens = 0, pages = 0, refused = 0; List<Long> openedIds = new ArrayList<>(); Map<Long, Set<Long>> sent = new HashMap<>(); Map<Long, Long> firstSent = new HashMap<>(); List<String> logs = new ArrayList<>();
        long caps(long id) { return id == 900 ? 40 : id == 45 ? 12 : 10; }
        long have(long id) { return (id == 900 ? 0 : 10) + (sent.containsKey(id) ? sent.get(id).size() : 0); }
        public EnvioEngine.Response send(EnvioEngine.Request q) throws IOException {
            EnvioEngine.Response r = new EnvioEngine.Response(); r.status = 200;
            if (now - start > limitMs) engine.requestStop();
            if (!q.url.startsWith("https://site.test")) { r.body = source(q.url, r); return r; }
            Map<String, Object> b;
            try { b = Json.obj(Json.parse(q.body)); } catch (Exception e) { throw new IOException(e); }
            String act = Json.str(b.get("action"));
            Long id = Json.whole(b.get("obraId"));
            if ("site_list".equals(act)) {
                List<Object> l = new ArrayList<>(); long p = Json.whole(b.get("page"));
                for (long i = (p - 1) * 30 + 1; i <= Math.min(60, p * 30); i++) l.add(Json.map("source_mediocre_id", i, "title", "Obra " + i, "kind", "Shoujo", "status", "Em andamento", "views", 100 - i, "chapter_count", have(i)));
                r.body = Json.stringify(Json.map("items", l, "total", 60, "pageSize", 30));
            } else if ("check".equals(act)) {
                List<Object> in = new ArrayList<>(), qd = new ArrayList<>(); Map<String, Object> latest = new LinkedHashMap<>();
                for (Object o : Json.arr(b.get("ids"))) { long i = Json.whole(o); if (i <= 60) { in.add(i); latest.put("" + i, have(i)); } else qd.add(i); }
                Map<String, Object> m = Json.map("imported", in, "queued", qd, "failed", new ArrayList<Object>());
                if (!oldSite) m.put("latest", latest);
                r.body = Json.stringify(m);
            } else if ("plan".equals(act)) {
                boolean left = have(900) < 40;
                List<Object> ids = new ArrayList<>(), items = new ArrayList<>();
                if (left) { ids.add(900L); items.add(Json.map("id", 900, "title", "Da fila", "status", "waiting", "priority", 0)); }
                r.body = Json.stringify(Json.map("queue", ids, "items", items, "sync", new ArrayList<Object>()));
            } else if ("work".equals(act)) {
                List<Object> pend = new ArrayList<>();
                for (long c = have(id) + 1; c <= caps(id); c++) pend.add(id * 1000 + c);
                r.body = Json.stringify(Json.map("slug", "o" + id, "created", false, "pendingCapIds", pend, "remaining", pend.size()));
            } else if ("chapters".equals(act) && clash && id == 900) {
                refused++; r.status = 400; r.body = "{\"error\":\"Envie primeiro os dados da obra.\"}";
            } else if ("chapters".equals(act)) {
                List<Object> ch = Json.arr(b.get("chapters"));
                if (!sent.containsKey(id)) { sent.put(id, new HashSet<Long>()); firstSent.put(id, now); }
                for (Object c : ch) sent.get(id).add(Json.whole(Json.obj(c).get("capId")));
                r.body = Json.stringify(Json.map("added", ch.size(), "skipped", 0));
            } else r.body = "{\"ok\":true}";
            return r;
        }
        String source(String u, EnvioEngine.Response r) {
            if (u.endsWith("/formatos")) return "[{\"formt_id\":3,\"formt_nome\":\"Shoujo\"}]";
            if (u.contains("/atualizadas-recentes?formato=3")) {
                pages++;
                if (listsDown) { r.status = 404; return "{\"message\":\"sem lista\"}"; }
                long off = u.contains("offset=") ? Long.parseLong(u.substring(u.indexOf("offset=") + 7)) : 0;
                List<Object> l = new ArrayList<>();
                for (long i = off + 1; i <= Math.min(60, off + 30); i++) l.add(Json.map("obr_id", i, "obr_nome", "Obra " + i, "formato", Json.map("formt_id", 3, "formt_nome", "Shoujo"),
                    "capitulos", new ArrayList<Object>(Arrays.asList((Object) Json.map("cap_id", i * 1000 + caps(i), "cap_num", caps(i))))));
                return Json.stringify(l);
            }
            if (u.matches(".*/obras/\\d+$")) {
                long id = Long.parseLong(u.substring(u.lastIndexOf('/') + 1)); opens++; openedIds.add(id);
                List<Object> caps = new ArrayList<>();
                for (long c = 1; c <= caps(id); c++) caps.add(Json.map("cap_id", id * 1000 + c, "cap_num", c));
                return Json.stringify(Json.map("obr_id", id, "obr_nome", "Obra " + id, "formato", Json.map("formt_id", 3, "formt_nome", "Shoujo"), "capitulos", caps));
            }
            if (u.matches(".*/capitulos/\\d+$")) {
                long c = Long.parseLong(u.substring(u.lastIndexOf('/') + 1));
                return Json.stringify(Json.map("cap_id", c, "cap_num", c % 1000, "cap_paginas", new ArrayList<Object>(Arrays.asList((Object) Json.map("src", "1.webp")))));
            }
            return "[]";
        }
        public void abort() { }
        public void emit(Map<String, Object> e) { String t = String.valueOf(e.get("type")); if (t.equals("log")) logs.add(String.valueOf(e.get("text"))); if (t.equals("review-done")) reviewEnd = now; }
        public void savePace(long a, long b, long c) { }
        public void saveSession(EnvioEngine.Session s) { }
        public void moved(String o) { }
        public void workDone(int i) { }
        public Map<String, Object> loadPull() { return pull; }
        public void savePull(Map<String, Object> p) { pull = p; }
        public Map<String, Object> loadReview() { return review; }
        public void saveReview(Map<String, Object> m) { review = m; }
        World run() {
            Map<String, Object> c = Json.map("site", "https://site.test", "token", "t", "session", Json.map("mode", "code", "code", "abc"));
            engine = new EnvioEngine(EnvioEngine.Config.from(c), this, this, this, new EnvioEngine.Clock() {
                public long now() { return now; } public void sleep(long ms) { now += Math.max(1, ms); } }, this);
            engine.runAuto(EnvioEngine.AutoOptions.from(Json.map("type", "auto", "review", true, "requests", false, "discover", false, "works", 5, "perWork", 10, "pull", new ArrayList<Object>(Arrays.asList((Object) "shoujo")))));
            engine.close();
            return this;
        }
    }

    public static void main(String[] a) {
        World w = new World().run();
        System.out.println("     pedidos: " + w.pages + " páginas, " + w.opens + " obras abertas; revisão em " + (w.reviewEnd - w.start) / 60000 + " min; fila começou em " + (w.firstSent.containsKey(900L) ? (w.firstSent.get(900L) - w.start) / 60000 : -1) + " min");
        check(w.sent.containsKey(45L) && w.sent.get(45L).size() == 2, "obra do site com 2 capítulos novos recebe os 2");
        check(w.sent.containsKey(900L) && w.sent.get(900L).size() == 40, "a fila termina: 40 capítulos");
        // Em dia: só a fatia da revisão profunda (1 de cada DEEP_SPREAD, todas do mesmo turno) é aberta capítulo por capítulo.
        java.util.Set<Long> deep = new java.util.HashSet<>();
        for (Long i : w.openedIds) if (i <= 60 && i != 45) deep.add(Math.floorMod(i, (long) EnvioEngine.DEEP_SPREAD));
        long deepOpened = w.openedIds.stream().filter(i -> i <= 60 && i != 45).distinct().count();
        check(deep.size() <= 1 && deepOpened <= (60 + EnvioEngine.DEEP_SPREAD - 1) / EnvioEngine.DEEP_SPREAD, "obras em dia só gastam pedido na fatia da revisão profunda (" + deepOpened + ")");
        check(w.reviewEnd > 0, "a revisão termina");
        World d = new World(); d.listsDown = true; d.limitMs = 8 * 3600_000L; d.run();
        System.out.println("     sem listas: " + d.opens + " obras abertas; revisão em " + (d.reviewEnd - d.start) / 60000 + " min; fila começou em " + (d.firstSent.containsKey(900L) ? (d.firstSent.get(900L) - d.start) / 60000 : -1) + " min");
        check(d.reviewEnd > 0 && d.sent.containsKey(45L), "lista fora do ar: confere obra por obra e acha a nova");
        check(d.firstSent.containsKey(900L) && d.firstSent.get(900L) < d.reviewEnd, "a fila não espera a revisão acabar");
        World o = new World(); o.oldSite = true; o.limitMs = 11 * 3600_000L; o.run();
        System.out.println("     site antigo: " + o.pages + " páginas, " + o.opens + " obras abertas; revisão em " + (o.reviewEnd - o.start) / 60000 + " min");
        check(o.reviewEnd > 0 && o.sent.containsKey(45L) && o.sent.get(45L).size() == 2 && o.opens < 15, "site sem o último capítulo: compara pelo total e não abre todas");
        World r2 = new World(); r2.oldSite = true; r2.review = Json.map("startedAt", now - 1000, "total", 60, "checked", 40, "left", new ArrayList<Object>(Arrays.asList((Object) Json.map("id", 45, "title", "Obra 45"), Json.map("id", 50, "title", "Obra 50"))));
        r2.run();
        check(r2.reviewEnd > 0 && r2.sent.containsKey(45L) && r2.sent.get(45L).size() == 2, "revisão guardada continua e termina");
        World c = new World(); c.clash = true; c.run();
        check(c.refused == 1 && c.logs.stream().anyMatch(l -> l.contains("já está no site com outro código")), "título de outra obra: avisa e não insiste (" + c.refused + ")");
        // Catálogo da busca: guarda, relê e tira a marca de quem saiu do site.
        try {
            File f = File.createTempFile("catalogo", ".json");
            Catalogo cat = new Catalogo(f);
            cat.addList(Arrays.asList(Json.map("obr_id", 7, "obr_nome", " Ação \"x\" ", "obr_imagem", "a.webp", "formato", Json.map("formt_nome", "Shoujo"), "capitulos", new ArrayList<Object>(Arrays.asList((Object) Json.map("cap_num", 12))))), 1);
            cat.setSite(Arrays.asList(Json.map("id", "u-7", "source_mediocre_id", 7, "title", "Ação", "chapter_count", 9, "published", true)), 2);
            String saved = new Catalogo(f).json();
            check(saved.equals("[[7,\"Ação \\\"x\\\"\",\"Shoujo\",12,\"a.webp\",\"u-7\",9,1]]"), "catálogo guarda e relê: " + saved);
            Catalogo again = new Catalogo(f);
            again.setSite(new ArrayList<Map<String, Object>>(), 3);
            check(again.json().contains("null,null,null") && again.size() == 1, "obra tirada do site perde a marca, continua na busca");
            f.delete();
        } catch (IOException e) { check(false, "catálogo: " + e); }
        if (fails > 0) for (String l : d.logs.subList(0, Math.min(25, d.logs.size()))) System.out.println("  · " + l);
        System.exit(fails == 0 ? 0 : 1);
    }
}
