/*
 * Estúdio Better Anime — lógica de envio (sem tela).
 * O celular busca na MediocreScan (pelo IP dele, que não está bloqueado) e envia ao site.
 * Ritmo: uma obra por vez até o fim, 5 capítulos por envio, 1 min 12 s entre envios,
 * pausa de 1 minuto quando a API trava. Roda no app e nos testes (Node).
 */
(function (root) {
  "use strict";

  // Rotas da API no backend do site (dez/2026: api.laranjatoons.com); o caminho continua o mesmo.
  // deps.apiBase() troca o endereço (configurável na tela) se o site mudar de novo.
  const API_HOSTS = ["https://api.laranjatoons.com"];
  const CDN = "https://cdn.laranjatoons.com";
  // 5 capítulos por envio e 1 min 12 s de espera antes dos próximos 5.
  // apiGapMs: durante o envio, 1 pedido à API da MediocreScan por minuto (as páginas no CDN não contam).
  // Recusa seguida: 1, 2, 5, 10 e depois 15 min (até 12 vezes). Queda de conexão: esperas crescentes (~22 min).
  // Mesmas regras do motor nativo (android-src/EnvioEngine.java).
  const PACE = {
    perSend: 5, waitMs: 72000, lockMs: 60000, lockSteps: [120000, 300000, 600000, 900000, 1800000], maxLocksInRow: 12,
    gapMs: 1500, apiGapMs: 60000, netWaits: [20000, 30000, 60000, 120000, 180000, 300000, 300000, 300000], cdnRefusalsForBlock: 5,
  };
  const LIST_PAGE = { "/obras/adicionados-recentes": 20, "/obras/atualizadas-recentes": 30 };
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  class Stopped extends Error { constructor() { super("Envio parado."); } }
  class Fatal extends Error {}

  const unwrap = (d) => (d && typeof d === "object" && !Array.isArray(d) && d.data && typeof d.data === "object" && !Array.isArray(d.data) ? d.data : d);
  /** O site guarda o formato pelo nome (Shoujo2, Comic2): "Shoujo 2" com espaço viraria Comic. Igual ao EnvioEngine.fixFormatName. */
  function fixFormatName(work) {
    const w = unwrap(work);
    if (!w || typeof w !== "object") return work;
    const f = w.formato && typeof w.formato === "object" ? w.formato : null;
    const name = f ? f.formt_nome : w.formt_nome;
    if (typeof name !== "string") return work;
    const k = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    // O site só tem Shoujo2 e Comic2 como "2"; Yaoi 2 e Hentai 2 entram como Yaoi e Hentai.
    // Mangá (com ou sem acento, ou "Mangá 2") vai como "Manga", o nome do formato no site.
    const fixed = k === "shoujo2" ? "Shoujo2" : k === "comic2" ? "Comic2" : k === "yaoi2" ? "Yaoi" : k === "hentai2" ? "Hentai" : k === "manga" || k === "manga2" ? "Manga" : k === "yuri2" ? "Yuri" : null;
    if (fixed) { if (f) f.formt_nome = fixed; else w.formt_nome = fixed; }
    return work;
  }
  function listOf(data) {
    const d = unwrap(data);
    if (Array.isArray(d)) return d;
    if (d && typeof d === "object") for (const k of ["obras", "data", "items", "results", "lista"]) if (Array.isArray(d[k])) return d[k];
    return [];
  }
  function contentPath(m) {
    const obra = Number(m && m.obr_id), num = m && m.cap_num !== "" && m.cap_num !== null ? Number(m.cap_num) : NaN, uuid = m && m.cap_uuid;
    return Number.isSafeInteger(obra) && obra > 0 && Number.isFinite(num) && num >= 0 && typeof uuid === "string" && UUID.test(uuid)
      ? `/obras/${obra}/capitulos/${num}/${uuid}.json` : null;
  }
  function coverOf(o, id) {
    const v = o.obr_imagem || o.imagem;
    if (typeof v !== "string" || !v) return null;
    if (/^https:\/\//.test(v)) return v;
    return /^[\w.-]+$/.test(v) ? `${CDN}/obras/${id}/${encodeURIComponent(v)}` : null;
  }
  /** Normaliza um item de lista/busca da API para {id, name, cover}. */
  function toWork(o) {
    const id = Number(o && (o.obr_id ?? o.id));
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    return { id, name: String(o.obr_nome ?? o.nome ?? `Obra ${id}`), cover: coverOf(o, id) };
  }

  /**
   * deps: fetch, sleep(ms), now(), mediocreToken(), site: { url(), headers(), refresh() },
   * onEvent({type, ...}) para a tela acompanhar.
   */
  function createEngine(deps) {
    const emit = (e) => { try { deps.onEvent && deps.onEvent(e); } catch (_) { /* tela não deve parar o envio */ } };
    // lastPairAt vale para o app inteiro: entre lotes, entre obras e entre envios seguidos.
    let apiIdx = 0, lastApiCall = null, lastCdnCall = null, locksInRow = 0, stopFlag = false, running = false, lastLockEnd = null, lastPairAt = null, cdnRefusals = 0;
    // Horários guardados no celular: se o app reiniciar, a espera entre lotes continua valendo.
    try {
      const saved = deps.pace && deps.pace.load ? deps.pace.load() : null;
      const fresh = (v) => (Number.isFinite(v) && v <= deps.now() && deps.now() - v < 10 * 60_000 ? v : null);
      if (saved) { lastApiCall = fresh(saved.api); lastPairAt = fresh(saved.pair); lastLockEnd = fresh(saved.lock); }
    } catch (_) { /* sem horários guardados */ }
    const savePace = () => { try { if (deps.pace && deps.pace.save) deps.pace.save({ api: lastApiCall, pair: lastPairAt, lock: lastLockEnd }); } catch (_) { /* ok */ } };

    function checkStop() { if (stopFlag) throw new Stopped(); }
    /** Espera em pedaços curtos para o botão "Parar" responder rápido. */
    async function wait(ms) {
      const end = deps.now() + ms;
      while (deps.now() < end) { checkStop(); await deps.sleep(Math.min(500, end - deps.now())); }
      checkStop();
    }
    /** Falha de conexão no meio do envio: espera e tenta de novo, em vez de pular o capítulo. */
    async function netRetry(where, attempt, detail) {
      const max = PACE.netWaits.length;
      if (attempt >= max) throw new Fatal(`Sem resposta ${where} depois de ${max} tentativas (${detail}). O envio parou aqui e continua deste ponto quando você tocar em Continuar.`);
      const ms = PACE.netWaits[attempt];
      emit({ type: "net-retry", where, detail, attempt: attempt + 1, max, ms });
      await wait(ms);
    }

    /**
     * 1 min 12 s a cada 5 capítulos, sempre: conta do fim do último lote enviado, mesmo que tenha sido
     * de outra obra ou de outro envio. Depois de uma pausa por travamento, conta do fim da pausa.
     */
    async function pairWait() {
      const marks = [lastPairAt, lastLockEnd].filter((v) => v !== null);
      if (!marks.length) return;
      const ms = Math.max(0, PACE.waitMs - (deps.now() - Math.max(...marks)));
      if (ms > 0) { emit({ type: "waiting", ms }); await wait(ms); }
    }

    async function lockPause(reason) {
      locksInRow++;
      if (locksInRow > PACE.maxLocksInRow) throw new Fatal(`A MediocreScan continua recusando os pedidos (${reason}) depois de ${PACE.maxLocksInRow} esperas. Tente mais tarde${reason === "IP bloqueado" ? " ou troque de rede (Wi-Fi ↔ dados móveis)" : ""}; o envio continua de onde parou.`);
      // Travou de novo logo depois: espera mais a cada vez (1, 2, 5, 10, 15 min) para não prolongar o bloqueio.
      const ms = PACE.lockSteps[Math.min(locksInRow - 1, PACE.lockSteps.length - 1)] || PACE.lockMs;
      emit({ type: "pause", ms, reason, count: locksInRow, max: PACE.maxLocksInRow });
      await wait(ms);
      lastLockEnd = deps.now(); savePace();
      emit({ type: "resume" });
    }

    /** patient=true (envio): espera 1 min quando a API trava. false (navegação): avisa e não trava a tela. */
    let tokenIdx = 0;
    const apiBase = () => (deps.apiBase ? deps.apiBase() : "") || API_HOSTS[apiIdx];
    // Lê o campo "exp" (segundos) de dentro do token JWT e devolve em ms; 0 se não der para ler.
    function jwtExpMs(jwt) {
      try {
        const p = String(jwt || "").split(".");
        if (p.length < 2) return 0;
        let b = p[1].replace(/-/g, "+").replace(/_/g, "/");
        while (b.length % 4) b += "=";
        const o = JSON.parse(decodeURIComponent(escape(atob(b))));
        return o && Number(o.exp) > 0 ? Number(o.exp) * 1000 : 0;
      } catch (_) { return 0; }
    }
    /**
     * Renova o token de acesso em <api>/auth/refresh trocando a chave de renovação por um token novo, igual ao
     * site. `force` renova mesmo com o token atual ainda válido (usado no 401). Devolve o token (JWT) ou "".
     */
    async function firebaseBearer(fb, force) {
      if (!fb || !fb.refreshToken) return "";
      // Com o serviço enviando, só ele renova: dois renovando ao mesmo tempo derrubam um ao outro.
      if (deps.nativeBusy && deps.nativeBusy()) return fb.idToken || "servico";
      if (!force && fb.idToken && Number(fb.idExp) - deps.now() > 120000) return fb.idToken;
      let r;
      try {
        r = await deps.fetch(apiBase() + "/auth/refresh", {
          method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ refresh_token: fb.refreshToken }),
        });
      } catch (_) { return fb.idToken || ""; }
      if (r.status === 400 || r.status === 401 || r.status === 403) throw new Fatal("A MediocreScan pediu login de novo. Entre de novo em Configurações.");
      const j = await r.json().catch(() => ({}));
      const d = (j && j.data) || j || {};
      const id = j.token || j.access_token || d.token || d.access_token;
      if (!id) return fb.idToken || "";
      const exp = jwtExpMs(id);
      const next = { refreshToken: j.refresh_token || d.refresh_token || fb.refreshToken, idToken: id,
        idExp: exp > 0 ? exp : deps.now() + 50 * 60000, email: fb.email || "" };
      try { if (deps.saveMediocreAuth) deps.saveMediocreAuth(next); } catch (_) { /* ok */ }
      return id;
    }

    async function mediocre(kind, path, patient) {
      if (patient === undefined) patient = true;
      const clean = (t) => String(t || "").trim().replace(/^Bearer\s+/i, "");
      const fb = deps.mediocreAuth ? deps.mediocreAuth() : null;
      const fbOn = Boolean(fb && fb.refreshToken);
      // Duas chaves (05/12): quando a em uso é recusada (401), passa para a outra (só sem login do site).
      const keys = fbOn ? [] : [clean(deps.mediocreToken()), clean(deps.mediocreToken2 ? deps.mediocreToken2() : "")].filter((t, i, a) => t && a.indexOf(t) === i);
      if (tokenIdx >= keys.length) tokenIdx = 0;
      let token = fbOn ? (kind === "api" ? await firebaseBearer(fb) : "") : keys[tokenIdx] || "", switched = 0, fbRetried = false;
      if (!token && kind === "api") throw new Fatal(fbOn ? "Entre na MediocreScan: Configurações → Entrar na MediocreScan." : "Cole sua chave da MediocreScan nas configurações.");
      let netFails = 0;
      for (;;) {
        checkStop();
        // Durante o envio: 1 minuto entre pedidos à API; navegação fora do envio só evita toques duplos.
        const slow = patient || running;
        const last = kind === "api" ? lastApiCall : lastCdnCall;
        const gapMs = kind === "api" ? (slow ? PACE.apiGapMs : 250) : (slow ? PACE.gapMs : 250);
        const gap = last === null ? 0 : last + gapMs - deps.now();
        if (gap > 0) {
          if (kind === "api" && gap > 2000) emit({ type: "api-wait", ms: gap });
          await wait(gap);
        }
        if (kind === "api") { lastApiCall = deps.now(); savePace(); } else lastCdnCall = deps.now();
        let r;
        try {
          r = await deps.fetch((kind === "cdn" ? CDN : apiBase()) + path, {
            headers: Object.assign({ Accept: "application/json" }, kind === "api" ? { Authorization: `Bearer ${token}` } : {}),
          });
        } catch (_) {
          if (kind === "api" && apiIdx < API_HOSTS.length - 1) { apiIdx++; continue; }
          if (!patient) throw new Error("Sem conexão com a MediocreScan. Confira a internet do celular.");
          await netRetry("da MediocreScan", netFails++, "sem conexão"); continue;
        }
        if (kind === "api" && r.status >= 520 && r.status <= 530 && apiIdx < API_HOSTS.length - 1) { apiIdx++; continue; }
        if (r.status === 401 && kind === "api" && fbOn && !fbRetried && !(deps.nativeBusy && deps.nativeBusy())) {
          // O token do login venceu no meio: renova uma vez e tenta de novo.
          fbRetried = true; token = await firebaseBearer(fb, true);
          if (token) continue;
        }
        if (r.status === 401 && kind === "api" && !fbOn && keys.length > 1 && switched < keys.length - 1) {
          switched++; tokenIdx = (tokenIdx + 1) % keys.length; token = keys[tokenIdx];
          emit({ type: "log", text: `A chave ${((tokenIdx + keys.length - 1) % keys.length) + 1} da MediocreScan foi recusada (401); usando a chave ${tokenIdx + 1}.` });
          continue;
        }
        if (r.status === 401) throw new Fatal(fbOn ? "A MediocreScan pediu login de novo. Entre em Configurações → Entrar na MediocreScan."
          : keys.length > 1 ? "A MediocreScan recusou as duas chaves (401). Cole chaves novas nas configurações." : "A MediocreScan recusou sua chave (401). Cole uma chave nova nas configurações.");
        if (r.status === 429 || r.status === 403) {
          const body = String(await r.text().catch(() => "")).slice(0, 300);
          const blocked = /bloquead|blocked|banned/i.test(body);
          // Uma página recusada no CDN costuma ser arquivo que não existe mais: pula, sem travar tudo.
          if (kind === "cdn" && r.status === 403 && !blocked && ++cdnRefusals < PACE.cdnRefusalsForBlock) {
            if (patient) { const m = /\/capitulos\/([^/]+)\//.exec(path); emit({ type: "log", text: `O CDN recusou as páginas${m ? ` do capítulo ${m[1]}` : ""} (403); esse capítulo fica para depois.` }); }
            return null;
          }
          const reason = r.status === 429 ? "pedidos demais" : blocked ? "IP bloqueado" : kind === "api" ? "acesso recusado" : "o CDN recusou as páginas";
          if (!patient) throw new Error(`A MediocreScan pediu uma pausa (${reason}). Tente de novo em 1 minuto.`);
          await lockPause(reason);
          continue;
        }
        locksInRow = 0;
        if (kind === "cdn") cdnRefusals = 0;
        if (r.status === 404) return null;
        if (r.status >= 500 && patient) { await netRetry("da MediocreScan", netFails++, `erro ${r.status}`); continue; }
        if (!r.ok) throw new Error(`A MediocreScan respondeu ${r.status}.`);
        try { return await r.json(); }
        catch (_) { if (!patient) throw new Error("Resposta incompleta da MediocreScan."); await netRetry("da MediocreScan", netFails++, "resposta incompleta"); continue; }
      }
    }

    async function site(body, retried, hops, netFails) {
      checkStop();
      hops = hops || 0; netFails = netFails || 0;
      const endpoint = `${deps.site.url().replace(/\/+$/, "")}/api/public/mediocre-ingest`;
      let r;
      try {
        r = await deps.fetch(endpoint, {
          method: "POST",
          headers: Object.assign({ "content-type": "application/json" }, deps.site.headers()),
          body: JSON.stringify(body),
        });
      } catch (_) {
        if (!running) throw new Error("Sem conexão com o site. Confira a internet e o endereço do site.");
        await netRetry("do site", netFails, "sem conexão");
        return site(body, retried, hops, netFails + 1);
      }
      // O site pode responder que mudou de endereço (ex.: domínio próprio). Segue e passa a usar o novo.
      if (r.status === 301 || r.status === 302 || r.status === 303 || r.status === 307 || r.status === 308) {
        const loc = r.headers && typeof r.headers.get === "function" ? r.headers.get("location") : null;
        let next = null;
        try { next = loc ? new URL(loc, endpoint) : null; } catch (_) { next = null; }
        const here = new URL(endpoint);
        if (next && next.protocol === "https:" && next.origin !== here.origin && hops < 3) {
          if (deps.site.moved) deps.site.moved(next.origin);
          emit({ type: "log", text: `O site agora responde em ${next.host}.` });
          return site(body, retried, hops + 1);
        }
        if (next && next.origin === here.origin && /manutencao/.test(next.pathname)) throw new Fatal("O site está em manutenção. Tente de novo depois.");
        throw new Fatal(`O site redirecionou o pedido${next ? ` para ${next.host}${next.pathname}` : ""}. Coloque o endereço certo em "Endereço do site".`);
      }
      const j = await r.json().catch(() => ({}));
      if (r.status === 401 && !retried && (await deps.site.refresh())) return site(body, true, hops);
      if (r.status === 401) throw new Fatal(j.error || "Sua sessão acabou. Entre de novo.");
      if (r.status === 403) throw new Fatal(j.error || "Esta conta não é administradora do site.");
      if (r.status === 503) throw new Fatal("O site está em manutenção. Tente de novo depois.");
      if (r.status >= 500 && running) { await netRetry("do site", netFails, `erro ${r.status}`); return site(body, retried, hops, netFails + 1); }
      if (!r.ok) throw new Error(j.error || `O site respondeu ${r.status}.`);
      return j;
    }

    const P = root.BMParse;
    const browse = (path) => mediocre("api", path, false);
    /*
     * Formatos (Shoujo e Shoujo 2, pedido do dono em 03/12): o número de cada formato na MediocreScan vem do que o
     * motor nativo já descobriu, do guardado na tela ou, sem nenhum, perguntando formato por formato (1 a 40).
     */
    const fmtKey = (v) => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    let formatMap = null;
    /** Acha o número do formato: nome igual ("shoujo2") ou, para os "2", nome que começa igual e tem 2 ("Shoujo (2)"). */
    function findFormat(m, key) {
      const e = Object.entries(m || {});
      for (const [id, name] of e) if (fmtKey(name) === key) return Number(id);
      const base = key.replace(/2$/, "");
      if (base !== key) for (const [id, name] of e) { const k = fmtKey(name); if (k.startsWith(base) && k.includes("2")) return Number(id); }
      return null;
    }
    const formatList = (m) => Object.entries(m || {}).sort((a, b) => a[0] - b[0]).map(([id, n]) => `${n} (${id})`).join(", ");
    /** Lista de formatos da API ({formt_id, formt_nome} ou {id, nome}), quando ela tem essa rota. */
    async function formatsRoute() {
      for (const path of ["/formatos", "/obras/formatos"]) {
        let raw = null;
        try { raw = await browse(path); } catch (e) { if (e instanceof Fatal) throw e; continue; }
        const d = raw && (Array.isArray(raw) ? raw : Array.isArray(raw.data) ? raw.data : null);
        const out = {};
        (d || []).forEach((o) => { const id = Number(o && (o.formt_id ?? o.id)), n = o && (o.formt_nome || o.nome || o.name); if (id > 0 && n) out[id] = String(n); });
        if (Object.keys(out).length) return out;
      }
      return null;
    }
    async function formatId(key) {
      const F = deps.formats || {};
      if (!formatMap) { try { formatMap = F.load ? F.load() || {} : {}; } catch (_) { formatMap = {}; } }
      let id = findFormat(formatMap, key);
      if (id) return id;
      try {
        const n = F.native ? await F.native() : null;
        if (n && Object.keys(n).length) { formatMap = Object.assign({}, formatMap, n); if (F.save) F.save(formatMap); id = findFormat(formatMap, key); if (id) return id; }
      } catch (_) { /* sem motor nativo */ }
      // Já procurou todos há pouco e não achou: não repete os pedidos a cada toque.
      // Procura feita antes da 1.63 não guardava o que veio em cada número: vale procurar de novo.
      const probedAt = formatMap.__why ? Number(formatMap.__probedAt) || 0 : 0;
      const known = Object.fromEntries(Object.entries(formatMap).filter(([k]) => /^\d+$/.test(k)));
      if (deps.now() - probedAt < 6 * 3600000) throw notFound(known);
      emit({ type: "formats-probe" });
      const route = await formatsRoute();
      if (route) Object.assign(formatMap, route);
      if (!findFormat(formatMap, key)) {
        // Pergunta número por número (1 a 80); os números podem ter buracos, então só para depois de 30 vazios seguidos.
        const head = (ws) => ws.slice(0, 5).map((w) => w.id).join(",");
        const all = head(P.parseWorks(await browse("/obras/atualizadas-recentes")));
        let empty = 0, any = false;
        const why = (formatMap.__why = {});
        for (let n = 1; n <= 80; n++) {
          let ws = [], err = "";
          try { ws = P.parseWorks(await browse(`/obras/atualizadas-recentes?formato=${n}`)); } catch (e) { if (e instanceof Fatal) throw e; ws = []; err = e.message || "erro"; }
          const names = ws.map((w) => w.format).filter(Boolean), counts = {};
          names.forEach((x) => { counts[fmtKey(x)] = (counts[fmtKey(x)] || 0) + 1; });
          const top = Object.keys(counts).find((k) => counts[k] * 10 >= names.length * 8);
          if (!ws.length || (names.length && !top) || (!names.length && head(ws) === all)) {
            // Guarda o que veio: um formato real pode vir com obras de nomes misturados (o dono escolhe na tela).
            const mixed = [...new Set(names)].slice(0, 3).join(", ");
            why[n] = err ? "erro" : !ws.length ? "vazio" : head(ws) === all ? "igual à lista geral" : `${ws.length}+ obras (${mixed})`;
            if (any && ++empty >= 30) break;
            continue;
          }
          any = true; empty = 0;
          if (top) formatMap[n] = names.find((x) => fmtKey(x) === top);
        }
      }
      formatMap.__probedAt = deps.now();
      if (F.save) F.save(formatMap);
      id = findFormat(formatMap, key);
      if (!id) throw notFound(Object.fromEntries(Object.entries(formatMap).filter(([k]) => /^\d+$/.test(k))));
      return id;
    }
    /** Erro com os números sem nome que têm obras: a tela deixa o dono ver cada um e dizer qual é o formato. */
    function notFound(known) {
      const why = formatMap.__why || {};
      const top = Math.max(0, ...Object.keys(known).map(Number));
      const gaps = Object.entries(why).filter(([n]) => Number(n) <= top + 3).map(([n, w]) => `${n}: ${w}`).join("; ");
      const e = new Error(`Não achei esse formato na MediocreScan. Formatos achados: ${formatList(known) || "nenhum"}.${gaps ? ` Números sem nome: ${gaps}.` : ""}`);
      e.candidates = Object.entries(why).filter(([n, w]) => !known[n] && /obras/.test(w)).map(([n, w]) => ({ id: Number(n), why: w }));
      return e;
    }
    /** O dono disse na tela que o formato `id` é `name` (ex.: 6 → "Shoujo 2"). */
    function setFormatName(id, name) {
      if (!formatMap) { try { formatMap = (deps.formats && deps.formats.load && deps.formats.load()) || {}; } catch (_) { formatMap = {}; } }
      formatMap[id] = name;
      if (deps.formats && deps.formats.save) deps.formats.save(formatMap);
      if (deps.formats && deps.formats.setNative) Promise.resolve(deps.formats.setNative(id, name)).catch(() => {});
    }

    /** Abas de formato (05/12: o app é só para estes formatos). */
    const FORMAT_TABS = ["comic", "comic2", "shoujo", "shoujo2", "manga", "yaoi", "yaoi2", "hentai"];
    /** Listas de obras. kind: inicio | novas | atualizadas | ia | recomendacoes | shoujo | shoujo2 | yaoi | yaoi2 | hentai. */
    async function list(kind, page) {
      const off = (size) => (page > 1 ? `offset=${(page - 1) * size}` : "");
      let raw;
      if (FORMAT_TABS.includes(kind) || /^fmt:\d+$/.test(kind)) {
        const q = off(30), f = kind.startsWith("fmt:") ? Number(kind.slice(4)) : await formatId(kind);
        raw = await browse(`/obras/atualizadas-recentes?formato=${f}${q ? `&${q}` : ""}`);
      } else if (kind === "inicio") {
        try { raw = await browse("/obras/home"); }
        catch (e) { if (!/400/.test(e.message)) throw e; raw = await browse("/obras/home?formato=1"); }
      } else if (kind === "ia") raw = await browse("/obras/atualizadas-recentes-ia");
      else if (kind === "recomendacoes") raw = await browse("/recomendacoes/minhas");
      else if (kind === "atualizadas") { const q = off(LIST_PAGE["/obras/atualizadas-recentes"]); raw = await browse(`/obras/atualizadas-recentes${q ? `?${q}` : ""}`); }
      else { const q = off(LIST_PAGE["/obras/adicionados-recentes"]); raw = await browse(`/obras/adicionados-recentes${q ? `?${q}` : ""}`); }
      return { works: P.parseWorks(raw), raw };
    }
    async function search(text, page) {
      const t = String(text).replace(/\s+/g, " ").trim().slice(0, 80);
      // Número puro: abre direto pelo ID, como no leitor.
      if (/^\d{1,9}$/.test(t)) { const w = await work(Number(t)); return { works: w.work ? [w.work] : [], raw: w.raw }; }
      const q = new URLSearchParams({ string: t });
      if (page > 1) q.set("pagina", String(page));
      const raw = await browse(`/obras/buscar?${q}`);
      return { works: P.parseWorks(raw), raw };
    }
    async function lists() { const raw = await browse("/listas"); return { lists: P.parseLists(raw), raw }; }
    async function reading() { const raw = await browse("/readings/user/156358/chapters"); return { chapters: P.findList(raw).map(P.parseChapter).filter(Boolean), raw }; }
    async function work(id) {
      const raw = await browse(`/obras/${id}`);
      if (!raw) throw new Error("Obra não encontrada na MediocreScan.");
      return { work: P.parseWorkResponse(raw), raw };
    }
    /** Conteúdo de um capítulo: dados na API, páginas/texto no CDN (caminho montado só com dados da API). */
    async function chapter(capId) {
      const raw = await browse(`/capitulos/${capId}`);
      if (!raw) throw new Error("Capítulo não encontrado.");
      const meta = unwrap(raw);
      const ch = P.parseChapterResponse(raw);
      const path = contentPath(meta);
      let blocks = [], contentRaw = null;
      if (path) {
        try { contentRaw = await mediocre("cdn", path, false); blocks = contentRaw ? P.normalizeContent(contentRaw, `${CDN}${path}`) : []; }
        catch (_) { blocks = []; }
      }
      if (!blocks.length && ch && ch.text) blocks = P.paragraphs(ch.text);
      return { chapter: ch, blocks, raw, contentRaw };
    }
    async function thumbs(workId) {
      try { const raw = await mediocre("cdn", `/obras/${workId}/thumbs-capitulos.json`, false); return raw ? P.parseThumbs(raw, `${CDN}/obras/${workId}/`) : {}; }
      catch (_) { return {}; }
    }
    /** Quais IDs já estão no site e quais já estão na fila. */
    async function status(ids) {
      const imported = new Set(), queued = new Set(), latest = new Map();
      for (let i = 0; i < ids.length; i += 100) {
        const r = await site({ action: "check", ids: ids.slice(i, i + 100) });
        (r.imported || []).forEach((id) => imported.add(id));
        (r.queued || []).forEach((id) => queued.add(id));
        // Último capítulo que o site tem de cada obra (para ver quem tem capítulo novo).
        Object.entries(r.latest || {}).forEach(([id, n]) => { if (Number.isFinite(Number(n))) latest.set(Number(id), Number(n)); });
      }
      return { imported, queued, latest };
    }
    const plan = () => site({ action: "plan", syncLimit: 0 });
    async function enqueue(works) {
      for (let i = 0; i < works.length; i += 50) await site({ action: "enqueue", items: works.slice(i, i + 50).map((w) => ({ obraId: w.id, title: w.name || w.title || null })) });
    }

    /** Capítulos da lista da obra, por ID (para não pedir cada capítulo à API quando der). */
    function listEntries(work) {
      const w = unwrap(work);
      const map = new Map();
      // O UUID do capítulo pode vir como cap_uuid ou em outro campo com "uuid" no nome: com ele as páginas
      // vêm direto do CDN, sem gastar o pedido por minuto da API.
      const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      (w && Array.isArray(w.capitulos) ? w.capitulos : []).forEach((c) => {
        const cid = Number(c && (c.cap_id ?? c.id));
        if (!Number.isSafeInteger(cid)) return;
        let uuid = typeof c.cap_uuid === "string" && UUID_RE.test(c.cap_uuid) ? c.cap_uuid : null;
        if (!uuid) for (const k of Object.keys(c)) if (/uuid/i.test(k) && typeof c[k] === "string" && UUID_RE.test(c[k])) { uuid = c[k]; break; }
        map.set(cid, uuid ? Object.assign({}, c, { cap_uuid: uuid }) : c);
      });
      return { map, obrId: Number(w && (w.obr_id ?? w.id)) || null };
    }
    /**
     * Dados + conteúdo de um capítulo. Se a lista da obra já tem o UUID, vai direto às páginas no CDN
     * (nenhum pedido à API); senão pede o capítulo à API, respeitando 1 pedido por minuto.
     */
    async function chapterData(capId, entries) {
      const e = entries.map.get(capId);
      if (e && typeof e.cap_uuid === "string") {
        const meta = Object.assign({ obr_id: entries.obrId }, e);
        const path = contentPath(meta);
        if (path) {
          let content = null;
          try { content = await mediocre("cdn", path); } catch (err) { if (err instanceof Stopped || err instanceof Fatal) throw err; }
          if (content) return { meta, content };
        }
      }
      const meta = unwrap(await mediocre("api", `/capitulos/${capId}`));
      if (!meta || typeof meta !== "object") return null;
      const path = contentPath(meta);
      let content = null;
      if (path) { try { content = await mediocre("cdn", path); } catch (err) { if (err instanceof Stopped || err instanceof Fatal) throw err; } }
      return { meta, content };
    }

    /** Envia UMA obra inteira; se parar no meio, o site guarda onde parou. */
    async function sendWork(id, name) {
      const work = await mediocre("api", `/obras/${id}`);
      if (!work) {
        await site({ action: "finish", obraId: id, added: 0, remaining: 0 });
        emit({ type: "work-done", id, name, added: 0, skipped: 0, note: "não encontrada na MediocreScan" });
        return { added: 0, skipped: 0, remaining: 0 };
      }
      const w = await site({ action: "work", obraId: id, work: fixFormatName(work), publish: true });
      const pending = Array.isArray(w.pendingCapIds) ? w.pendingCapIds : [];
      const total = Number.isSafeInteger(w.remaining) ? w.remaining : pending.length;
      const entries = listEntries(work);
      const title = (unwrap(work) && unwrap(work).obr_nome) || name || `Obra ${id}`;
      emit({ type: "work-start", id, name: title, slug: w.slug, created: w.created, total });
      if (pending.length) {
        const fast = pending.filter((c) => entries.map.get(c) && entries.map.get(c).cap_uuid).length;
        emit({ type: "log", text: fast ? `${fast} de ${pending.length} capítulo(s) vêm direto do CDN (rápido).` : "A lista desta obra não traz o código dos capítulos: cada um pede à API (1 por minuto)." });
      }
      let added = 0, skipped = 0, tried = 0;
      try {
        for (let i = 0; i < pending.length; i += PACE.perSend) {
          await pairWait();
          const group = pending.slice(i, i + PACE.perSend);
          emit({ type: "sending", from: tried + 1, to: tried + group.length, total });
          const chapters = [];
          for (const [k, capId] of group.entries()) {
            emit({ type: "fetching", n: k + 1, of: group.length, pos: tried + k + 1, total });
            try {
              const data = await chapterData(capId, entries);
              if (!data) { emit({ type: "log", text: `Capítulo ${capId}: não encontrado na MediocreScan.` }); continue; }
              chapters.push({ capId, meta: data.meta, content: data.content });
            } catch (e) {
              if (e instanceof Stopped || e instanceof Fatal) throw e;
              emit({ type: "log", text: `Capítulo ${capId}: ${e.message}` });
            }
          }
          tried += group.length;
          skipped += group.length - chapters.length;
          if (chapters.length) {
            emit({ type: "posting", count: chapters.length });
            const r = await site({ action: "chapters", obraId: id, chapters });
            added += r.added || 0;
            skipped += r.skipped || 0;
          }
          lastPairAt = deps.now(); savePace(); // o próximo lote só sai 1 min 12 s depois deste terminar
          emit({ type: "progress", id, done: Math.min(tried, total), total, added, skipped });
        }
      } finally {
        // Mesmo parando no meio, o site fica sabendo o que falta e retoma esta obra primeiro.
        const remaining = Math.max(total - tried, 0);
        stopFlag ? await sendFinishQuietly(id, added, remaining) : await site({ action: "finish", obraId: id, added, remaining });
      }
      emit({ type: "work-done", id, name: title, added, skipped });
      return { added, skipped, remaining: 0 };
    }
    async function sendFinishQuietly(id, added, remaining) {
      const was = stopFlag; stopFlag = false;
      try { await site({ action: "finish", obraId: id, added, remaining }); } catch (_) { /* melhor esforço */ }
      stopFlag = was;
    }

    /**
     * Envia só os capítulos escolhidos de uma obra (botão ao lado de cada capítulo).
     * Os que já estão no site são pulados sem buscar nada; o resto vai de 5 em 5 com a mesma espera.
     */
    async function sendChapters(id, capIds, name) {
      if (running) throw new Error("Já existe um envio em andamento.");
      running = true; stopFlag = false; locksInRow = 0;
      let added = 0, skipped = 0, already = 0;
      emit({ type: "chapters-start", id, name, count: capIds.length });
      try {
        const work = await mediocre("api", `/obras/${id}`);
        if (!work) throw new Fatal("Obra não encontrada na MediocreScan.");
        const w = await site({ action: "work", obraId: id, work: fixFormatName(work), publish: true });
        const pending = new Set(Array.isArray(w.pendingCapIds) ? w.pendingCapIds : []);
        const entries = listEntries(work);
        const todo = capIds.filter((c) => pending.has(c));
        capIds.filter((c) => !pending.has(c)).forEach((c) => { already++; emit({ type: "chapter-state", id, capId: c, state: "site" }); });
        for (let i = 0; i < todo.length; i += PACE.perSend) {
          await pairWait();
          const group = todo.slice(i, i + PACE.perSend);
          group.forEach((c) => emit({ type: "chapter-state", id, capId: c, state: "sending" }));
          emit({ type: "sending", from: i + 1, to: i + group.length, total: todo.length });
          const chapters = [];
          for (const [k, capId] of group.entries()) {
            emit({ type: "fetching", n: k + 1, of: group.length, pos: i + k + 1, total: todo.length });
            try {
              const data = await chapterData(capId, entries);
              if (!data) { emit({ type: "chapter-state", id, capId, state: "fail" }); skipped++; continue; }
              chapters.push({ capId, meta: data.meta, content: data.content });
            } catch (e) {
              if (e instanceof Stopped || e instanceof Fatal) throw e;
              emit({ type: "chapter-state", id, capId, state: "fail" }); skipped++;
              emit({ type: "log", text: `Capítulo ${capId}: ${e.message}` });
            }
          }
          if (chapters.length) {
            emit({ type: "posting", count: chapters.length });
            const r = await site({ action: "chapters", obraId: id, chapters });
            added += r.added || 0; skipped += r.skipped || 0;
            // O site responde em conjunto; quem falhou aparece na conferência do fim.
            chapters.forEach((c) => emit({ type: "chapter-state", id, capId: c.capId, state: r.skipped ? "check" : "site" }));
          }
          lastPairAt = deps.now(); savePace(); // o próximo lote só sai 1 min 12 s depois deste terminar
          emit({ type: "progress", id, done: Math.min(i + group.length, todo.length), total: todo.length, added, skipped });
        }
        emit({ type: "chapters-done", id, name, added, skipped, already });
      } catch (e) {
        if (e instanceof Stopped) emit({ type: "run-stopped", works: 0, added });
        else emit({ type: "run-error", message: e.message, works: 0, added });
      } finally { running = false; stopFlag = false; }
    }

    /** Envia as obras em ordem, uma de cada vez, até o fim de cada uma. */
    async function run(works) {
      if (running) throw new Error("Já existe um envio em andamento.");
      running = true; stopFlag = false; locksInRow = 0;
      emit({ type: "run-start", count: works.length });
      let totalAdded = 0, done = 0;
      try {
        for (const w of works) {
          checkStop();
          try { totalAdded += (await sendWork(w.id, w.name || w.title)).added; done++; }
          catch (e) {
            if (e instanceof Stopped || e instanceof Fatal) throw e;
            emit({ type: "log", text: `${w.name || w.title || `Obra ${w.id}`}: ${e.message}` });
          }
        }
        emit({ type: "run-done", works: done, added: totalAdded });
      } catch (e) {
        if (e instanceof Stopped) emit({ type: "run-stopped", works: done, added: totalAdded });
        else emit({ type: "run-error", message: e.message, works: done, added: totalAdded });
      } finally { running = false; stopFlag = false; }
    }

    return {
      list, search, lists, reading, setFormatName, work, chapter, thumbs, status, plan, enqueue, run, sendChapters,
      chapterStatus: (obraId) => site({ action: "chapter_status", obraId }),
      queueRemove: (obraIds) => site({ action: "queue_remove", obraIds }),
      queueClear: () => site({ action: "queue_clear" }),
      // Obras que já estão no site (gerenciamento).
      siteList: (filter, q, page, obraId) => site({ action: "site_list", filter, q: q || "", page: page || 1, obraId: obraId || null }),
      siteWork: (seriesId) => site({ action: "site_work", seriesId }),
      siteUpdate: (seriesId, patch) => site({ action: "site_update", seriesId, patch }),
      chapterUpdate: (chapterId, published) => site({ action: "chapter_update", chapterId, published }),
      chapterDelete: (chapterId) => site({ action: "chapter_delete", chapterId }),
      siteDelete: (seriesId) => site({ action: "site_delete", seriesId, confirm: "EXCLUIR" }),
      // Pedidos dos leitores: lista agrupada, ligar a uma obra da MediocreScan (entra na fila com prioridade) ou recusar.
      requests: () => site({ action: "requests" }),
      requestLink: (ids, obraId, title) => site({ action: "request_link", ids, obraId, title: title || null }),
      requestReject: (ids, note) => site({ action: "request_reject", ids, note: note || "" }),
      stop() { if (running) stopFlag = true; },
      get running() { return running; },
    };
  }

  const api = { createEngine, toWork, contentPath, PACE, Stopped, Fatal };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.BMEngine = api;
})(typeof window !== "undefined" ? window : globalThis);
