package __PKG__;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Motor do BA Importa (Java comum: roda no serviço do Android e nos testes do PC).
 * Lê as obras da MediocreScan publicadas no Better Mangá (Supabase, só leitura, chave pública) e copia para o
 * Better Anime pelo mesmo endereço do app Estúdio (ações work e chapters). Nunca pede nada à MediocreScan.
 * A conta do que falta é por número de capítulo: o site devolve exatamente quais ainda não tem.
 */
public final class ImportaEngine {
    public static final String SITE = "https://betteranime.org";
    public static final String BM_REST = "https://olaqyjeicgopgolgidig.supabase.co/rest/v1";
    public static final String BM_KEY = "sb_publishable_SJco4f_-TAVlgsJkGNIhNQ_VI40Ubey";
    static final int PARALLEL = 3, PER_CALL = 5, CAP_PAGE = 250;
    /** Revisão profunda: em cada volta, esta quantidade de obras que parecem em dia é conferida capítulo por capítulo. */
    public static final int DEEP_PER_RUN = 40;

    /** Avisos para o serviço (notificação) e para a tela. */
    public interface Host {
        void changed(ImportaEngine e);
        void log(String line);
    }

    public static final class AuthError extends Exception { AuthError(String m) { super(m); } }
    public static final class Stopped extends Exception { Stopped() { super("parado"); } }

    private final String code, site, bmRest;
    private final Host host;
    private volatile boolean stop = false;

    // Estado (lido pela notificação e pela tela).
    public volatile String phase = "idle";        // idle | conferindo | copiando | pronto | erro | parado
    public volatile String status = "";
    public volatile String sub = "";
    public volatile String currentTitle = "", currentCover = "";
    public volatile long currentMid = 0;
    public final AtomicLong worksDone = new AtomicLong(), worksTotal = new AtomicLong();
    public final AtomicLong capsDone = new AtomicLong(), capsTotal = new AtomicLong(), capsFailed = new AtomicLong(), capsAdded = new AtomicLong();
    public volatile long curDone = 0, curTotal = 0, startedAt = 0;
    /** Onde a revisão profunda parou (posição na lista das obras em dia, por ID): o serviço guarda entre as voltas. */
    public volatile int deepCursor = 0;
    public volatile int deepChecked = 0, deepFixed = 0;
    /** Capítulos que cada obra tem no Better Anime depois da cópia (ID da MediocreScan → total). */
    public final Map<Long, Long> have = Collections.synchronizedMap(new LinkedHashMap<Long, Long>());
    public final Map<Long, String> errors = Collections.synchronizedMap(new LinkedHashMap<Long, String>());
    /** Capítulos que o Better Mangá tem sem nenhuma página (não há o que copiar): o serviço guarda entre as cópias. */
    public final Map<Long, Long> noPages = Collections.synchronizedMap(new LinkedHashMap<Long, Long>());

    public ImportaEngine(String code, String site, String bmRest, Host host) {
        this.code = code;
        this.site = site == null ? SITE : site;
        this.bmRest = bmRest == null ? BM_REST : bmRest;
        this.host = host;
    }

    public void requestStop() { stop = true; }
    public boolean stopping() { return stop; }

    private void check() throws Stopped { if (stop || Thread.currentThread().isInterrupted()) throw new Stopped(); }
    private void changed() { try { host.changed(this); } catch (RuntimeException ignored) { /* tela fechada */ } }
    private void log(String s) { try { host.log(s); } catch (RuntimeException ignored) { /* ok */ } }

    /* ---------- HTTP ---------- */

    static final class Resp { int status; String body; }

