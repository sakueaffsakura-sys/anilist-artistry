package __PKG__;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * Catálogo guardado no celular: cada obra que o automático vê nas listas da MediocreScan e as do site. A tela busca
 * nele na hora, sem pedido nenhum. Um arquivo só (JSON), gravado no máximo a cada minuto.
 * Cada obra é uma lista: [id, título, formato, último capítulo, capa, código no site, capítulos no site, publicada].
 */
final class Catalogo {
    static final int MAX = 40_000;
    private static final long SAVE_EVERY_MS = 60_000L;
    private static final int ID = 0, TITLE = 1, FORMAT = 2, LAST = 3, COVER = 4, SITE = 5, COUNT = 6, PUBLISHED = 7, SIZE = 8;

    private static Catalogo one;
    static synchronized Catalogo get(File dir) {
        if (one == null) one = new Catalogo(new File(dir, "catalogo.json"));
        return one;
    }

    private final File file;
    private final Map<Long, Object[]> works = new LinkedHashMap<>();
    private boolean dirty;
    private long savedAt;

    Catalogo(File file) {
        this.file = file;
        try {
            List<Object> all = Json.arr(Json.parse(read(file)));
            if (all != null) for (Object o : all) {
                List<Object> l = Json.arr(o);
                Long id = l == null || l.isEmpty() ? null : Json.whole(l.get(0));
                if (id != null) works.put(id, Arrays.copyOf(l.toArray(), SIZE));
            }
        } catch (IOException | Json.ParseError | RuntimeException e) { works.clear(); /* sem arquivo ou estragado: começa outro */ }
    }

    private static String read(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[32768];
            for (int n; (n = in.read(buf)) > 0;) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static String cut(String v, int max) { return v == null ? null : v.length() > max ? v.substring(0, max) : v; }

    private Object[] row(long id) {
        Object[] r = works.get(id);
        if (r == null) {
            if (works.size() >= MAX) return null;
            r = new Object[SIZE];
            r[ID] = id;
            works.put(id, r);
            dirty = true;
        }
        return r;
    }

    private void set(Object[] r, int k, Object v) {
        if (v == null || Objects.equals(String.valueOf(r[k]), String.valueOf(v))) return;
        r[k] = v;
        dirty = true;
    }

    /** Obras de uma lista da MediocreScan. */
    synchronized void addList(List<Map<String, Object>> list, long now) {
        for (Map<String, Object> o : list) {
            Long id = EnvioEngine.workIdOf(o);
            String title = EnvioEngine.workNameOf(o);
            if (id == null || title == null || title.trim().isEmpty()) continue;
            Object[] r = row(id);
            if (r == null) return;
            set(r, TITLE, cut(title.trim(), 200));
            set(r, FORMAT, cut(EnvioEngine.formatNameOf(o), 30));
            double last = EnvioEngine.listLatest(o);
            if (last >= 0) set(r, LAST, last == Math.rint(last) ? (Object) (long) last : (Object) last);
            String cover = Json.str(o.get("obr_imagem"));
            set(r, COVER, cut(cover != null ? cover : Json.str(o.get("imagem")), 300));
        }
        save(now, false);
    }

    /** Lista completa das obras do site ligadas à MediocreScan: as que saíram do site perdem a marca. */
    synchronized void setSite(List<Map<String, Object>> list, long now) {
        Set<Long> here = new HashSet<>();
        for (Map<String, Object> o : list) {
            Long id = Json.whole(o.get("source_mediocre_id"));
            String uuid = Json.str(o.get("id")), title = Json.str(o.get("title"));
            if (id == null || uuid == null || title == null) continue;
            Object[] r = row(id);
            if (r == null) break;
            here.add(id);
            if (r[TITLE] == null) set(r, TITLE, cut(title.trim(), 200));
            if (r[FORMAT] == null) set(r, FORMAT, Json.str(o.get("kind")));
            if (r[COVER] == null) set(r, COVER, cut(Json.str(o.get("cover_url")), 300));
            set(r, SITE, uuid);
            Long n = Json.whole(o.get("chapter_count"));
            set(r, COUNT, n == null ? 0L : n);
            set(r, PUBLISHED, Json.truthy(o.get("published")) ? 1L : 0L);
        }
        for (Map.Entry<Long, Object[]> e : works.entrySet()) if (e.getValue()[SITE] != null && !here.contains(e.getKey())) {
            e.getValue()[SITE] = e.getValue()[COUNT] = e.getValue()[PUBLISHED] = null;
            dirty = true;
        }
        save(now, true);
    }

    synchronized int size() { return works.size(); }

    synchronized String json() {
        List<Object> all = new ArrayList<>(works.size());
        for (Object[] r : works.values()) if (r[TITLE] != null) all.add(Arrays.asList(r));
        return Json.stringify(all);
    }

    /** Grava num arquivo ao lado e troca: desligar o celular no meio não estraga o catálogo. */
    synchronized void save(long now, boolean force) {
        if (!dirty || (!force && now - savedAt < SAVE_EVERY_MS)) return;
        savedAt = now;
        File tmp = new File(file.getPath() + ".tmp");
        try (OutputStream out = new FileOutputStream(tmp)) {
            out.write(json().getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) { return; }
        if (tmp.renameTo(file)) dirty = false;
    }
}