    private static Resp http(String method, String url, Map<String, String> headers, String body, int timeoutMs) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setRequestMethod(method);
            c.setConnectTimeout(20_000);
            c.setReadTimeout(timeoutMs);
            c.setInstanceFollowRedirects(true);
            c.setRequestProperty("User-Agent", "BA-Importa/1 (Android)");
            for (Map.Entry<String, String> h : headers.entrySet()) c.setRequestProperty(h.getKey(), h.getValue());
            if (body != null) {
                byte[] b = body.getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(b.length);
                try (OutputStream o = c.getOutputStream()) { o.write(b); }
            }
            Resp r = new Resp();
            r.status = c.getResponseCode();
            InputStream in = r.status >= 400 ? c.getErrorStream() : c.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (in != null) {
                try (InputStream i = in) {
                    byte[] buf = new byte[16384];
                    for (int n; (n = i.read(buf)) > 0;) {
                        out.write(buf, 0, n);
                        if (out.size() > 24 * 1024 * 1024) throw new IOException("resposta grande demais");
                    }
                }
            }
            r.body = new String(out.toByteArray(), StandardCharsets.UTF_8);
            return r;
        } finally {
            c.disconnect();
        }
    }

    private void pause(long ms) throws Stopped {
        long end = System.currentTimeMillis() + ms;
        while (System.currentTimeMillis() < end) {
            check();
            try { Thread.sleep(Math.min(500, Math.max(1, end - System.currentTimeMillis()))); }
            catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new Stopped(); }
        }
    }

    /** Pedido ao Better Anime, com novas tentativas para rede ruim, firewall e servidor ocupado. */
    Map<String, Object> ba(Map<String, Object> body) throws IOException, AuthError, Stopped {
        long wait = 3000;
        for (int attempt = 0; ; attempt++) {
            check();
            Resp r;
            try {
                Map<String, String> h = new HashMap<>();
                h.put("content-type", "application/json");
                h.put("x-ingest-token", code);
                r = http("POST", site + "/api/public/mediocre-ingest", h, Json.stringify(body), 120_000);
            } catch (IOException e) {
                if (attempt >= 8) throw new IOException("Sem conexão com o Better Anime.");
                sub = "Sem conexão com o Better Anime. Tentando de novo em " + (wait / 1000) + " s…";
                changed();
                pause(wait); wait = Math.min(wait * 2, 60_000);
                continue;
            }
            Map<String, Object> j = null;
            try { j = Json.obj(Json.parse(r.body)); } catch (Json.ParseError ignored) { /* página em vez de dados */ }
            if (r.status == 401 || r.status == 403) throw new AuthError(j != null && Json.str(j.get("error")) != null ? Json.str(j.get("error")) : "Código de envio recusado.");
            if (r.status >= 200 && r.status < 300 && j != null) return j;
            boolean temp = j == null || r.status == 429 || r.status >= 500;
            if (temp && attempt < 8) {
                sub = (j == null ? "O site respondeu uma página em vez dos dados" : "Site ocupado (erro " + r.status + ")") + ". Tentando de novo em " + (wait / 1000) + " s…";
                changed();
                pause(wait); wait = Math.min(wait * 2, 60_000);
                continue;
            }
            String msg = j != null ? Json.str(j.get("error")) : null;
            throw new IOException(msg != null ? msg : j == null ? "O site respondeu uma página em vez dos dados (pode ser o firewall da hospedagem)." : "Erro " + r.status + " no Better Anime.");
        }
    }

    /** Leitura pública do Better Mangá (só GET). */
    List<Object> bm(String path) throws IOException, Stopped {
        long wait = 2000;
        for (int attempt = 0; ; attempt++) {
            check();
            try {
                Map<String, String> h = new HashMap<>();
                h.put("apikey", BM_KEY);
                h.put("Accept", "application/json");
                Resp r = http("GET", bmRest + "/" + path + "&apikey=" + BM_KEY, h, null, 90_000);
                if (r.status >= 200 && r.status < 300) {
                    List<Object> list = Json.arr(Json.parse(r.body));
                    if (list != null) return list;
                } else if (r.status < 500 && r.status != 429) {
                    throw new IOException("Better Mangá respondeu erro " + r.status + ".");
                }
            } catch (Json.ParseError e) {
                // resposta cortada: tenta de novo
            } catch (IOException e) {
                if (attempt >= 6 || String.valueOf(e.getMessage()).startsWith("Better Mangá respondeu")) throw new IOException("Não deu para ler o Better Mangá: " + e.getMessage());
            }
            if (attempt >= 6) throw new IOException("Não deu para ler o Better Mangá.");
            pause(wait); wait = Math.min(wait * 2, 30_000);
        }
    }

    /* ---------- dados ---------- */

    public static final class Work {
        public String id, title, synopsis, cover, banner, kind, status, age, alt;
        public List<String> genres = new ArrayList<>();
        public long mid, bmCount;
    }

    List<Work> bmWorks() throws IOException, Stopped {
        List<Work> out = new ArrayList<>();
        for (int off = 0; off < 20000; off += 1000) {
            List<Object> page = bm("series?select=id,source_mediocre_id,title,alt_titles,synopsis,cover_url,banner_url,kind,status,genres,age_rating,chapter_count"
                + "&source_mediocre_id=not.is.null&published=eq.true&order=id.asc&limit=1000&offset=" + off);
            for (Object o : page) {
                Map<String, Object> s = Json.obj(o);
                Long mid = s == null ? null : Json.whole(s.get("source_mediocre_id"));
                if (mid == null || mid <= 0) continue;
                Work w = new Work();
                w.id = Json.str(s.get("id"));
                w.mid = mid;
                w.title = Json.str(s.get("title")) != null ? Json.str(s.get("title")) : "Obra " + mid;
                w.synopsis = Json.str(s.get("synopsis"));
                w.cover = Json.str(s.get("cover_url"));
                w.banner = Json.str(s.get("banner_url"));
                w.kind = Json.str(s.get("kind"));
                w.status = Json.str(s.get("status"));
                w.age = Json.str(s.get("age_rating"));
                w.alt = Json.str(s.get("alt_titles"));
                Long n = Json.whole(s.get("chapter_count"));
                w.bmCount = n == null ? 0 : n;
                List<Object> g = Json.arr(s.get("genres"));
                if (g != null) for (Object x : g) if (x instanceof String && !((String) x).trim().isEmpty()) w.genres.add((String) x);
                out.add(w);
            }
            if (page.size() < 1000) break;
        }
        return out;
    }

    /** Capítulos que o Better Anime já tem por obra (ID da MediocreScan → quantidade). */
    Map<Long, Long> baCounts() throws IOException, AuthError, Stopped {
        Map<Long, Long> map = new HashMap<>();
        for (long page = 1; page <= 1000; page++) {
            Map<String, Object> r = ba(Json.map("action", "site_list", "filter", "mediocre", "page", page));
            List<Object> items = Json.arr(r.get("items"));
            if (items == null) break;
            for (Object o : items) {
                Map<String, Object> m = Json.obj(o);
                Long mid = m == null ? null : Json.whole(m.get("source_mediocre_id"));
                Long n = m == null ? null : Json.whole(m.get("chapter_count"));
                if (mid != null) map.put(mid, n == null ? 0 : n);
            }
            sub = "Conferindo o Better Anime: " + map.size() + " obras";
            changed();
            Long size = Json.whole(r.get("pageSize"));
            if (items.size() < (size == null ? 30 : size)) break;
        }
        return map;
    }

    static final class Cap { double num; String title, text; List<Object> pages; }

    List<Cap> bmChapters(String seriesId) throws IOException, Stopped {
        List<Cap> out = new ArrayList<>();
        String sid;
        try { sid = URLEncoder.encode(seriesId, "UTF-8"); } catch (java.io.UnsupportedEncodingException e) { sid = seriesId; }
        for (int off = 0; off < 100000; off += CAP_PAGE) {
            List<Object> page = bm("chapters?select=number,title,pages,content&series_id=eq." + sid + "&published=eq.true&order=number.asc&limit=" + CAP_PAGE + "&offset=" + off);
            for (Object o : page) {
                Map<String, Object> m = Json.obj(o);
                Double n = m == null ? null : Json.num(m.get("number"));
                if (n == null || n < 0) continue;
                Cap c = new Cap();
                c.num = n;
                c.title = Json.str(m.get("title"));
                c.text = Json.str(m.get("content"));
                c.pages = Json.arr(m.get("pages"));
                out.add(c);
            }
            sub = "Lendo capítulos no Better Mangá: " + out.size();
            changed();
            if (page.size() < CAP_PAGE) break;
        }
        return out;
    }

    private static Object numOut(double n) {
        return n == Math.rint(n) ? (Object) Long.valueOf((long) n) : (Object) Double.valueOf(n);
    }

    static Map<String, Object> workPayload(Work w, List<Cap> caps) {
        List<Object> tags = new ArrayList<>();
        for (String g : w.genres) tags.add(Json.map("tag_nome", g));
        if ("18".equals(w.age)) tags.add(Json.map("tag_nome", "+18"));
        List<Object> alts = new ArrayList<>();
        if (w.alt != null) for (String a : w.alt.split("\\s*[,;|\\n]\\s*")) if (!a.isEmpty() && alts.size() < 20) alts.add(a);
        List<Object> list = new ArrayList<>();
        for (int i = 0; i < caps.size(); i++) list.add(Json.map("cap_id", (long) (i + 1), "cap_num", numOut(caps.get(i).num)));
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("obr_id", w.mid);
        m.put("obr_nome", w.title);
        m.put("obr_descricao", w.synopsis == null ? "" : w.synopsis);
        m.put("obr_imagem", w.cover == null ? "" : w.cover);
        m.put("obr_banner", w.banner != null ? w.banner : w.cover == null ? "" : w.cover);
        m.put("obr_status", w.status == null ? "" : w.status);
        m.put("formato", Json.map("formt_nome", w.kind == null ? "Comic" : w.kind));
        m.put("tags", tags);
        m.put("obr_titulos_alternativos", alts);
        m.put("capitulos", list);
        return m;
    }

    /* ---------- cópia ---------- */

    /** Copia uma obra até o último capítulo. Devolve quantos capítulos entraram no Better Anime. */
    long copyWork(final Work w) throws IOException, AuthError, Stopped { return copyWork(w, false); }

    long copyWork(final Work w, boolean deep) throws IOException, AuthError, Stopped {
        currentMid = w.mid; currentTitle = w.title; currentCover = w.cover == null ? "" : w.cover;
        curDone = 0; curTotal = 0;
        status = (deep ? "Conferindo capítulo por capítulo \"" : "Copiando \"") + w.title + "\"";
        changed();
        final List<Cap> caps = bmChapters(w.id);
        if (caps.isEmpty()) { log("\"" + w.title + "\": sem capítulos publicados no Better Mangá."); return 0; }
        final AtomicLong added = new AtomicLong(), skipped = new AtomicLong();
        for (int round = 0; round < 60; round++) {
            check();
            Map<String, Object> r = ba(Json.map("action", "work", "obraId", w.mid, "work", workPayload(w, caps), "publish", true));
            List<Long> pend = new ArrayList<>();
            List<Object> p = Json.arr(r.get("pendingCapIds"));
            if (p != null) for (Object o : p) { Long id = Json.whole(o); if (id != null && id >= 1 && id <= caps.size()) pend.add(id); }
            Long rem = Json.whole(r.get("remaining"));
            if (round == 0) {
                curTotal = rem == null ? pend.size() : rem;
                capsTotal.addAndGet(Math.max(0, curTotal));
                changed();
            }
            if (pend.isEmpty()) break;
            final List<List<Long>> batches = new ArrayList<>();
            for (int i = 0; i < pend.size(); i += PER_CALL) batches.add(pend.subList(i, Math.min(pend.size(), i + PER_CALL)));
            final AtomicInteger next = new AtomicInteger();
            ExecutorService pool = Executors.newFixedThreadPool(Math.min(PARALLEL, batches.size()));
            List<Future<Void>> futures = new ArrayList<>();
            try {
                for (int t = 0; t < Math.min(PARALLEL, batches.size()); t++) {
                    futures.add(pool.submit(() -> {
                        for (int k; (k = next.getAndIncrement()) < batches.size();) {
                            List<Object> list = new ArrayList<>();
                            for (Long id : batches.get(k)) {
                                Cap c = caps.get((int) (id - 1));
                                Map<String, Object> meta = Json.map("cap_num", numOut(c.num), "cap_nome", c.title != null ? c.title : String.valueOf(numOut(c.num)),
                                    "cap_conteudo_texto", c.text != null && !c.text.trim().isEmpty() ? c.text : null);
                                list.add(Json.map("capId", id, "meta", meta, "content", c.pages != null ? c.pages : new ArrayList<Object>()));
                            }
                            Map<String, Object> res = ba(Json.map("action", "chapters", "obraId", w.mid, "chapters", list));
                            Long a = Json.whole(res.get("added")), s = Json.whole(res.get("skipped"));
                            long av = a == null ? 0 : a, sv = s == null ? 0 : s;
                            added.addAndGet(av); skipped.addAndGet(sv);
                            capsDone.addAndGet(av + sv); capsFailed.addAndGet(sv); capsAdded.addAndGet(av);
                            curDone = added.get() + skipped.get();
                            sub = "\"" + w.title + "\": " + curDone + " de " + curTotal + " capítulos";
                            changed();
                        }
                        return null;
                    }));
                }
                for (Future<Void> f : futures) {
                    try { f.get(); }
                    catch (java.util.concurrent.ExecutionException e) {
                        requestStopPool(futures);
                        Throwable c = e.getCause();
                        if (c instanceof AuthError) throw (AuthError) c;
                        if (c instanceof Stopped) throw (Stopped) c;
                        if (c instanceof IOException) throw (IOException) c;
                        throw new IOException(String.valueOf(c));
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new Stopped();
                    }
                }
            } finally {
                pool.shutdownNow();
            }
            if (rem == null || rem <= pend.size()) break; // mais de 2000 faltando: pede a próxima leva
        }
        if (added.get() > 0 || !deep) {
            try { ba(Json.map("action", "finish", "obraId", w.mid, "added", Math.min(100000, added.get()), "remaining", 0L, "defer", false)); }
            catch (IOException ignored) { /* a obra não estava na fila do site */ }
        }
        if (skipped.get() > 0) { errors.put(w.mid, skipped.get() + " capítulo(s) sem páginas no Better Mangá"); noPages.put(w.mid, skipped.get()); }
        else { errors.remove(w.mid); noPages.remove(w.mid); }
        if (!deep || added.get() > 0) log("\"" + w.title + "\": " + added.get() + " capítulo(s) copiado(s)" + (skipped.get() > 0 ? ", " + skipped.get() + " sem páginas" : "") + ".");
        return added.get();
    }

    private static void requestStopPool(List<Future<Void>> fs) { for (Future<Void> f : fs) f.cancel(true); }

    /**
     * Copia as obras pedidas (IDs da MediocreScan) ou, com lista vazia, todas as do Better Mangá que faltam ou têm
     * capítulo a menos no Better Anime. Cada obra vai até o último capítulo.
     */
    public void run(List<Long> only) { run(only, 0); }

    /** Igual a run(only), e ainda confere capítulo por capítulo até "deep" obras que já parecem em dia (em rodízio). */
    public void run(List<Long> only, int deep) {
        startedAt = System.currentTimeMillis();
        stop = false;
        try {
            phase = "conferindo";
            status = "Lendo as obras do Better Mangá…";
            changed();
            List<Work> all = bmWorks();
            status = "Conferindo o que já está no Better Anime…";
            changed();
            Map<Long, Long> counts = baCounts();
            List<Work> todo = new ArrayList<>();
            for (Work w : all) {
                Long c = counts.get(w.mid);
                if (c != null) have.put(w.mid, c);
                boolean wanted = only != null && !only.isEmpty() ? only.contains(w.mid) : c == null || c < w.bmCount - val(noPages.get(w.mid));
                if (wanted) todo.add(w);
            }
            // Primeiro as que têm menos capítulos faltando: mais obras ficam completas cedo.
            Collections.sort(todo, (a, b) -> Long.compare(a.bmCount - val(counts.get(a.mid)), b.bmCount - val(counts.get(b.mid))));
            // Revisão profunda (pedido do dono 01/01): mesmo com tudo publicado, confere o número de cada capítulo de
            // algumas obras por volta, em rodízio, e copia os que faltarem no meio. A conta por quantidade não vê isso.
            List<Work> deepList = new ArrayList<>();
            if (deep > 0 && (only == null || only.isEmpty())) {
                List<Work> fine = new ArrayList<>();
                for (Work w : all) if (!todo.contains(w) && counts.containsKey(w.mid)) fine.add(w);
                Collections.sort(fine, (a, b) -> Long.compare(a.mid, b.mid));
                if (!fine.isEmpty()) {
                    int start = Math.floorMod(deepCursor, fine.size());
                    for (int i = 0; i < Math.min(deep, fine.size()); i++) deepList.add(fine.get((start + i) % fine.size()));
                    deepCursor = (start + deepList.size()) % fine.size();
                }
            }
            final java.util.Set<Long> deepIds = new java.util.HashSet<>();
            for (Work w : deepList) deepIds.add(w.mid);
            todo.addAll(deepList);
            worksTotal.set(todo.size());
            phase = "copiando";
            if (todo.isEmpty()) { phase = "pronto"; status = "Tudo em dia: nada para copiar."; sub = ""; changed(); return; }
            log("Começou: " + (todo.size() - deepList.size()) + " obra(s) para copiar" + (deepList.isEmpty() ? "" : " e " + deepList.size() + " para conferir capítulo por capítulo") + ".");
            for (Work w : todo) {
                check();
                try {
                    long got = copyWork(w, deepIds.contains(w.mid));
                    if (deepIds.contains(w.mid)) { deepChecked++; if (got > 0) { deepFixed++; log("Revisão: \"" + w.title + "\" tinha " + got + " capítulo(s) faltando no meio."); } }
                    Map<String, Object> r = ba(Json.map("action", "site_list", "filter", "mediocre", "obraId", w.mid));
                    List<Object> items = Json.arr(r.get("items"));
                    if (items != null && !items.isEmpty()) { Long n = Json.whole(Json.obj(items.get(0)).get("chapter_count")); if (n != null) have.put(w.mid, n); }
                } catch (IOException e) {
                    errors.put(w.mid, e.getMessage());
                    log("\"" + w.title + "\": " + e.getMessage());
                }
                worksDone.incrementAndGet();
                changed();
            }
            phase = "pronto";
            status = capsAdded.get() > 0 ? "Pronto: " + capsAdded.get() + " capítulo(s) copiado(s) em " + worksDone.get() + " obra(s)."
                : "Tudo em dia" + (deepChecked > 0 ? " (" + deepChecked + " obras conferidas capítulo por capítulo)" : "") + ".";
            sub = capsFailed.get() > 0 ? capsFailed.get() + " capítulo(s) sem páginas no Better Mangá ficaram de fora." : "";
            currentTitle = ""; currentMid = 0;
            log(status);
        } catch (Stopped e) {
            phase = "parado";
            status = "Parado. Toque em Copiar tudo que falta para continuar de onde parou.";
            sub = "";
            log("Parado.");
        } catch (AuthError e) {
            phase = "erro";
            status = e.getMessage() + " Gere um código novo no painel.";
            log(e.getMessage());
        } catch (IOException | RuntimeException e) {
            phase = "erro";
            status = e.getMessage() != null ? e.getMessage() : "Algo deu errado.";
            log(status);
        }
        changed();
    }

    private static long val(Long v) { return v == null ? 0 : v; }

    /** Estado para a tela (JSON). */
    public Map<String, Object> snapshot() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("phase", phase);
        m.put("status", status);
        m.put("sub", sub);
        m.put("currentTitle", currentTitle);
        m.put("currentCover", currentCover);
        m.put("currentMid", currentMid);
        m.put("curDone", curDone);
        m.put("curTotal", curTotal);
        m.put("worksDone", worksDone.get());
        m.put("worksTotal", worksTotal.get());
        m.put("capsDone", capsDone.get());
        m.put("capsTotal", capsTotal.get());
        m.put("capsFailed", capsFailed.get());
        m.put("capsAdded", capsAdded.get());
        m.put("deepChecked", (long) deepChecked);
        m.put("deepFixed", (long) deepFixed);
        m.put("startedAt", startedAt);
        Map<String, Object> h = new LinkedHashMap<>();
        synchronized (have) { for (Map.Entry<Long, Long> e : have.entrySet()) h.put(String.valueOf(e.getKey()), e.getValue()); }
        m.put("have", h);
        Map<String, Object> er = new LinkedHashMap<>();
        synchronized (errors) { for (Map.Entry<Long, String> e : errors.entrySet()) er.put(String.valueOf(e.getKey()), e.getValue()); }
        m.put("errors", er);
        Map<String, Object> np = new LinkedHashMap<>();
        synchronized (noPages) { for (Map.Entry<Long, Long> e : noPages.entrySet()) np.put(String.valueOf(e.getKey()), e.getValue()); }
        m.put("noPages", np);
        return m;
    }
}
