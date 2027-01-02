/* Estúdio Better Anime — telas do app (modelo do MediocreScan Reader + publicar no site). */
(function () {
  "use strict";

  // Valores públicos do site (os mesmos do .env do projeto; não são segredos).
  const DEFAULT_SITE = "https://betteranime.org";
  const STORE = "bm-estudio-v1";

  const $ = (id) => document.getElementById(id);
  const el = (tag, props, ...kids) => { const n = Object.assign(document.createElement(tag), props || {}); kids.forEach((k) => k != null && n.append(k)); return n; };
  const load = () => { try { return JSON.parse(localStorage.getItem(STORE) || "{}"); } catch (_) { return {}; } };
  let state = Object.assign({ site: DEFAULT_SITE, token: "", mauth: null, mediocreApi: "", session: null, font: 17 }, load());
  // Este Estúdio envia só para o Better Anime (PHP + MySQL), entrando com o código de envio do painel.
  // Nunca publica no Better Mangá nem no Supabase: só no Better Anime (MySQL).
  const FORBIDDEN_SITE = /supabase\.|lovable\.|bettermanga|anilist-artistry/i;
  if (!state.site || FORBIDDEN_SITE.test(state.site)) state.site = DEFAULT_SITE;
  if (state.session && state.session.mode !== "code") state.session = null;
  // dez/2026: a API/login da MediocreScan passou para o backend do site (api.laranjatoons.com): login por
  // e-mail/senha em /auth/login e renovação em /auth/refresh. apiOrigin() é o endereço (trocável nos ajustes).
  const API_DEFAULT = "https://api.laranjatoons.com";
  const apiOrigin = () => (state.mediocreApi && state.mediocreApi.trim()) || API_DEFAULT;
  const hasKey = () => Boolean(state.token || (state.mauth && state.mauth.refreshToken));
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
  // Plano B (avançado): pega a chave de renovação do cookie, logado em laranjatoons.com no computador.
  const MAUTH_SNIPPET = "(()=>{try{var m=document.cookie.match(/(?:^|;\\s*)refresh_token=([^;]+)/);if(m){console.log('COPIE A LINHA ABAIXO:');console.log(decodeURIComponent(m[1]))}else{console.log('Nao achei o login. Confirme que esta logado em laranjatoons.com nesta aba.')}}catch(e){console.log('Erro:',e)}})();";
  // review: ao ligar (e a cada 12 h) o automático revisa as obras do site e manda os capítulos novos antes da fila.
  // works/perWork: rodízio (pedido do dono em 16/11) — 15 obras ao mesmo tempo, 10 capítulos para cada uma por vez.
  // pull: puxar todas as obras Shoujo e Shoujo 2 da MediocreScan (pedido do dono em 03/12).
  state.auto = Object.assign({ on: true, review: true, discover: true, requests: false, wifiOnly: false, chargingOnly: false, firstPass: 0, works: 1, perWork: 0, pull: true }, state.auto || {});
  // Versão 2: o automático fica sempre ligado (liga sozinho com internet); só desliga se o admin desligar.
  // Formatos que o automático puxa (29/12: Comic voltou a pedido do dono). "comic" pega Comic e Comic 2, e assim por diante.
  const PULL_FORMATS = [["comic", "Comic"], ["shoujo", "Shoujo"], ["yaoi", "Yaoi"], ["hentai", "Hentai"], ["manga", "Mangá"], ["yuri", "Yuri"]];
  if (!Array.isArray(state.auto.formats)) state.auto.formats = ["comic", "shoujo", "yaoi", "hentai", "manga"];
  // 30/12 (pedido do dono): Mangás entram no automático, igual Comic e Shoujo. Liga uma vez para quem já tinha o app.
  let mangaAdded = false;
  // 01/01: a obra com capítulos faltando vai até o último (antes parava em 10 e voltava ao fim da fila).
  if (!state.auto.allCapsV) { state.auto.perWork = 0; state.auto.allCapsV = 1; }
  // 01/01: uma obra por vez, com todos os capítulos novos (5, 14, 25…) antes de passar para a próxima.
  if (!state.auto.seqV) { state.auto.works = 1; state.auto.firstPass = 0; state.auto.perWork = 0; state.auto.seqV = 1; }
  if (!state.auto.mangaV) { if (!state.auto.formats.includes("manga")) { state.auto.formats = state.auto.formats.concat("manga"); mangaAdded = true; } state.auto.mangaV = 1; }
  const pullKeys = () => (state.auto.pull === false ? [] : PULL_FORMATS.map((f) => f[0]).filter((k) => state.auto.formats.includes(k)));
  if (!state.auto.v || state.auto.v < 2) { state.auto.on = true; state.auto.v = 2; }
  // Ritmo: "cycle" (padrão: lote de 5 capítulos e pausa de 3 min) ou "safe" (1 pedido por minuto).
  if (state.speed !== "safe") state.speed = "cycle";
  // Ciclo (pedido do dono em 16/11): 15 capítulos de uma vez, manda ao site e pausa 2 min. v2 troca os lotes de 5.
  // v3 (05/12, pedido do dono): mais devagar para as chaves não caírem: 5 capítulos por lote e pausa de 3 min.
  const CYCLE_DEFAULT = { batch: 5, gap: 33, batches: 1, pause: 180, v: 3 };
  const oldCycle = state.cycle || null;
  state.cycle = Object.assign({}, CYCLE_DEFAULT, oldCycle || {});
  if (oldCycle && !(oldCycle.v >= 3)) Object.assign(state.cycle, { batch: 5, batches: 1, pause: 180, v: 3 });
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (_) { /* sem armazenamento */ } };
  const host = (url) => { try { return new URL(url).host; } catch (_) { return url; } };
  /** 1234 → "1,2 mil" (mesmo jeito do site). */
  const compact = (n) => {
    const v = Number(n) || 0;
    if (v >= 1e6) return `${(v / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mi`;
    if (v >= 1e3) return `${(v / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
    return v.toLocaleString("pt-BR");
  };
  /** Capa ou, sem capa, um quadro com a inicial do título. */
  const coverImg = (src, title, cls) => src
    ? el("img", { src, alt: "", loading: "lazy", decoding: "async", className: cls || "" })
    : el("div", { className: `ph ${cls || ""}`, textContent: String(title || "?").trim().charAt(0).toUpperCase() });
  /** Lista de fatos (rótulo em cima, valor embaixo) para obra, gerenciamento e fila. */
  function fillFacts(dl, pairs) {
    dl.innerHTML = "";
    pairs.filter((p) => p && p[1] != null && p[1] !== "").forEach(([k, v]) => dl.append(el("div", {}, el("dt", { textContent: k }), el("dd", { textContent: String(v) }))));
    dl.hidden = !dl.children.length;
  }
  /** Capas já vistas (fila, listas, site), para o painel mostrar a obra que o automático está enviando. */
  const COVERS_KEY = "bm-estudio-capas";
  let coversDirty = false;
  const covers = new Map((() => { try { return JSON.parse(localStorage.getItem(COVERS_KEY) || "[]"); } catch (_) { return []; } })());
  const rememberCover = (id, src) => { const k = Number(id); if (k && src && covers.get(k) !== src) { covers.delete(k); covers.set(k, src); coversDirty = true; flushSoon(); } };

  /* ---------- conta ---------- */
  // Só código de envio do painel: não há sessão de e-mail para renovar.
  async function refreshSession() { return false; }

  const siteHeaders = () => { const s = state.session; return s && s.mode === "code" ? { "x-ingest-token": s.code } : {}; };
  const appVersion = () => (window.BM_VERSION ? `v${window.BM_VERSION}` : "teste");
  const whoText = () => (state.session && state.session.mode === "code" ? `${appVersion()} · código do painel · ${host(state.site)}` : `${appVersion()} · ${state.session ? state.session.email : ""} · ${host(state.site)}`);

  /* ---------- motor ---------- */
  /** Pedido que não responde em ms vira erro de conexão (o envio espera e tenta de novo). */
  function withTimeout(promise, ms) {
    let t;
    return Promise.race([promise, new Promise((_, reject) => { t = setTimeout(() => reject(new Error("tempo esgotado")), ms); })]).finally(() => clearTimeout(t));
  }
  const engine = BMEngine.createEngine({
    // Sem resposta em tempo: conta como falha de conexão e tenta de novo (antes um pedido travado parava o envio para sempre).
    // Durante um envio nativo, pedidos da tela à API entram na mesma fila de 1 por minuto do serviço.
    fetch: (url, init) => (nativeRunning && (!init || !init.method || init.method === "GET") && String(url).startsWith(apiOrigin()) ? nativeApiFetch(String(url)) : withTimeout(fetch(url, init), /mediocre-ingest/.test(String(url)) ? 120000 : 45000)),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    pace: {
      load: () => { try { return JSON.parse(localStorage.getItem("bm-estudio-pace") || "null"); } catch (_) { return null; } },
      save: (v) => { try { localStorage.setItem("bm-estudio-pace", JSON.stringify(v)); } catch (_) { /* ok */ } },
    },
    now: () => Date.now(),
    mediocreToken: () => state.token,
    mediocreToken2: () => state.token2 || "",
    apiBase: () => apiOrigin(),
    // Login do Google/Firebase (dez/2026): o motor renova o token sozinho e devolve o novo aqui.
    mediocreAuth: () => state.mauth,
    nativeBusy: () => nativeRunning,
    saveMediocreAuth: (m) => { if (adoptMauth(Object.assign({}, m, { at: Date.now() }), true)) pushMauth(); },
    site: {
      url: () => state.site || DEFAULT_SITE,
      headers: siteHeaders,
      refresh: refreshSession,
      moved: (origin) => { if (FORBIDDEN_SITE.test(origin)) return; state.site = origin; save(); $("site-url").value = origin; if (state.session) $("who").textContent = whoText(); },
    },
    // Números dos formatos (Shoujo, Shoujo 2): guardados na tela; o motor nativo também descobre e guarda os dele.
    formats: {
      load: () => { try { return JSON.parse(localStorage.getItem("bm-estudio-formatos") || "null"); } catch (_) { return null; } },
      save: (v) => { try { localStorage.setItem("bm-estudio-formatos", JSON.stringify(v)); } catch (_) { /* ok */ } },
      native: async () => { if (!Native || typeof Native.formats !== "function") return null; const r = await Native.formats(); return r && r.formats ? r.formats : null; },
      // O automático também passa a usar o número que o dono confirmou (ele puxa as obras desse formato).
      setNative: async (id, name) => { if (Native && typeof Native.setFormat === "function") await Native.setFormat({ id, name }); },
    },
    onEvent: onEngineEvent,
  });

  /* ---------- envio em segundo plano (notificação do Android) ---------- */
  const Native = (() => {
    const C = window.Capacitor;
    if (!C || typeof C.isNativePlatform !== "function" || !C.isNativePlatform()) return null;
    const reg = (window.capacitorExports && window.capacitorExports.registerPlugin) || C.registerPlugin;
    try { return reg ? reg("Estudio") : (C.Plugins && C.Plugins.Estudio) || null; } catch (_) { return (C.Plugins && C.Plugins.Estudio) || null; }
  })();
  const native = {
    start: (title, text) => Native ? Native.start({ title, text }).catch(() => {}) : Promise.resolve(),
    update: (title, text, progress, max) => Native && engine.running ? Native.update({ title, text, progress: progress ?? -1, max: max ?? 0 }).catch(() => {}) : Promise.resolve(),
    stop: () => Native ? Native.stop().catch(() => {}) : Promise.resolve(),
  };
  if (Native && Native.addListener) { try { Native.addListener("stopRequested", () => { engine.stop(); setStatus("Parando depois do passo atual…"); }); } catch (_) { /* sem botão na notificação */ } }

  /* ---------- motor nativo: o serviço do Android envia; a tela só acompanha ---------- */
  // No celular o envio roda no serviço em primeiro plano (continua com o app fechado). A tela recebe os
  // eventos ao vivo e, ao reabrir, busca os que perdeu pelo número de sequência.
  const NATIVE = Boolean(Native);
  // endereço da API: apiOrigin() (definido acima, padrão back2).
  const SEQ_KEY = "bm-estudio-seq";
  const TERMINAL = new Set(["run-done", "run-stopped", "run-error", "chapters-done"]);
  let lastSeq = (() => { try { return Number(localStorage.getItem(SEQ_KEY)) || 0; } catch (_) { return 0; } })();
  let nativeRunning = false, nativeWaiters = [], syncing = null, jobType = null;
  function busy() { return engine.running || nativeRunning; }
  /** O serviço está no modo automático (fica ligado e decide sozinho o que enviar). */
  const autoRunning = () => nativeRunning && jobType === "auto";
  const nativeConfig = () => ({ site: state.site || DEFAULT_SITE, token: state.token, token2: state.token2 || "", mediocreApi: state.mediocreApi || "", mauth: state.mauth || null, session: state.session, speed: state.speed, cycle: state.cycle });
  async function nativeApiFetch(url) {
    const r = await Native.mediocreGet({ path: url.slice(apiOrigin().length), token: state.token });
    const body = typeof r.body === "string" ? r.body : "";
    return { status: r.status, ok: r.status >= 200 && r.status < 300, headers: { get: () => null }, json: async () => JSON.parse(body), text: async () => body };
  }
  /** Sessão renovada pelo serviço (o token de renovação muda a cada uso: a tela precisa do novo). */
  function adoptSession(s) {
    const cur = state.session;
    if (!s || !cur || s.mode !== "email" || cur.mode !== "email") return false;
    if ((Number(s.expires) || 0) <= (Number(cur.expires) || 0) || !s.access || !s.refresh) return false;
    state.session = Object.assign({}, cur, s); save();
    return true;
  }
  /** Login renovado (pelo motor) ou colado pela tela: guarda o mais novo (o token de acesso muda sozinho). */
  function adoptMauth(m, fromRefresh) {
    if (!m || !m.refreshToken) return false;
    const cur = state.mauth;
    // Vale o login mais novo: um antigo guardado no serviço não pode voltar por cima do que foi feito agora.
    if (fromRefresh && (cur ? Number(m.at || 0) <= Number(cur.at || 0) && (cur.at || Number(m.idExp || 0) <= Number(cur.idExp || 0)) : Number(m.at || 0) <= Number(state.mauthOut || 0) && state.mauthOut)) return false;
    state.mauth = { at: Number(m.at) || (fromRefresh ? 0 : Date.now()), refreshToken: m.refreshToken, idToken: m.idToken || (cur && cur.idToken) || "",
      idExp: Number(m.idExp) || (cur && cur.idExp) || 0, email: m.email || (cur && cur.email) || "" };
    save();
    return true;
  }
  /** Entrega ao serviço o login da tela (ou a saída), para o envio usar sempre o mesmo. */
  function pushMauth() { if (Native && typeof Native.setMauth === "function") Native.setMauth({ mauth: state.mauth }).catch(() => {}); }
  /** Reconhece o login colado: a chave de renovação (refresh_token) crua, ou um JSON que a contenha. */
  function parseLogin(text) {
    const t = String(text || "").trim();
    if (!t) return null;
    if (t[0] === "{") {
      try {
        const o = JSON.parse(t);
        const rt = o.refreshToken || o.refresh_token || o.refresh;
        if (rt) return { refreshToken: String(rt).trim(), email: o.email || "" };
      } catch (_) { /* tenta como texto cru abaixo */ }
    }
    // Chave crua colada direto do cookie: sem espaços e com tamanho razoável.
    if (!/\s/.test(t) && t.length >= 20) return { refreshToken: t, email: "" };
    return null;
  }
  function showRunning() {
    $("sender").hidden = false; $("sender-idle").hidden = true; $("sender-run").hidden = false; $("send-all").hidden = true; $("resume-card").hidden = true;
  }
  function handleNative(e) {
    if (!e || typeof e.seq !== "number" || e.seq <= lastSeq) return;
    lastSeq = e.seq;
    seqDirty = true; flushSoon();
    if (e.type === "session") { adoptSession(e.session); return; }
    if (e.type === "mauth") { adoptMauth(e.mauth, true); return; }
    if (e.type === "site-moved") {
      if (e.origin && !FORBIDDEN_SITE.test(e.origin)) { state.site = e.origin; save(); $("site-url").value = e.origin; if (state.session) $("who").textContent = whoText(); }
      return;
    }
    if (e.type === "run-start" || e.type === "chapters-start") { nativeRunning = true; jobType = e.type === "chapters-start" ? "chapters" : e.auto ? "auto" : "works"; showRunning(); }
    onEngineEvent(e);
    // O serviço soma o que enviou (não depende dos eventos guardados): a tela busca a conta nova.
    if (e.type === "sent" && Number(e.added) > 0) { clearTimeout(statsTimer); statsTimer = setTimeout(() => syncNative(), 1500); }
    if (TERMINAL.has(e.type)) {
      nativeRunning = false;
      const w = nativeWaiters; nativeWaiters = []; w.forEach((f) => f(e));
    }
  }
  function onNativeLive(e) {
    if (!e || typeof e.seq !== "number") return;
    if (e.seq === lastSeq + 1 && !syncing) handleNative(e); else if (e.seq > lastSeq) syncNative();
  }
  /** Busca no serviço o que aconteceu enquanto a tela estava fechada. */
  function syncNative() {
    if (!NATIVE) return Promise.resolve(null);
    if (syncing) return syncing;
    syncing = (async () => {
      try {
        const r = await Native.events({ since: lastSeq });
        if (typeof r.seq === "number" && r.seq < lastSeq) { lastSeq = 0; } // dados do app apagados: recomeça a contagem
        if (r.session) adoptSession(r.session);
        if (r.mauth) adoptMauth(r.mauth, true);
        if (r.stats && typeof r.stats === "object") { nativeStats = r.stats; renderDays(); if (!$("view-panel").hidden) renderSentToday(); else if (!$("view-history").hidden) renderHistory(); }
        const fresh = (r.events || []).filter((e) => e && e.seq > lastSeq).sort((a, b) => a.seq - b.seq);
        if (fresh.length) fresh.forEach(handleNative);
        else if (r.running) (r.snapshot || []).forEach((e) => onEngineEvent(Object.assign({}, e, { silent: true })));
        const was = nativeRunning;
        nativeRunning = Boolean(r.running);
        if (nativeRunning && r.job && r.job.type) jobType = r.job.type;
        $("sender").classList.toggle("auto", autoRunning());
        if (nativeRunning) { showRunning(); if (!$("run-status").textContent) setStatus("Enviando em segundo plano…"); }
        else if (nativeWaiters.length) { const w = nativeWaiters; nativeWaiters = []; w.forEach((f) => f(null)); }
        if (was && !nativeRunning) setTimeout(() => { if (!busy()) { $("sender-run").hidden = true; $("sender-idle").hidden = false; repaint(); } }, 6000);
        repaint();
        return r;
      } catch (_) { return null; } finally { syncing = null; }
    })();
    return syncing;
  }
  /** Começa um envio no serviço; devolve false se o Android não deixar (aí a tela envia). */
  async function startNative(job) {
    nativeRunning = true; jobType = job.type; $("sender").classList.toggle("auto", job.type === "auto"); showRunning(); renderAuto();
    try { await Native.startJob({ job, config: nativeConfig() }); return true; }
    catch (e) { nativeRunning = false; jobType = null; renderAuto(); log(`Envio em segundo plano indisponível (${e && e.message ? e.message : e}). Enviando pela tela.`); return false; }
  }
  if (NATIVE && Native.addListener) { try { Native.addListener("engine", onNativeLive); } catch (_) { /* sem eventos ao vivo: a tela busca ao voltar */ } }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && state.session) syncNative().then(() => askReview(false)); });
  // Rede de segurança: se algum evento ao vivo se perder, a tela confere o andamento a cada 30 s.
  setInterval(() => { if (nativeRunning && document.visibilityState === "visible") syncNative(); }, 30_000);
  /** Pede uma vez para o Android não "economizar bateria" no app, senão o envio para com a tela apagada. */
  async function askBattery() {
    if (!Native || Date.now() - (Number(state.batteryAskedAt) || 0) < 24 * 3600_000) return;
    try {
      const r = await Native.batteryStatus();
      if (r && r.ignoring) return;
      state.batteryAskedAt = Date.now(); save();
      if (confirm("Para o envio continuar com a tela apagada, permita que o BM Estúdio ignore a economia de bateria. Abrir a configuração agora?")) await Native.requestBatteryExemption();
    } catch (_) { /* segue sem a permissão */ }
  }
  /** Aviso fixo enquanto a economia de bateria puder encerrar o envio com o app fechado. */
  async function checkBattery() {
    if (!Native || typeof Native.batteryStatus !== "function") return;
    try { const r = await Native.batteryStatus(); $("battery-card").hidden = Boolean(r && r.ignoring); } catch (_) { /* sem a informação, sem aviso */ }
  }
  $("battery-allow").onclick = () => { if (Native) Native.requestBatteryExemption().catch(() => {}); };
  $("battery-app").onclick = () => { if (Native) Native.openAppSettings().catch(() => {}); };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkBattery(); });
  checkBattery();
  let note = { work: "", total: 0, done: 0 };

  /* ---------- utilidades ---------- */
  function toast(text) { const t = $("toast"); t.textContent = text; t.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, 3800); }
  function show(screen) { $("login").hidden = screen !== "login"; $("main").hidden = screen !== "main"; }
  const redact = (text) => [state.token, state.token2].filter(Boolean).reduce((t, k) => t.split(k).join("[REDACTED]"), String(text));
  function openJson(title, data) {
    $("json-title").textContent = title;
    $("json-body").textContent = data == null ? "Nada para mostrar." : redact(JSON.stringify(data, null, 2));
    $("json-dialog").showModal();
  }
  $("json-close").onclick = () => $("json-dialog").close();
  $("json-copy").onclick = async () => {
    const text = $("json-body").textContent;
    try { await navigator.clipboard.writeText(text); toast("JSON copiado."); }
    catch (_) { const r = document.createRange(); r.selectNodeContents($("json-body")); const s = getSelection(); s.removeAllRanges(); s.addRange(r); toast("Texto selecionado. Toque e segure para copiar."); }
  };

  /* ---------- entrar ---------- */
  $("site-url").value = state.site;
  const normalizeSite = (v) => { const s = String(v || "").trim().replace(/\/+$/, ""); if (!s || FORBIDDEN_SITE.test(s)) return ""; return /^https?:\/\//i.test(s) ? s : `https://${s}`; };
  function showLoginError(msg) { const e = $("login-error"); e.textContent = msg; e.hidden = false; }
  async function finishLogin(session, button) {
    const before = state.session;
    state.session = session;
    state.site = normalizeSite($("site-url").value) || DEFAULT_SITE;
    try { await engine.plan(); save(); enterMain(); }
    catch (e) { state.session = before; showLoginError(e.message); }
    finally { button.disabled = false; }
  }
  $("form-code").onsubmit = async (e) => {
    e.preventDefault();
    const btn = $("form-code").querySelector("button"); btn.disabled = true; $("login-error").hidden = true;
    const code = $("code").value.trim();
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(code)) { btn.disabled = false; showLoginError("Esse código não parece certo. Copie de novo do painel."); return; }
    await finishLogin({ mode: "code", code }, btn);
  };

  /* ---------- status no site ---------- */
  // latest: último capítulo que o site tem de cada obra (para as abas de formato mostrarem só o que falta).
  const marks = { imported: new Set(), queued: new Set(), latest: new Map() };
  const statusOf = (id) => (marks.queued.has(id) ? "queue" : marks.imported.has(id) ? "ok" : "new");
  const lastCap = (w) => w.chapters.reduce((m, c) => (Number.isFinite(c.numberValue) && c.numberValue > m ? c.numberValue : m), -1);
  /** Obra no site com capítulo na MediocreScan depois do último do site. */
  const hasNewCaps = (w) => { const ours = marks.latest.get(w.id), theirs = lastCap(w); return statusOf(w.id) === "ok" && ours !== undefined && theirs >= 0 && theirs > ours; };
  /** Abas de formato (05/12, pedido do dono): só obras ainda não publicadas ou com capítulo novo. */
  const worthShowing = (w) => statusOf(w.id) !== "ok" || hasNewCaps(w);
  // Obras escondidas por já estarem no site (só nas listas do Explorar; listas e leituras pessoais mostram tudo).
  let hiddenSent = 0;
  const hidesSent = () => current.tab === "explorar" && chip.explorar !== "listas" && chip.explorar !== "leitura";
  let scanned = 0;
  // Número de formato que o dono está conferindo ("é este o Shoujo 2?"): { key, label, id }.
  let pickView = null;
  const chipLabel = (k) => (CHIPS.explorar.find((c) => c[0] === k) || [k, k])[1];
  /** Formato não achado pelo nome: botões para ver cada número com obras e dizer qual é. */
  function showPick(cands) {
    const box = el("div", { className: "fmt-pick" },
      el("p", { className: "muted small", textContent: `Toque num número para ver as obras dele. Se forem ${chipLabel(chip.explorar)}, confirme e a aba passa a usar esse número.` }));
    cands.forEach((c) => {
      const b = el("button", { type: "button", className: "btn ghost wide", textContent: `Ver o número ${c.id} · ${c.why}` });
      b.onclick = () => { pickView = { key: chip.explorar, label: chipLabel(chip.explorar), id: c.id }; page = 1; rows = []; clearList(); loadPage(); };
      box.append(b);
    });
    $("list-empty").after(box);
  }
  function pickBar() {
    const p = pickView;
    const yes = el("button", { type: "button", className: "btn primary", textContent: `Sim, é ${p.label}` });
    const no = el("button", { type: "button", className: "btn ghost", textContent: "Voltar" });
    yes.onclick = () => { engine.setFormatName(p.id, p.label); pickView = null; toast(`${p.label} = número ${p.id}. Guardado.`); page = 1; rows = []; clearList(); loadPage(); };
    no.onclick = () => { pickView = null; page = 1; rows = []; clearList(); loadPage(); };
    return el("div", { className: "fmt-pick" }, el("p", { className: "small", textContent: `Obras do número ${p.id} da MediocreScan. Este é o formato ${p.label}?` }), el("div", { className: "row" }, yes, no));
  }
  async function refreshMarks(ids) {
    const want = ids.filter((id) => Number.isSafeInteger(id) && id > 0);
    if (!want.length) return;
    try {
      const st = await engine.status(want);
      want.forEach((id) => { marks.imported.delete(id); marks.queued.delete(id); });
      st.imported.forEach((id) => marks.imported.add(id)); st.queued.forEach((id) => marks.queued.add(id));
      if (st.latest) st.latest.forEach((n, id) => marks.latest.set(id, n));
    } catch (_) { /* status é extra; a lista funciona sem ele */ }
  }

  /* ---------- rotas (# para o botão voltar do Android funcionar) ---------- */
  const TABS = { explorar: "Explorar", buscar: "Buscar", fila: "Fila do site" };
  const FORMAT_CHIPS = ["comic", "comic2", "shoujo", "shoujo2", "manga", "yaoi", "yaoi2", "hentai"];
  // Mangás (30/12): a aba mostra a lista "Mangás recentes" inteira (com as marcas de publicado/na fila), não só o que falta.
  const FULL_LIST_CHIPS = ["manga"];
  /* ---------- Better Mangá (só leitura) ---------- */
  // Lista pública das obras da MediocreScan que estão publicadas no Better Mangá (bettermanga.net). O app só lê
  // esta lista para mostrar e enviar em massa; tudo que é enviado vai para o Better Anime (MySQL).
  const BM_REST = "https://olaqyjeicgopgolgidig.supabase.co/rest/v1";
  const BM_KEY = "sb_publishable_SJco4f_-TAVlgsJkGNIhNQ_VI40Ubey";
  let bmCache = null;
  async function bmWorks(force) {
    if (bmCache && !force && Date.now() - bmCache.at < 10 * 60_000) return bmCache.works;
    const out = [];
    for (let from = 0; from < 20000; from += 1000) {
      // Sem cabeçalho Range: o fetch nativo do app (CapacitorHttp) falhava com a resposta 206. limit/offset dão o mesmo.
      const url = `${BM_REST}/series?select=source_mediocre_id,title,cover_url,kind,latest_chapter_number&source_mediocre_id=not.is.null&published=eq.true&order=id.asc&limit=1000&offset=${from}&apikey=${BM_KEY}`;
      let r;
      try { r = await withTimeout(fetch(url, { method: "GET", headers: { apikey: BM_KEY, Accept: "application/json" } }), 30_000); }
      catch (e) { throw new Error("Sem conexão com a lista do Better Mangá. Confira a internet e toque de novo."); }
      if (!r.ok) throw new Error(`Não deu para ler a lista do Better Mangá (erro ${r.status}).`);
      const page = await r.json().catch(() => []);
      page.forEach((x) => {
        const id = Number(x.source_mediocre_id);
        if (!Number.isSafeInteger(id) || id <= 0 || out.some((w) => w.id === id)) return;
        const n = Number(x.latest_chapter_number);
        out.push({ id, title: String(x.title || `Obra ${id}`), cover: x.cover_url || "", format: x.kind === "Manga" ? "Mangá" : x.kind || "",
          chapters: Number.isFinite(n) ? [{ numberValue: n }] : [] });
      });
      if (page.length < 1000) break;
    }
    bmCache = { at: Date.now(), works: out };
    return out;
  }
  const CHIPS = { explorar: [["bm", "Do Better Mangá"], ["comic", "Comic"], ["comic2", "Comic 2"], ["shoujo", "Shoujo"], ["shoujo2", "Shoujo 2"], ["manga", "Mangás"], ["yaoi", "Yaoi"], ["yaoi2", "Yaoi 2"], ["hentai", "Hentai"], ["listas", "Listas"], ["leitura", "Leitura"]] };
  let chip = { explorar: FORMAT_CHIPS.includes(state.chip) ? state.chip : "comic" };
  let current = { tab: "painel" };
  window.addEventListener("hashchange", route);
  function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
  function route() {
    if ($("main").hidden) return;
    const wasList = !$("view-list").hidden && current.tab; stashList();
    const h = location.hash.replace(/^#\/?/, "");
    const [kind, id, extra] = h.split("/");
    if (kind === "obra" && /^\d+$/.test(id)) return openWork(Number(id));
    if (kind === "cap" && /^\d+$/.test(id)) return openChapter(Number(id), /^\d+$/.test(extra || "") ? Number(extra) : null);
    if (kind === "gerir" && /^[0-9a-f-]{36}$/i.test(id || "")) return openManage(id);
    if (kind === "site") return openSiteTab();
    if (kind === "pedidos") return openRequests();
    if (kind === "ajustes") return openSettings();
    if (kind === "historico") return openHistory();
    if (kind === "pedido" && id) return openPick(decodeURIComponent(id));
    // Endereços antigos (Recentes/Novas viraram filtros de Explorar).
    if (kind === "recentes" || kind === "novas") { chip.explorar = kind === "novas" ? "novas" : "atualizadas"; return openTab("explorar"); }
    if (TABS[kind]) return openTab(kind, wasList === kind);
    openPanel();
  }
  function setView(v, title, back) {
    $("sender").classList.toggle("auto", autoRunning());
    ["panel", "list", "work", "reader", "site", "manage", "requests", "pick", "settings", "history"].forEach((n) => { $(`view-${n}`).hidden = n !== v; });
    document.body.classList.toggle("on-panel", v === "panel");
    $("page-title").textContent = title; $("back").hidden = !back; $("brand").hidden = Boolean(back);
    window.scrollTo(0, 0);
    updateSendAll();
  }
  $("back").onclick = () => { if (history.length > 1) history.back(); else go("#/painel"); };
  document.querySelectorAll(".bottom-nav button").forEach((b) => { b.onclick = () => go(`#/${b.dataset.tab}`); });
  document.querySelectorAll("[data-go]").forEach((b) => { b.onclick = () => go(b.dataset.go); });
  $("open-requests").onclick = () => go("#/pedidos");
  function navCurrent(tab) { document.querySelectorAll(".bottom-nav button").forEach((b) => { if (b.dataset.tab === tab) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); }); }

  /* ---------- catálogo no celular: busca na hora, sem pedido à MediocreScan ---------- */
  const Busca = window.Busca;
  const catalog = { items: [], byId: new Map(), at: 0, loading: null };
  function catalogPut(id, w) {
    const old = catalog.byId.get(id);
    if (old) { Object.assign(old, w, { key: Busca.norm(w.title) }); return; }
    const it = Object.assign({ id, key: Busca.norm(w.title) }, w);
    catalog.byId.set(id, it); catalog.items.push(it);
  }
  /** Lê do serviço as obras que ele já viu (no máximo a cada 5 min). */
  function loadCatalog() {
    if (!Native || Date.now() - catalog.at < 5 * 60_000) return Promise.resolve();
    if (!catalog.loading) catalog.loading = Native.catalog().then((r) => {
      const all = JSON.parse((r && r.json) || "[]");
      if (!Array.isArray(all)) return;
      catalog.byId.forEach((it) => { it.site = null; });
      all.forEach(([id, title, format, last, cover, site, count, published]) => catalogPut(id, { title, format, last, cover, site, count, published }));
      catalog.at = Date.now();
    }).catch(() => { /* APK antigo ou sem catálogo: a busca pela MediocreScan continua */ }).finally(() => { catalog.loading = null; });
    return catalog.loading;
  }
  /** O que as listas da tela mostram também entra na busca. */
  function learn(works) {
    works.forEach((w) => { if (w && w.id && w.title) { const o = catalog.byId.get(w.id) || {}; catalogPut(w.id, { title: w.title, format: w.format || o.format, last: Math.max(lastCap(w) || 0, Number(o.last) || 0) || null, cover: w.cover || o.cover }); } });
  }
  function catalogWork(it) {
    const w = window.BMParse.parseWork({ obr_id: it.id, obr_nome: it.title, obr_imagem: it.cover || undefined, formt_nome: it.format || undefined });
    if (it.last > 0) w.chapters = [{ numberValue: Number(it.last) }];
    return w;
  }
  const RECENT = "bm-estudio-buscas";
  const recent = () => { try { const v = JSON.parse(localStorage.getItem(RECENT) || "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch (_) { return []; } };
  function remember(text) { const k = Busca.norm(text); try { localStorage.setItem(RECENT, JSON.stringify([text, ...recent().filter((x) => Busca.norm(x) !== k)].slice(0, 8))); } catch (_) { /* ok */ } }
  /** Buscar sem texto: as últimas buscas e quantas obras já dá para achar na hora. */
  function searchHome() {
    clearList(); rows = [];
    const list = recent(), box = $("recent");
    box.innerHTML = ""; box.hidden = !list.length;
    if (list.length) {
      box.append(el("p", { className: "muted small", textContent: "Últimas buscas" }));
      const line = el("div", { className: "recent-list" });
      list.forEach((t) => { const b = el("button", { type: "button", textContent: t }); b.onclick = () => { $("search").value = t; typed(); }; line.append(b); });
      const wipe = el("button", { type: "button", className: "link", textContent: "Limpar" });
      wipe.onclick = () => { try { localStorage.removeItem(RECENT); } catch (_) { /* ok */ } searchHome(); };
      box.append(line, wipe);
    }
    const n = catalog.items.length;
    empty(n ? `Digite para buscar na hora em ${n.toLocaleString("pt-BR")} obras já vistas. "Buscar" procura na MediocreScan toda.` : "Digite o nome da obra ou o número do ID.");
    updateSendAll();
  }
  let typeTimer = 0, markTimer = 0;
  /** Enquanto digita: resultados do celular. Só o botão Buscar pede à MediocreScan. */
  function typed() {
    clearTimeout(typeTimer); clearTimeout(markTimer);
    query = $("search").value.trim(); page = 1; loadSeq++; loading = false;
    if (!query) { searchHome(); return; }
    const found = Busca.find(catalog.items, query, 60).map(catalogWork);
    clearList(); $("recent").hidden = true;
    rows = found;
    $("grid").append(...found.map(card));
    $("list-meta").textContent = found.length ? `${found.length === 60 ? "60 mais parecidas" : plural(found.length, "obra", "obras")} no celular. "Buscar" procura na MediocreScan toda.` : "";
    if (!found.length) empty(`Nada parecido no celular. Toque em Buscar para procurar "${query}" na MediocreScan.`);
    updateSendAll();
    const my = loadSeq;
    markTimer = setTimeout(async () => { await refreshMarks(found.map((w) => w.id)); if (my === loadSeq) updateSendAll(); }, 500);
  }
  $("search").addEventListener("input", () => { clearTimeout(typeTimer); typeTimer = setTimeout(typed, 140); });

  /* ---------- listas ---------- */
  let page = 1, rows = [], loading = false, query = "", lastRaw = null;
  // Listas já abertas: voltar de uma obra (ou trocar de formato) mostra na hora, no mesmo lugar, sem pedir tudo de novo.
  const listMemo = new Map(), LIST_TTL = 10 * 60_000;
  let loadSeq = 0;
  const listKey = () => (current.tab === "explorar" ? `e:${chip.explorar}` : current.tab === "buscar" ? `b:${query}` : null);
  function stashList() {
    const k = listKey();
    if ($("view-list").hidden || !k || loading || pickView || !rows.length || !$("grid").children.length) return;
    const nodes = document.createDocumentFragment(), top = window.scrollY; nodes.append(...$("grid").children);
    listMemo.delete(k); listMemo.set(k, { at: Date.now(), page, rows, scanned, lastRaw, nodes, more: $("more").hidden, top });
    if (listMemo.size > 6) listMemo.delete(listMemo.keys().next().value);
  }
  function restoreList() {
    const k = listKey(), m = k && listMemo.get(k);
    if (!m || Date.now() - m.at > LIST_TTL) return false;
    listMemo.delete(k);
    page = m.page; rows = m.rows; scanned = m.scanned; lastRaw = m.lastRaw;
    $("grid").append(m.nodes); $("more").hidden = m.more;
    repaint(); window.scrollTo(0, m.top);
    return true;
  }
  function openTab(tab, fresh) {
    current = { tab }; page = 1; rows = []; lastRaw = null; pickGroup = null; loadSeq++; loading = false;
    setView("list", TABS[tab], false);
    navCurrent(tab);
    const chips = CHIPS[tab];
    $("chips").hidden = !chips; $("chips").innerHTML = "";
    if (chips) chips.forEach(([k, label]) => {
      const b = el("button", { type: "button", textContent: label });
      b.setAttribute("role", "tab"); b.setAttribute("aria-selected", String(chip[tab] === k));
      b.onclick = () => { stashList(); const same = chip[tab] === k; chip[tab] = k; state.chip = k; save(); pickView = null; openTab(tab, same); };
      if (chip[tab] === k) requestAnimationFrame(() => b.scrollIntoView({ inline: "center", block: "nearest" }));
      $("chips").append(b);
    });
    $("form-search").hidden = tab !== "buscar";
    clearList();
    $("recent").hidden = true;
    if (tab === "buscar") {
      loadCatalog().then(() => { if (current.tab === "buscar" && !$("view-list").hidden && !rows.length && !loading) typed(); });
      if (query && restoreList()) return;
      // Voltou depois de muito tempo: mostra o que há no celular; a MediocreScan só no botão Buscar.
      typed(); return;
    }
    if (!fresh && restoreList()) return;
    loadPage();
  }
  function clearList() { document.querySelectorAll(".fmt-pick").forEach((x) => x.remove()); $("grid").innerHTML = ""; $("groups").innerHTML = ""; $("list-meta").textContent = ""; $("more").hidden = true; $("list-empty").hidden = true; }
  function empty(text) { const e = $("list-empty"); e.textContent = text; e.hidden = false; }
  $("form-search").onsubmit = (e) => { e.preventDefault(); clearTimeout(typeTimer); clearTimeout(markTimer); query = $("search").value.trim(); if (query.length < 1) return; $("search").blur(); remember(query); page = 1; rows = []; loadSeq++; loading = false; $("recent").hidden = true; clearList(); loadPage(); };
  $("more").onclick = () => { page++; loadPage(); };

  async function loadPage() {
    if (loading) return;
    const tab = current.tab;
    if (!hasKey() && tab !== "fila") { $("token-card").hidden = false; empty("Entre na MediocreScan (Ajustes) para ver as obras."); return; }
    const my = ++loadSeq, stale = () => my !== loadSeq;
    if (page === 1) hiddenSent = 0;
    loading = true; $("more").hidden = true; $("list-empty").hidden = true; $("list-meta").textContent = "Carregando…";
    try {
      let works = [], pageable = false;
      if (tab === "fila") {
        const p = await engine.plan(); if (stale()) return; lastRaw = p;
        return renderQueue(p.items || [], Number(p.queueTotal) || 0);
      } else if (tab === "explorar" && chip.explorar === "listas") {
        const r = await engine.lists(); if (stale()) return; lastRaw = r.raw; return renderGroups(r.lists);
      } else if (tab === "explorar" && chip.explorar === "leitura") {
        const r = await engine.reading(); if (stale()) return; lastRaw = r.raw; return renderReading(r.chapters);
      } else if (tab === "buscar") {
        const isId = /^\d+$/.test(query), local = page === 1 ? Busca.find(catalog.items, query, 30).map(catalogWork) : [];
        let r;
        try {
          r = await engine.search(query, page); if (stale()) return;
          // O texto inteiro não achou nada (nem no celular): tenta uma vez só com a palavra principal.
          const word = !r.works.length && !local.length && !isId && page === 1 ? Busca.mainWord(query) : null;
          if (word) { $("list-meta").textContent = `Nada com esse nome. Tentando "${word}"…`; r = await engine.search(word, 1); if (stale()) return; }
        } catch (e) {
          if (stale()) return;
          if (!local.length) throw e;
          toast(`${e.message} Mostrando as obras do celular.`);
          r = { works: [], raw: null };
        }
        lastRaw = r.raw; learn(r.works);
        works = Busca.rank(r.works, query, (w) => w.title);
        pageable = !isId && r.works.length > 0;
        works = works.concat(local.filter((w) => !works.some((x) => x.id === w.id)));
      }
      else if (tab === "explorar" && pickView && pickView.key === chip.explorar) {
        if (page === 1) $("grid").before(pickBar());
        const r = await engine.list(`fmt:${pickView.id}`, page); lastRaw = r.raw; works = r.works; pageable = true;
      }
      else if (tab === "explorar" && FORMAT_CHIPS.includes(chip.explorar) && !FULL_LIST_CHIPS.includes(chip.explorar)) {
        // Lê páginas até achar umas obras que faltam (no máximo 4 por toque) e mostra só essas.
        if (page === 1) scanned = 0;
        let found = [], last = [];
        for (let i = 0; i < 4; i++) {
          const r = await engine.list(chip.explorar, page); if (stale()) return; lastRaw = r.raw; last = r.works; scanned += last.length; learn(last);
          await refreshMarks(last.map((w) => w.id)); if (stale()) return;
          found = found.concat(last.filter((w) => worthShowing(w) && !rows.some((x) => x.id === w.id) && !found.some((x) => x.id === w.id)));
          if (last.length < 30 || found.length >= 9) break;
          page++;
          $("list-meta").textContent = `Procurando obras que faltam… ${scanned.toLocaleString("pt-BR")} olhadas`;
        }
        rows = rows.concat(found);
        $("grid").append(...found.map(card));
        $("more").hidden = last.length < 30;
        if (!rows.length) $("list-meta").textContent = `${scanned.toLocaleString("pt-BR")} olhadas`;
        if (!rows.length) empty(last.length < 30 ? "Tudo deste formato já está no site e em dia." : "Nada faltando por aqui ainda. Toque em Carregar mais para olhar mais obras.");
        return;
      }
      else if (tab === "explorar" && chip.explorar === "bm") {
        $("list-meta").textContent = "Lendo as obras do Better Mangá…";
        works = await bmWorks(); pageable = false;
        $("list-meta").textContent = `Conferindo ${works.length.toLocaleString("pt-BR")} obras no Better Anime…`;
      }
      else {
        const kind = chip.explorar === "destaques" ? "inicio" : chip.explorar;
        const r = await engine.list(kind, page); lastRaw = r.raw; works = r.works; pageable = kind === "novas" || kind === "atualizadas" || FULL_LIST_CHIPS.includes(kind);
        if (FULL_LIST_CHIPS.includes(kind)) learn(works);
      }
      if (stale()) return;
      let fresh = works.filter((w) => !rows.some((r) => r.id === w.id));
      await refreshMarks(fresh.map((w) => w.id)); if (stale()) return;
      // Explorar (30/12, pedido do dono): obra que já está no site e em dia não aparece. A busca continua achando tudo.
      if (hidesSent()) { const before = fresh.length; fresh = fresh.filter(worthShowing); hiddenSent += before - fresh.length; }
      rows = rows.concat(fresh);
      $("grid").append(...fresh.map(card));
      $("more").hidden = !pageable || works.length === 0;
      if (!rows.length) empty(tab === "buscar" ? `Nada com "${query}". Tente o título original, em inglês ou o ID da obra.` : hiddenSent ? `As ${hiddenSent.toLocaleString("pt-BR")} obras daqui já estão no site e em dia.${pageable && works.length ? " Toque em Carregar mais para ver outras." : ""}` : "Nenhuma obra encontrada.");
    } catch (e) {
      if (stale()) return;
      if (!rows.length) { empty(e.message); if (e.candidates && e.candidates.length && tab === "explorar" && FORMAT_CHIPS.includes(chip.explorar)) showPick(e.candidates); }
      else toast(e.message);
    }
    finally { if (!stale()) { loading = false; updateMeta(); updateSendAll(); } }
  }
  /** Marca da capa (publicada, na fila, capítulo novo): troca só ela, sem recarregar a imagem. */
  function paintMark(c, w) {
    const s = statusOf(w.id), news = hasNewCaps(w) ? Math.round(lastCap(w) - marks.latest.get(w.id)) : 0, sig = `${s}|${news}`;
    if (c.dataset.sig === sig) return;
    c.dataset.sig = sig;
    const cover = c.querySelector(".cover"), old = cover.querySelector(".mark");
    if (old) old.remove();
    if (news) cover.append(el("span", { className: "mark news", textContent: `+${news.toLocaleString("pt-BR")}`, title: "Tem capítulo novo na MediocreScan" }));
    else if (s !== "new") cover.append(el("span", { className: `mark ${s}`, textContent: s === "ok" ? "✓" : "Fila", title: s === "ok" ? "Publicada no site" : "Na fila do site" }));
  }
  function card(w) {
    const cover = el("div", { className: "cover" }, coverImg(w.cover, w.title));
    const flags = [w.isAi ? "IA" : null, w.isOfficial ? "Oficial" : null, w.isNovel ? "Novel" : null].filter(Boolean);
    if (flags.length) cover.append(el("div", { className: "flags" }, ...flags.map((f) => el("span", { className: "flag", textContent: f }))));
    rememberCover(w.id, w.cover);
    const last = w.chapters.reduce((m, c) => (Number.isFinite(c.numberValue) && c.numberValue > m ? c.numberValue : m), -1);
    const sub = el("p", { className: "sub" }, w.format ? el("span", { textContent: w.format }) : null, last >= 0 ? el("span", { className: "cap", textContent: `Cap. ${last.toLocaleString("pt-BR")}` }) : null);
    const b = el("button", { type: "button", className: "card-work" }, cover, el("p", { className: "name", textContent: w.title }), sub.children.length ? sub : null);
    b.dataset.id = String(w.id);
    b.onclick = () => go(`#/obra/${w.id}`);
    paintMark(b, w);
    return b;
  }
  function renderGroups(lists) {
    loading = false; $("list-meta").textContent = `${lists.length} listas`;
    if (!lists.length) { empty("Nenhuma lista encontrada."); return; }
    lists.forEach((l) => {
      const g = el("section", { className: "group" }, el("h2", { textContent: l.name }), el("p", { className: "muted small", textContent: `${l.works.length} obras${l.description ? ` · ${l.description}` : ""}` }));
      const grid = el("div", { className: "grid" }); l.works.forEach((w) => grid.append(card(w))); g.append(grid);
      $("groups").append(g);
    });
    rows = lists.flatMap((l) => l.works);
    refreshMarks(rows.map((w) => w.id)).then(updateSendAll);
  }
  /** Fila do site: capa, capítulos já no site e botão para tirar da fila (ex.: obra já finalizada). */
  /** Selo da obra na fila: escolhida, no rodízio, enviando agora ou em andamento. */
  function workPill(i) {
    const id = Number(i.id), slots = autoRunning() && autoInfo.wheel ? autoInfo.wheel.slots : [];
    const slot = slots.find((x) => Number(x.id) === id);
    if (slot && slot.focus) return el("span", { className: "pill ok", textContent: "Escolhida: indo agora" });
    if (slot) return el("span", { className: "pill ok", textContent: `No rodízio: ${slot.got}/${slot.total}` });
    if (id === sendingId) return el("span", { className: "pill ok", textContent: "Enviando agora" });
    return i.status === "running" ? el("span", { className: "pill hot", textContent: "Em andamento" }) : null;
  }
  function renderQueue(items, totalAll) {
    loading = false;
    rows = items.map((i) => ({ id: i.id, title: i.title || `Obra ${i.id}`, cover: i.cover }));
    items.forEach((i) => marks.queued.add(i.id));
    if (!items.length) { $("list-meta").textContent = ""; empty("A fila do site está vazia."); updateSendAll(); return; }
    const asked = items.filter((i) => i.priority > 0).length, running = items.filter((i) => i.status === "running").length;
    $("list-meta").textContent = "";
    $("groups").append(el("div", { className: "queue-summary" },
      el("div", {}, el("strong", { textContent: Math.max(items.length, totalAll || 0).toLocaleString("pt-BR") }), el("span", { textContent: "na fila" })),
      el("div", {}, el("strong", { textContent: String(asked) }), el("span", { textContent: "pedidas" })),
      el("div", {}, el("strong", { textContent: String(running) }), el("span", { textContent: "em envio" }))));
    const known = items.reduce((n, i) => n + (i.chapters_remaining > 0 ? i.chapters_remaining : 0), 0), rate = ratePerHour();
    const a = state.auto;
    const order = a.works > 1
      ? `Ordem do automático: ${a.works} obras ao mesmo tempo${a.perWork > 0 ? `, ${a.perWork} capítulos para cada uma por vez` : ""}. Entram primeiro as pedidas por leitores e as obras do site que ganharam capítulos, depois a ordem da fila. "Agora" manda uma obra na frente de tudo.`
      : `Ordem do automático: pedidas por leitores primeiro; depois a obra da vez, até o fim, dividindo o lote com as obras do site que ganharam capítulos. Obra com título que já está no site com outro código sai da fila sozinha.`;
    const more = totalAll > items.length ? ` Mostrando as ${items.length} primeiras de ${totalAll.toLocaleString("pt-BR")}.` : "";
    $("groups").append(el("details", { className: "queue-order" }, el("summary", { textContent: "Como a fila anda" }), el("p", { className: "hint" }, document.createTextNode(order + more + (known ? ` Faltam ${known.toLocaleString("pt-BR")} capítulos nas obras já começadas${rate ? ` (~${Math.max(1, Math.round(known / rate))} h no ritmo atual)` : ""}.` : "")))));
    const clear = el("button", { type: "button", className: "btn ghost small", textContent: "Esvaziar a fila" });
    clear.onclick = async () => {
      if (busy() && !autoRunning()) { toast("Pare o envio antes de mexer na fila."); return; }
      if (!confirm(`Tirar as ${Math.max(items.length, totalAll || 0)} obras da fila? Elas e os capítulos já publicados continuam no site.`)) return;
      try { const r = await engine.queueClear(); items.forEach((i) => marks.queued.delete(i.id)); toast(`${r.removed} obra(s) tiradas da fila.`); checkQueueDot(); openTab("fila"); }
      catch (e) { toast(e.message); }
    };
    const ul = el("ol", { className: "site-rows ranked" });
    items.forEach((i, idx) => {
      rememberCover(i.id, i.cover);
      const facts = el("p", { className: "s facts-inline" },
        el("span", { textContent: `${i.chapters_on_site} no site` }),
        i.chapters_added ? el("span", { textContent: `+${i.chapters_added} já enviados` }) : null,
        i.chapters_remaining > 0 ? el("span", { className: "left", textContent: `faltam ${i.chapters_remaining}` }) : null);
      const info = el("div", { className: "min0" },
        el("p", { className: "t", textContent: i.title || `Obra ${i.id}` }), facts,
        el("div", {}, workPill(i), i.priority > 0 ? el("span", { className: "pill hot", textContent: `Pedida por ${i.priority} leitor${i.priority === 1 ? "" : "es"}` }) : null));
      const open = el("button", { type: "button", className: "site-row queue-open" }, el("span", { className: "pos", textContent: String(idx + 1) }), coverImg(i.cover, i.title), info);
      open.onclick = () => go(`#/obra/${i.id}`);
      const remove = el("button", { type: "button", className: "chip-btn del", textContent: "Tirar", title: "Tirar da fila", ariaLabel: `Tirar ${i.title || `obra ${i.id}`} da fila` });
      remove.onclick = async () => {
        if (busy() && (!autoRunning() || i.id === sendingId)) { toast(autoRunning() ? "Esta obra está sendo enviada agora. Espere terminar." : "Pare o envio antes de mexer na fila."); return; }
        remove.disabled = true;
        try { await engine.queueRemove([i.id]); marks.queued.delete(i.id); toast(`"${i.title || i.id}" saiu da fila.`); checkQueueDot(); openTab("fila"); }
        catch (e) { toast(e.message); remove.disabled = false; }
      };
      const now = el("button", { type: "button", className: "chip-btn now", textContent: "Agora", title: "Enviar agora", ariaLabel: `Enviar ${i.title || `obra ${i.id}`} agora` });
      now.hidden = !NATIVE;
      now.onclick = () => openFocus({ id: Number(i.id), title: i.title || `Obra ${i.id}`, left: Number(i.chapters_remaining) > 0 ? Number(i.chapters_remaining) : 0, list: null });
      ul.append(el("li", { className: "queue-item" }, open, el("div", { className: "q-acts" }, now, remove)));
    });
    $("groups").append(ul, el("div", { className: "queue-tools" }, clear));
    updateSendAll();
  }

  function renderReading(chapters) {
    loading = false; $("list-meta").textContent = `${chapters.length} capítulos lidos`;
    if (!chapters.length) { empty("Nenhuma leitura encontrada."); return; }
    const ul = el("ul", { className: "chapters" });
    chapters.forEach((c) => ul.append(el("li", {}, chapterButton(c, c.workId))));
    $("groups").append(ul);
  }
  function updateMeta() {
    // A fila do site escreve o próprio resumo (renderQueue).
    if (!rows.length || current.tab === "fila" || (current.tab === "explorar" && (chip.explorar === "listas" || chip.explorar === "leitura"))) return;
    if (current.tab === "explorar" && chip.explorar === "bm") {
      const upd = rows.filter(hasNewCaps).length;
      $("list-meta").textContent = `Do Better Mangá · ${rows.length - upd} para enviar${upd ? ` · ${upd} com capítulo novo` : ""}${hiddenSent ? ` · ${hiddenSent} já no Better Anime (escondidas)` : ""}`;
      return;
    }
    if (current.tab === "explorar" && FULL_LIST_CHIPS.includes(chip.explorar)) {
      const upd = rows.filter(hasNewCaps).length;
      $("list-meta").textContent = `Mangás recentes · ${rows.length - upd} para enviar${upd ? ` · ${upd} com capítulo novo` : ""}${hiddenSent ? ` · ${hiddenSent} já no site (escondidas)` : ""}`;
      return;
    }
    if (current.tab === "explorar" && FORMAT_CHIPS.includes(chip.explorar)) {
      const upd = rows.filter(hasNewCaps).length;
      $("list-meta").textContent = `${rows.length - upd} não publicadas · ${upd} com capítulo novo · ${scanned.toLocaleString("pt-BR")} olhadas`;
      return;
    }
    const pub = rows.filter((w) => statusOf(w.id) === "ok").length;
    $("list-meta").textContent = `${rows.length} obras · ${rows.length - pub} para enviar${pub ? ` · ${pub} publicadas` : ""}${hiddenSent ? ` · ${hiddenSent} já no site (escondidas)` : ""}`;
  }

  /* ---------- obra ---------- */
  let work = null, workRaw = null, order = "desc", thumbsMap = {};
  // Capítulos desta obra que já estão no site (por número) e o estado de cada envio individual.
  let siteNums = new Set(), siteSeries = null, capState = {};
  const capQueue = [];
  let chapterJob = null; // obra cujo envio de capítulos soltos está rodando
  async function refreshChapterMarks(id) {
    try {
      const r = await engine.chapterStatus(id);
      if (!work || work.id !== id) return;
      siteNums = new Set((r.numbers || []).map(Number)); siteSeries = r.seriesId || null;
      Object.keys(capState).forEach((k) => { if (capState[k] === "check" || capState[k] === "site") delete capState[k]; });
      renderChapters(); renderSiteStatus();
    } catch (_) { /* marcações são extras */ }
  }
  const onSite = (c) => siteNums.has(Number(c.number));
  async function openWork(id) {
    setView("work", "Obra", true);
    if (!work || work.id !== id) {
      work = null; siteNums = new Set(); siteSeries = null; capState = {}; $("w-title").textContent = "Carregando…"; $("w-chapters").innerHTML = ""; $("w-tags").innerHTML = ""; $("w-badges").innerHTML = "";
      $("w-desc").textContent = ""; $("w-alt").textContent = ""; $("w-facts").innerHTML = ""; $("w-progress").hidden = true; $("w-site").textContent = ""; $("w-cover").removeAttribute("src"); $("w-banner").style.backgroundImage = "";
      try {
        const r = await engine.work(id); work = r.work; workRaw = r.raw;
        if (!work) throw new Error("Formato da obra não reconhecido. Veja o JSON.");
      } catch (e) { $("w-title").textContent = e.message; $("w-publish").disabled = true; return; }
      thumbsMap = {};
      engine.thumbs(id).then((t) => { thumbsMap = t; if (work && work.id === id) renderChapters(); });
    }
    renderWork();
    renderRequestCard();
    await refreshMarks([id]); renderSiteStatus();
    refreshChapterMarks(id);
  }
  function renderWork() {
    const w = work;
    $("page-title").textContent = w.title;
    $("w-title").textContent = w.title;
    if (w.cover) $("w-cover").src = w.cover;
    $("w-banner").style.backgroundImage = w.banner || w.cover ? `url("${w.banner || w.cover}")` : "";
    $("w-alt").textContent = w.altTitles.join(" · ");
    rememberCover(w.id, w.cover);
    const nums = w.chapters.map((c) => c.numberValue).filter(Number.isFinite);
    fillFacts($("w-facts"), [["Formato", w.format || "—"], ["Status", w.status || "—"], ["Capítulos", w.chapters.length.toLocaleString("pt-BR")],
      ["Último", nums.length ? `Cap. ${Math.max(...nums).toLocaleString("pt-BR")}` : "—"], ["ID", w.id]]);
    $("w-badges").innerHTML = "";
    [w.isAi ? "IA" : null, w.isOfficial ? "Oficial" : null, w.isNovel ? "Novel" : null].filter(Boolean).forEach((b) => $("w-badges").append(el("span", { className: "badge hot", textContent: b })));
    $("w-tags").innerHTML = ""; w.tags.forEach((t) => $("w-tags").append(el("span", { textContent: t })));
    $("w-desc").textContent = w.description || ""; $("w-desc").classList.add("clamp4");
    $("w-desc-more").hidden = !w.description || w.description.length < 240; $("w-desc-more").textContent = "Ver mais";
    renderChapters();
  }
  $("w-desc-more").onclick = () => { const open = $("w-desc").classList.toggle("clamp4"); $("w-desc-more").textContent = open ? "Ver mais" : "Ver menos"; };
  $("w-order").onclick = () => { order = order === "desc" ? "asc" : "desc"; $("w-order").textContent = order === "desc" ? "Mais recentes primeiro" : "Mais antigos primeiro"; renderChapters(); };
  $("w-json").onclick = () => openJson(`Obra ${work ? work.id : ""}`, workRaw);
  function sortedChapters() {
    const list = (work ? work.chapters : []).slice().sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
    return order === "desc" ? list.reverse() : list;
  }
  function renderChapters() {
    const ul = $("w-chapters"); ul.innerHTML = "";
    const list = sortedChapters();
    $("w-empty").hidden = list.length > 0;
    list.forEach((c) => ul.append(workChapterRow(c)));
  }
  /** Linha do capítulo na obra: abrir no leitor + botão de envio individual ao lado. */
  function workChapterRow(c) {
    const li = el("li", { className: "cap-row" }, chapterButton(c, work.id));
    const st = onSite(c) ? "site" : capState[c.id] || "new";
    const labels = { site: "No site ✓", queued: "Na vez", sending: "Enviando…", fail: "Tentar de novo", check: "Conferindo…", new: "Enviar" };
    const b = el("button", { type: "button", className: `cap-send ${st}`, textContent: labels[st] || "Enviar" });
    b.setAttribute("aria-label", `${labels[st] || "Enviar"}: capítulo ${c.number}`);
    b.disabled = st === "site" || st === "queued" || st === "sending" || st === "check" || !c.id;
    b.onclick = () => queueChapter(c);
    li.append(b);
    return li;
  }
  function queueChapter(c) {
    if (!work || !c.id || onSite(c)) return;
    if (!hasKey()) { toast("Entre na MediocreScan primeiro (Ajustes)."); return; }
    if (busy() && chapterJob === null) { toast("Espere o envio atual terminar para enviar capítulos soltos."); return; }
    capState[c.id] = "queued"; capQueue.push({ workId: work.id, title: work.title, capId: c.id });
    renderChapters(); pumpChapters();
  }
  /** Envia os capítulos escolhidos, por obra, um lote de cada vez (mesmo ritmo do envio completo). */
  async function pumpChapters() {
    if (busy() || !capQueue.length) return;
    const wid = capQueue[0].workId, title = capQueue[0].title;
    const ids = []; for (let i = capQueue.length - 1; i >= 0; i--) if (capQueue[i].workId === wid) ids.unshift(capQueue.splice(i, 1)[0].capId);
    chapterJob = wid;
    $("sender").hidden = false; $("sender-idle").hidden = true; $("sender-run").hidden = false; $("log").innerHTML = "";
    $("run-work").textContent = title; $("run-queue").textContent = `${ids.length} capítulo(s) escolhido(s)`; setBar(0, ids.length); setStatus("Preparando…");
    await askBattery();
    let viaNative = false;
    if (NATIVE) {
      const finished = new Promise((res) => nativeWaiters.push(res));
      if (await startNative({ type: "chapters", workId: wid, title, capIds: ids })) { viaNative = true; await finished; }
      else nativeWaiters = nativeWaiters.filter((f) => f !== finished);
    }
    if (!viaNative) {
      await keepAwake(true);
      markRun(`${title}: ${ids.length} capítulo(s) escolhido(s)`);
      await native.start(title, `${ids.length} capítulo(s) escolhido(s)`);
      await engine.sendChapters(wid, ids, title);
      keepAwake(false); native.stop();
    }
    chapterJob = null;
    if (work && work.id === wid) await refreshChapterMarks(wid);
    if (capQueue.length) pumpChapters();
  }
  function chapterButton(c, workId) {
    const thumb = thumbsMap[String(c.id)] || thumbsMap[`n${c.number}`];
    const num = el("span", { className: "cap-num" }, thumb ? el("img", { src: thumb, alt: "", loading: "lazy" }) : document.createTextNode(c.number || "?"));
    const sub = [c.title && c.title !== c.number ? c.title : null, c.isAi ? "IA" : null, c.pages ? `${c.pages} páginas` : null, c.date ? new Date(c.date).toLocaleDateString("pt-BR") : null].filter(Boolean).join(" · ");
    const b = el("button", { type: "button" }, num, el("div", { className: "min0" }, el("p", { className: "cap-title", textContent: `Capítulo ${c.number || "?"}` }), sub ? el("p", { className: "cap-sub", textContent: sub }) : null), el("span", { className: "muted", textContent: "›" }));
    b.onclick = () => c.id && go(`#/cap/${c.id}${workId ? `/${workId}` : ""}`);
    return b;
  }
  function renderSiteStatus() {
    if (!work) return;
    const s = statusOf(work.id), b = $("w-publish");
    // Com o automático ligado, o botão põe a obra na fila e ele envia logo depois da atual.
    b.disabled = busy() && !autoRunning();
    // Com o automático ligado: "Enviar agora" escolhe esta obra (e quantos capítulos) para ir na frente de tudo.
    const chosen = autoInfo.focus && autoInfo.focus.id === Number(work.id);
    b.textContent = autoRunning() ? (chosen ? "Indo agora, na frente" : "Enviar agora") : s === "ok" ? "Enviar o que falta" : s === "queue" ? "Continuar envio" : "Publicar no site";
    if (autoRunning() && chosen) b.disabled = true;
    $("w-manage").hidden = s === "new";
    const total = work.chapters.length, have = work.chapters.filter(onSite).length;
    const fresh = s === "new" && !have, pct = total ? Math.round((have / total) * 100) : 0;
    $("w-progress").hidden = fresh || !total;
    $("w-site-num").textContent = `${have.toLocaleString("pt-BR")} de ${total.toLocaleString("pt-BR")} capítulos no site`;
    $("w-site-pct").textContent = `${pct}%`;
    $("w-site-bar").firstElementChild.style.width = `${pct}%`; $("w-site-bar").setAttribute("aria-valuenow", String(pct));
    $("w-site").textContent = fresh
      ? "Esta obra ainda não está no Better Anime. Publique tudo ou envie capítulos soltos pelo botão de cada um."
      : have < total ? `Faltam ${total - have}. Os que já estão no site não são enviados de novo.` : "Está em dia com a MediocreScan.";
  }
  $("w-publish").onclick = () => {
    if (!work) return;
    if (autoRunning()) {
      const total = work.chapters.length, have = work.chapters.filter(onSite).length;
      openFocus({ id: Number(work.id), title: work.name || work.title || `Obra ${work.id}`, left: Math.max(0, total - have), list: [work] });
    } else startRun([work]);
  };

  /* ---------- Enviar agora: uma obra escolhida na frente de tudo ---------- */
  let focusTarget = null, focusChoice = 0;
  function openFocus(t) {
    focusTarget = t; focusChoice = 0;
    $("fd-name").textContent = t.title;
    $("fd-num").value = "";
    renderFocusChoice();
    const d = $("focus-dialog");
    if (typeof d.showModal === "function") d.showModal(); else d.setAttribute("open", "");
  }
  function closeFocus() { const d = $("focus-dialog"); if (typeof d.close === "function") d.close(); else d.removeAttribute("open"); }
  function renderFocusChoice() {
    const typed = Math.round(Number($("fd-num").value));
    const n = $("fd-num").value !== "" && typed > 0 ? Math.min(5000, typed) : focusChoice;
    document.querySelectorAll("#fd-chips [data-ch]").forEach((b) => b.setAttribute("aria-checked", String($("fd-num").value === "" && Number(b.dataset.ch) === focusChoice)));
    const left = focusTarget && focusTarget.left > 0 ? focusTarget.left : 0;
    const lote = state.speed === "safe" ? 5 : state.cycle.batch, take = n > 0 ? (left ? Math.min(n, left) : n) : left;
    $("fd-hint").textContent = (left ? `Faltam ${plural(left, "capítulo", "capítulos")} no site. ` : "")
      + (take ? `Vão ${plural(take, "capítulo", "capítulos")}, ${lote} por lote: uns ${Math.max(1, Math.round((Math.ceil(take / lote) * cycleSeconds({ batch: lote, batches: 1, gap: 0, pause: state.speed === "safe" ? 0 : state.cycle.pause })) / 60))} min.` : "Vão todos os que faltam.");
    $("fd-go").textContent = n > 0 ? `Enviar ${n}` : "Enviar todos";
    return n;
  }
  document.querySelectorAll("#fd-chips [data-ch]").forEach((b) => { b.onclick = () => { focusChoice = Number(b.dataset.ch) || 0; $("fd-num").value = ""; renderFocusChoice(); }; });
  $("fd-num").oninput = () => renderFocusChoice();
  $("fd-cancel").onclick = () => closeFocus();
  $("fd-queue").onclick = () => { const t = focusTarget; closeFocus(); if (t && t.list) addToQueue(t.list); };
  $("fd-go").onclick = async () => {
    const t = focusTarget, n = renderFocusChoice();
    if (!t) return;
    closeFocus();
    const want = { id: t.id, title: t.title, chapters: n };
    if (autoRunning()) {
      let ok = false;
      try { const r = await Native.focusJob(want); ok = Boolean(r && r.ok); } catch (_) { ok = false; }
      if (ok) {
        autoInfo.focus = { id: t.id, name: t.title, chapters: n };
        toast(`${t.title} vai na frente${n ? ` com ${n} capítulos` : ""}. Começa depois do lote atual.`);
        renderAuto(); if (work && Number(work.id) === t.id) renderSiteStatus();
        return;
      }
    }
    if (busy()) { toast("Espere o envio atual terminar."); return; }
    // Automático desligado: liga já com a obra escolhida na frente.
    await startAuto(false, want);
  };
  $("w-manage").onclick = async () => {
    if (!work) return;
    try { const r = await engine.siteList("todas", "", 1, work.id); const it = (r.items || [])[0]; if (it) go(`#/gerir/${it.id}`); else toast("Obra ainda não encontrada no site."); }
    catch (e) { toast(e.message); }
  };

  /* ---------- pedidos dos leitores ---------- */
  // Grupo = leitores que pediram a mesma obra. O admin escolhe a obra da MediocreScan; ela entra na fila
  // com prioridade e os leitores são avisados quando for publicada (o site cuida disso).
  let reqGroups = [], pickGroup = null, reqLoading = false;
  const titleKey = (v) => String(v || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const readers = (n) => `${n} leitor${n === 1 ? "" : "es"}`;
  async function loadRequests() {
    const r = await engine.requests();
    reqGroups = r.groups || [];
    setRequestBadge(reqGroups.filter((g) => !g.mediocreId).reduce((n, g) => n + g.count, 0));
    return reqGroups;
  }
  async function openRequests() {
    pickGroup = null;
    setView("requests", "Pedidos dos leitores", true);
    $("req-list").innerHTML = ""; $("req-empty").hidden = true; $("req-meta").textContent = "Carregando…";
    if (reqLoading) return;
    reqLoading = true;
    try {
      const groups = await loadRequests();
      const open = groups.filter((g) => !g.mediocreId).length;
      $("req-meta").textContent = groups.length ? `${groups.length} obra(s) pedida(s) · ${open} esperando você escolher · mais pedidas primeiro` : "";
      if (!groups.length) { const e = $("req-empty"); e.textContent = "Nenhum pedido esperando. Quando um leitor pedir uma obra, ela aparece aqui."; e.hidden = false; }
      groups.forEach((g) => $("req-list").append(el("li", {}, requestCard(g, true))));
    } catch (e) { $("req-meta").textContent = ""; const x = $("req-empty"); x.textContent = e.message; x.hidden = false; }
    finally { reqLoading = false; }
  }
  function requestInfo(g) {
    const when = fmtDate(g.first);
    const state = g.queue === "running" ? "Enviando agora" : g.queue === "waiting" ? "Na fila com prioridade" : g.mediocreId ? "Obra escolhida (fora da fila)" : "Esperando você escolher a obra";
    const last = g.last && g.last !== g.first ? fmtDate(g.last) : null;
    const head = el("div", { className: "req-head" },
      el("div", { className: "req-count", ariaLabel: readers(g.count) }, el("strong", { textContent: String(g.count) }), el("span", { textContent: g.count === 1 ? "leitor" : "leitores" })),
      el("div", { className: "min0" },
        el("h2", { textContent: g.title }),
        el("p", { className: "s", textContent: last ? `Pedida de ${when} a ${last}` : `Pedida em ${when}` }),
        el("div", {}, ...g.kinds.map((k) => el("span", { className: "pill", textContent: k })),
          el("span", { className: `pill ${g.queue === "running" ? "ok" : g.mediocreId ? "hot" : "draft"}`, textContent: state }),
          g.mediocreId ? el("span", { className: "pill", textContent: `ID ${g.mediocreId}` }) : null)));
    return [head, ...g.notes.map((n) => el("p", { className: "balloon", textContent: n }))];
  }
  function requestCard(g, actions) {
    const card = el("div", { className: "card req-card" }, ...requestInfo(g));
    if (!actions) return card;
    const pick = el("button", { type: "button", className: `btn small ${g.mediocreId ? "ghost" : "primary"}`, textContent: g.mediocreId ? "Trocar obra" : "Procurar na MediocreScan" });
    pick.onclick = () => go(`#/pedido/${encodeURIComponent(g.key)}`);
    const row = el("div", { className: "row" }, pick);
    if (g.mediocreId) {
      const open = el("button", { type: "button", className: "btn small ghost", textContent: "Ver obra" });
      open.onclick = () => go(`#/obra/${g.mediocreId}`);
      row.append(open);
      if (!g.queue) {
        const send = el("button", { type: "button", className: "btn small primary", textContent: "Pôr na fila de novo" });
        send.onclick = () => linkRequest(g, { id: g.mediocreId, title: g.title });
        row.append(send);
      }
    }
    card.append(row);
    return card;
  }
  async function openPick(key) {
    setView("pick", "Atender pedido", true);
    $("pick-list").innerHTML = ""; $("pick-empty").hidden = true; $("pick-meta").textContent = ""; $("pick-head").innerHTML = "";
    let g = reqGroups.find((x) => x.key === key);
    if (!g) { try { await loadRequests(); g = reqGroups.find((x) => x.key === key); } catch (e) { $("pick-meta").textContent = e.message; return; } }
    if (!g) { $("pick-meta").textContent = "Este pedido já foi atendido."; return; }
    pickGroup = g;
    $("pick-head").append(...requestInfo(g));
    $("pick-search").value = g.title.slice(0, 80);
    await loadCatalog();
    if (pickGroup !== g) return;
    // Já vi essa obra: mostra na hora, sem gastar pedido. "Buscar" procura na MediocreScan.
    const near = Busca.find(catalog.items, g.title, 12), same = near.filter((it) => it.key === titleKey(g.title));
    if (same.length) await showPicks(g, near.map(catalogWork), "Obras já vistas pelo app. Toque em Buscar para procurar na MediocreScan.");
    else searchPick(g.title);
  }
  $("form-pick").onsubmit = (e) => { e.preventDefault(); const q = $("pick-search").value.trim(); if (q) searchPick(q); };
  $("pick-reject").onclick = async () => {
    const g = pickGroup; if (!g) return;
    const note = prompt(`Recusar ${g.count === 1 ? "o pedido" : `os ${g.count} pedidos`} de "${g.title}"? Escreva o motivo que os leitores vão ver:`, "Não encontramos esta obra para adicionar.");
    if (note === null) return;
    try { const r = await engine.requestReject(g.ids, note.trim()); toast(`${r.rejected} pedido(s) recusado(s).`); pickGroup = null; checkQueueDot(); go("#/pedidos"); }
    catch (e) { toast(e.message); }
  };
  async function searchPick(text) {
    if (!hasKey()) { $("pick-meta").textContent = "Entre na MediocreScan (Ajustes) para procurar a obra."; $("token-card").hidden = false; return; }
    const g = pickGroup; if (!g) return;
    $("pick-list").innerHTML = ""; $("pick-empty").hidden = true; $("pick-meta").textContent = "Procurando na MediocreScan…";
    try {
      let r = await engine.search(text, 1);
      const word = (r.works || []).length ? null : Busca.mainWord(text);
      if (word) r = await engine.search(word, 1);
      learn(r.works || []);
      const near = Busca.find(catalog.items, text, 6).map(catalogWork).filter((w) => !(r.works || []).some((x) => x.id === w.id));
      if (pickGroup !== g) return;
      await showPicks(g, Busca.rank((r.works || []).concat(near), g.title, (w) => w.title), "Toque na capa para conferir a obra.");
    } catch (e) { $("pick-meta").textContent = ""; const x = $("pick-empty"); x.textContent = e.message; x.hidden = false; }
  }
  async function showPicks(g, works, hint) {
    const want = titleKey(g.title);
    $("pick-list").innerHTML = ""; $("pick-empty").hidden = true;
    {
      await refreshMarks(works.map((w) => w.id));
      if (pickGroup !== g) return;
      const same = works.filter((w) => titleKey(w.title) === want).length;
      $("pick-meta").textContent = works.length ? `${works.length} resultado(s)${same ? ` · ${same} com o mesmo nome do pedido` : ""}. ${hint}` : "";
      if (!works.length) { const e = $("pick-empty"); e.textContent = "Nada encontrado. Tente outro nome (título original ou em inglês) ou o ID da obra."; e.hidden = false; }
      works.forEach((w) => {
        const st = statusOf(w.id);
        const info = el("div", { className: "min0" }, el("p", { className: "t", textContent: w.title }),
          el("p", { className: "s", textContent: `ID ${w.id}` }),
          el("div", {}, titleKey(w.title) === want ? el("span", { className: "pill ok", textContent: "Mesmo nome" }) : null,
            st === "ok" ? el("span", { className: "pill ok", textContent: "Já no site" }) : st === "queue" ? el("span", { className: "pill hot", textContent: "Na fila" }) : null));
        const open = el("button", { type: "button", className: "site-row" }, w.cover ? el("img", { src: w.cover, alt: "", loading: "lazy" }) : el("div", { className: "ph" }), info);
        open.onclick = () => go(`#/obra/${w.id}`);
        const choose = el("button", { type: "button", className: "btn small primary", textContent: "Escolher" });
        choose.onclick = () => linkRequest(g, w);
        $("pick-list").append(el("li", { className: "pick-item" }, open, choose));
      });
    }
  }
  /** Obra aberta durante a escolha de um pedido: botão para usar esta obra. */
  function renderRequestCard() {
    const box = $("w-request"), g = pickGroup;
    box.hidden = !g || !work; box.innerHTML = "";
    if (!g || !work) return;
    const use = el("button", { type: "button", className: "btn primary small", textContent: "Usar esta obra" });
    use.onclick = () => linkRequest(g, work);
    box.append(el("p", {}, el("strong", { textContent: `Pedido: ${g.title}` }), document.createTextNode(` · ${readers(g.count)}`)), el("div", { className: "row" }, use));
  }
  async function linkRequest(g, w) {
    const title = w.title || w.name || `Obra ${w.id}`;
    if (!confirm(`Atender ${g.count === 1 ? "o pedido" : `os ${g.count} pedidos`} de "${g.title}" com "${title}" (ID ${w.id})?`)) return;
    try {
      const r = await engine.requestLink(g.ids, w.id, title);
      pickGroup = null;
      if (r.fulfilled) { toast(`"${title}" já está no site: ${readers(r.fulfilled)} avisado(s).`); checkQueueDot(); go("#/pedidos"); return; }
      marks.queued.add(w.id); checkQueueDot();
      const where = r.position ? `${r.position}º lugar` : "na frente";
      if (!busy() && confirm(`"${title}" entrou na fila do site em ${where}. Enviar agora? Os leitores são avisados assim que os primeiros capítulos chegarem.`)) { go("#/pedidos"); startRun([{ id: w.id, title }]); return; }
      toast(busy() ? `Na fila em ${where}: vai primeiro no próximo envio da fila.` : `Na fila em ${where}.`);
      go("#/pedidos");
    } catch (e) { toast(e.message); }
  }

  /* ---------- leitor ---------- */
  let chapterRaw = null, readerWork = null;
  async function openChapter(capId, workId) {
    setView("reader", "Capítulo", true);
    $("r-blocks").innerHTML = ""; $("r-empty").hidden = true; $("r-info").textContent = "Carregando…";
    $("r-font-minus").hidden = $("r-font-plus").hidden = true;
    if (workId && (!work || work.id !== workId)) { try { const r = await engine.work(workId); work = r.work; workRaw = r.raw; } catch (_) { /* navegação entre capítulos fica indisponível */ } }
    readerWork = work && (!workId || work.id === workId) ? work : null;
    try {
      const r = await engine.chapter(capId); chapterRaw = { capitulo: r.raw, conteudo: r.contentRaw };
      const c = r.chapter || {};
      $("page-title").textContent = `Capítulo ${c.number || ""}`.trim();
      const images = r.blocks.filter((b) => b.type === "image").length, texts = r.blocks.filter((b) => b.type === "text").length;
      $("r-info").textContent = [readerWork ? readerWork.title : null, images ? `${images} páginas` : null, texts ? "texto" : null].filter(Boolean).join(" · ");
      if (!r.blocks.length) { const e = $("r-empty"); e.textContent = "Conteúdo do capítulo não encontrado. Veja o JSON."; e.hidden = false; }
      $("r-font-minus").hidden = $("r-font-plus").hidden = texts === 0;
      r.blocks.forEach((b) => $("r-blocks").append(block(b)));
      applyFont();
      setupNav(capId);
    } catch (e) { $("r-info").textContent = ""; const x = $("r-empty"); x.textContent = e.message; x.hidden = false; setupNav(capId); }
  }
  function block(b) {
    if (b.type === "text") return el("p", { className: "text", textContent: b.text });
    if (b.type === "image") {
      const img = el("img", { src: b.url, alt: b.page ? `Página ${b.page}` : "Página", loading: "lazy", decoding: "async" });
      img.onerror = () => {
        const box = el("div", { className: "img-error" }, el("p", { textContent: "Não foi possível carregar esta página." }));
        const retry = el("button", { type: "button", className: "btn small", textContent: "Tentar de novo" });
        retry.onclick = () => { const n = block(b); box.replaceWith(n); };
        box.append(retry); img.replaceWith(box);
      };
      return img;
    }
    return el("div", { className: "unknown", textContent: "Bloco não reconhecido. Veja o JSON do capítulo." });
  }
  function applyFont() { document.querySelectorAll(".blocks .text").forEach((p) => { p.style.fontSize = `${state.font}px`; }); }
  $("r-font-minus").onclick = () => { state.font = Math.max(13, state.font - 1); save(); applyFont(); };
  $("r-font-plus").onclick = () => { state.font = Math.min(28, state.font + 1); save(); applyFont(); };
  $("r-json").onclick = () => openJson("Capítulo", chapterRaw);
  function setupNav(capId) {
    const list = readerWork ? readerWork.chapters.slice().sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0)) : [];
    const i = list.findIndex((c) => c.id === capId);
    const prev = i > 0 ? list[i - 1] : null, next = i >= 0 && i < list.length - 1 ? list[i + 1] : null;
    const wid = readerWork ? `/${readerWork.id}` : "";
    $("r-prev").disabled = !prev; $("r-next").disabled = !next;
    $("r-prev").onclick = () => prev && go(`#/cap/${prev.id}${wid}`);
    $("r-next").onclick = () => next && go(`#/cap/${next.id}${wid}`);
    $("r-next").textContent = next ? `Capítulo ${next.number}` : "Último capítulo";
  }

  /* ---------- obras no site ---------- */
  const SITE_CHIPS = [["todas", "Todas"], ["publicadas", "Publicadas"], ["rascunhos", "Rascunhos"], ["mediocre", "Da MediocreScan"]];
  let siteFilter = "todas", siteQuery = "", sitePage = 1, siteLoading = false;
  const fmtDate = (v) => { try { return new Date(v).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }); } catch (_) { return ""; } };
  function openSiteTab() {
    current = { tab: "site" }; rows = []; pickGroup = null;
    setView("site", "No site", false);
    navCurrent("site");
    $("site-chips").innerHTML = "";
    SITE_CHIPS.forEach(([k, label]) => {
      const b = el("button", { type: "button", textContent: label }); b.setAttribute("role", "tab"); b.setAttribute("aria-selected", String(siteFilter === k));
      b.onclick = () => { siteFilter = k; openSiteTab(); }; $("site-chips").append(b);
    });
    $("site-search").value = siteQuery;
    $("site-list").innerHTML = ""; sitePage = 1; loadSite();
  }
  let siteTimer = 0, siteSeq = 0;
  const siteLocal = (text, max) => Busca.find(catalog.items.filter((it) => it.site), text, max)
    .map((it) => ({ id: it.site, title: it.title, cover_url: catalogWork(it).cover, chapter_count: it.count, kind: it.format, published: Boolean(it.published), source_mediocre_id: it.id }));
  /** Enquanto digita: acha na hora entre as obras do site que o celular conhece; Buscar pergunta ao site (todas, com leituras e nota). */
  $("site-search").addEventListener("input", () => {
    clearTimeout(siteTimer);
    siteTimer = setTimeout(async () => {
      const q = $("site-search").value.trim(), my = ++siteSeq;
      siteQuery = q; siteLoading = false;
      if (!q) { $("site-list").innerHTML = ""; sitePage = 1; loadSite(); return; }
      await loadCatalog(); if (my !== siteSeq) return;
      const found = siteLocal(q, 40);
      if (!found.length) { $("site-list").innerHTML = ""; sitePage = 1; loadSite(); return; }
      $("site-list").replaceChildren(...found.map((w) => el("li", {}, siteRow(w))));
      $("site-empty").hidden = true; $("site-more").hidden = true;
      $("site-meta").textContent = `${plural(found.length, "obra parecida", "obras parecidas")}. "Buscar" mostra todas, com leituras e nota.`;
    }, 200);
  });
  $("form-site-search").onsubmit = (e) => { e.preventDefault(); clearTimeout(siteTimer); siteSeq++; siteLoading = false; siteQuery = $("site-search").value.trim(); $("site-list").innerHTML = ""; sitePage = 1; loadSite(); };
  $("site-more").onclick = () => { sitePage++; loadSite(); };
  async function loadSite() {
    if (siteLoading) return;
    const my = ++siteSeq;
    siteLoading = true; $("site-more").hidden = true; $("site-empty").hidden = true; $("site-meta").textContent = "Carregando…";
    try {
      const r = await engine.siteList(siteFilter, siteQuery, sitePage); if (my !== siteSeq) return;
      (r.items || []).forEach((w) => $("site-list").append(el("li", {}, siteRow(w))));
      const shown = $("site-list").children.length;
      $("site-meta").textContent = `${r.total} obra(s) no site${siteQuery ? ` com "${siteQuery}"` : ""} · mostrando ${shown}`;
      $("site-more").hidden = shown >= r.total;
      // O site compara letra por letra; se não achou, mostra as parecidas (acento ou digitação).
      if (!shown && siteQuery) {
        await loadCatalog(); if (my !== siteSeq) return;
        const near = siteLocal(siteQuery, 20);
        if (near.length) { $("site-list").replaceChildren(...near.map((w) => el("li", {}, siteRow(w)))); $("site-meta").textContent = `Nenhuma com "${siteQuery}" escrito assim. Parecidas:`; return; }
      }
      if (!shown) { const e = $("site-empty"); e.textContent = siteQuery ? "Nenhuma obra do site com esse título." : "Nenhuma obra aqui ainda."; e.hidden = false; }
    } catch (e) { $("site-meta").textContent = ""; const x = $("site-empty"); x.textContent = e.message; x.hidden = false; }
    finally { if (my === siteSeq) siteLoading = false; }
  }
  function siteRow(w) {
    const pills = [
      el("span", { className: `pill ${w.published ? "ok" : "draft"}`, textContent: w.published ? "Publicada" : "Rascunho" }),
      w.pinned ? el("span", { className: "pill hot", textContent: "Fixada" }) : null,
      w.in_slider ? el("span", { className: "pill hot", textContent: "Destaque" }) : null,
    ];
    if (w.source_mediocre_id) rememberCover(w.source_mediocre_id, w.cover_url);
    const rating = Number(w.rating);
    const info = el("div", { className: "min0" },
      el("p", { className: "t", textContent: w.title }),
      el("p", { className: "s facts-inline" },
        el("span", { textContent: `${Number(w.chapter_count || 0).toLocaleString("pt-BR")} cap.` }),
        w.views ? el("span", { textContent: `${compact(w.views)} leituras` }) : null,
        rating > 0 ? el("span", { textContent: `nota ${rating.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}` }) : null,
        w.kind ? el("span", { textContent: w.kind }) : null),
      w.updated_at ? el("p", { className: "s", textContent: `Atualizada ${fmtDate(w.updated_at)}` }) : null,
      el("div", {}, ...pills));
    const b = el("button", { type: "button", className: "site-row" }, coverImg(w.cover_url, w.title), info, el("span", { className: "chev", textContent: "›", ariaHidden: "true" }));
    b.onclick = () => go(`#/gerir/${w.id}`);
    return b;
  }

  let managed = null;
  async function openManage(seriesId) {
    setView("manage", "Gerenciar obra", true);
    $("m-title").textContent = "Carregando…"; $("m-facts").innerHTML = ""; $("m-origin").textContent = ""; $("m-chapters").innerHTML = ""; $("m-cover").removeAttribute("src");
    try { const r = await engine.siteWork(seriesId); managed = r; renderManage(); }
    catch (e) { $("m-title").textContent = e.message; }
  }
  function renderManage() {
    const w = managed.work, chapters = managed.chapters || [];
    $("page-title").textContent = w.title; $("m-title").textContent = w.title;
    if (w.cover_url) $("m-cover").src = w.cover_url;
    const hidden = chapters.filter((c) => !c.published).length, rating = Number(w.rating);
    fillFacts($("m-facts"), [["Leituras", compact(w.views ?? 0)], ["Nota", rating > 0 ? rating.toLocaleString("pt-BR", { maximumFractionDigits: 1 }) : "—"],
      ["Capítulos", hidden ? `${chapters.length} (${hidden} ocultos)` : chapters.length], ["Formato", w.kind || "—"], ["Atualizada", fmtDate(w.updated_at)]]);
    $("m-origin").textContent = w.source_mediocre_id ? `Vinculada à MediocreScan, obra ${w.source_mediocre_id}` : "Obra criada no site (sem vínculo com a MediocreScan).";
    $("m-open").href = `${(state.site || DEFAULT_SITE).replace(/\/+$/, "")}/obra/${encodeURIComponent(w.slug)}`;
    $("m-mediocre").hidden = !w.source_mediocre_id; $("m-sync").hidden = !w.source_mediocre_id || busy();
    document.querySelectorAll("#view-manage .switch").forEach((sw) => { sw.setAttribute("aria-checked", String(Boolean(w[sw.dataset.field]))); sw.disabled = false; });
    const st = $("m-status"); if (![...st.options].some((o) => o.value === w.status)) st.append(el("option", { textContent: w.status })); st.value = w.status;
    $("m-count").textContent = hidden ? `${chapters.length}, ${hidden} ocultos` : `${chapters.length}`;
    $("m-empty").hidden = chapters.length > 0;
    const ul = $("m-chapters"); ul.innerHTML = "";
    chapters.forEach((c) => {
      const li = el("li", { className: c.published ? "" : "hidden-cap" });
      const vis = el("button", { type: "button", className: "chip-btn", textContent: c.published ? "Ocultar" : "Mostrar" });
      vis.onclick = async () => {
        vis.disabled = true;
        try { await engine.chapterUpdate(c.id, !c.published); c.published = !c.published; renderManage(); toast(c.published ? "Capítulo visível." : "Capítulo oculto."); }
        catch (e) { toast(e.message); vis.disabled = false; }
      };
      const del = el("button", { type: "button", className: "chip-btn del", textContent: "Excluir" });
      del.onclick = async () => {
        if (!confirm(`Excluir o capítulo ${c.number} do site? Não dá para desfazer.`)) return;
        del.disabled = true;
        try { await engine.chapterDelete(c.id); managed.chapters = managed.chapters.filter((x) => x.id !== c.id); renderManage(); toast("Capítulo excluído."); }
        catch (e) { toast(e.message); del.disabled = false; }
      };
      li.append(el("span", { className: "cap-num", textContent: String(c.number) }),
        el("div", { className: "min0" }, el("p", { className: "cap-title", textContent: `Capítulo ${c.number}` }), el("p", { className: "cap-sub", textContent: [c.title, fmtDate(c.created_at), c.published ? null : "oculto"].filter(Boolean).join(" · ") })),
        vis, del);
      ul.append(li);
    });
  }
  document.querySelectorAll("#view-manage .switch").forEach((sw) => {
    sw.onclick = async () => {
      if (!managed) return;
      const field = sw.dataset.field, value = sw.getAttribute("aria-checked") !== "true";
      sw.disabled = true; sw.setAttribute("aria-checked", String(value));
      try { const r = await engine.siteUpdate(managed.work.id, { [field]: value }); managed.work = Object.assign(managed.work, r.work); renderManage(); toast("Salvo."); }
      catch (e) { sw.setAttribute("aria-checked", String(!value)); sw.disabled = false; toast(e.message); }
    };
  });
  $("m-status").onchange = async () => {
    if (!managed) return;
    try { const r = await engine.siteUpdate(managed.work.id, { status: $("m-status").value }); managed.work = Object.assign(managed.work, r.work); renderManage(); toast("Status salvo."); }
    catch (e) { toast(e.message); renderManage(); }
  };
  $("m-mediocre").onclick = () => managed && go(`#/obra/${managed.work.source_mediocre_id}`);
  $("m-sync").onclick = () => { if (managed && managed.work.source_mediocre_id) startRun([{ id: managed.work.source_mediocre_id, title: managed.work.title }]); };
  $("m-delete").onclick = async () => {
    if (!managed) return;
    const typed = prompt(`Para excluir "${managed.work.title}" e todos os capítulos do site, digite EXCLUIR:`);
    if (typed === null) return;
    if (typed.trim().toUpperCase() !== "EXCLUIR") { toast("Exclusão cancelada: o texto não confere."); return; }
    try { await engine.siteDelete(managed.work.id); toast("Obra excluída do site."); managed = null; go("#/site"); }
    catch (e) { toast(e.message); }
  };

  /* ---------- envio ---------- */
  const pendingRows = () => (current.tab && $("view-list").hidden === false ? rows.filter((w) => statusOf(w.id) !== "ok") : []);
  function updateSendAll() {
    const n = pendingRows().length, b = $("send-all");
    b.hidden = busy() || n === 0;
    b.textContent = current.tab === "fila" ? `Continuar fila do site (${n})` : `Enviar não enviadas desta lista (${n})`;
    $("sender").hidden = !busy() && b.hidden;
  }
  $("send-all").onclick = () => {
    const list = pendingRows(); if (!list.length) return;
    if (!confirm(`Enviar ${list.length} obra(s), uma de cada vez? Cada obra vai até o último capítulo antes da próxima. Pode minimizar o app: o envio continua e aparece na notificação.`)) return;
    startRun(list);
  };
  let queueLeft = 0, countdown = null, fetchNote = "", sendingId = null;
  async function startRun(list) {
    if (!hasKey()) { toast("Entre na MediocreScan primeiro (Ajustes)."); $("token-card").hidden = false; return; }
    if (busy()) return addToQueue(list);
    queueLeft = list.length;
    $("sender").hidden = false; $("sender-idle").hidden = true; $("sender-run").hidden = false; $("log").innerHTML = "";
    setStatus("Colocando na fila do site…");
    try {
      const fresh = list.filter((w) => statusOf(w.id) === "new");
      if (fresh.length) { await engine.enqueue(fresh); fresh.forEach((w) => marks.queued.add(w.id)); }
    } catch (e) { log(`Fila: ${e.message}`); }
    repaint();
    await askBattery();
    log(`Envio iniciado: ${list.length} obra(s).`);
    if (NATIVE) {
      setStatus("Iniciando o envio em segundo plano…");
      const job = { type: "works", works: list.map((w) => ({ id: w.id, title: w.name || w.title || null })), index: 0 };
      if (await startNative(job)) { repaint(); return; }
    }
    await keepAwake(true);
    markRun(`${list.length} obra(s): ${list.map((w) => w.name || w.title || w.id).slice(0, 3).join(", ")}`);
    await native.start("Enviando obras", `${list.length} obra(s) na vez`);
    await engine.run(list);
    keepAwake(false);
    native.stop();
  }
  /**
   * Com um envio rodando, as obras escolhidas entram na fila do site. No modo automático elas são
   * enviadas logo depois da obra atual (o app acorda o automático se ele estiver esperando).
   */
  async function addToQueue(list) {
    const auto = autoRunning();
    const items = list.filter((w) => w && w.id && (auto || statusOf(w.id) === "new"));
    if (!items.length) { toast("Espere o envio atual terminar."); return; }
    try {
      const r = await engine.enqueue(items);
      items.forEach((w) => marks.queued.add(w.id)); repaint(); checkQueueDot();
      if (auto && NATIVE && typeof Native.wakeJob === "function") Native.wakeJob().catch(() => {});
      const n = r && typeof r.added === "number" ? r.added : items.length;
      toast(auto ? `${n || items.length} obra(s) na fila: o automático envia em seguida.` : `${n} obra(s) na fila do site: vão no próximo envio da fila.`);
    } catch (e) { toast(e.message); }
  }
  // No automático a barra é só um resumo: tocar nela abre o Painel (é lá que ele desliga).
  $("sender-run").addEventListener("click", (e) => { if (autoRunning() && !e.target.closest("button, summary")) go("#/painel"); });
  $("stop").onclick = () => {
    if (autoRunning()) { state.auto.on = false; save(); }
    if (nativeRunning && NATIVE) Native.stopJob().catch(() => {}); else engine.stop();
    setStatus("Parando depois do passo atual…");
  };
  function repaint() {
    if (managed && !$("view-manage").hidden) $("m-sync").hidden = !managed.work.source_mediocre_id || busy();
    const byId = new Map(rows.map((r) => [r.id, r]));
    document.querySelectorAll(".card-work").forEach((c) => { const w = byId.get(Number(c.dataset.id)); if (w && w.chapters) paintMark(c, w); });
    renderSiteStatus(); updateMeta(); updateSendAll();
  }
  function setStatus(text, warn) {
    const e = $("run-status"); e.textContent = text; e.classList.toggle("pause", Boolean(warn));
    if (autoRunning()) { const a = $("auto-text"); a.textContent = text; a.classList.toggle("pause", Boolean(warn)); }
  }
  function setBar(done, total) {
    const pct = total ? (done > 0 ? Math.max(2, Math.round((done / total) * 100)) : 0) : 0;
    [$("run-bar"), $("auto-bar")].forEach((b) => { b.firstElementChild.style.width = `${pct}%`; b.setAttribute("aria-valuenow", String(pct)); });
    $("auto-bar").hidden = !autoRunning() || !total;
  }
  /* Histórico guardado no celular: sobrevive se o app fechar, para sabermos por que o envio parou. */
  const LOG_KEY = "bm-estudio-log";
  function saveLog(line) {
    const all = logLines(); all.unshift(line); if (all.length > 300) all.length = 300;
    logDirty = true; flushSoon();
  }
  // Ao reabrir o app chegam centenas de eventos: guarda tudo de uma vez, em vez de regravar o histórico a cada linha.
  let logMemo = null, logDirty = false, seqDirty = false, flushTimer = null;
  function logLines() { if (!logMemo) { try { logMemo = JSON.parse(localStorage.getItem(LOG_KEY) || "[]") || []; } catch (_) { logMemo = []; } } return logMemo; }
  function flushSoon() { if (!flushTimer) flushTimer = setTimeout(flushNow, 800); }
  function flushNow() {
    clearTimeout(flushTimer); flushTimer = null;
    try {
      if (logDirty) localStorage.setItem(LOG_KEY, JSON.stringify(logLines()));
      if (coversDirty) localStorage.setItem(COVERS_KEY, JSON.stringify([...covers].slice(-400)));
      if (seqDirty) localStorage.setItem(SEQ_KEY, String(lastSeq));
    } catch (_) { /* sem armazenamento */ }
    logDirty = seqDirty = coversDirty = false;
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) flushNow(); });
  window.addEventListener("pagehide", flushNow);
  /** Junta vários pedidos de desenho no mesmo quadro da tela. */
  const frame = (fn) => { let on = false; return () => { if (on) return; on = true; requestAnimationFrame(() => { on = false; fn(); }); }; };
  function log(text, at) {
    const d = at ? new Date(at) : new Date();
    const line = `${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })} ${text}`;
    saveLog(line);
    const li = el("li", { textContent: line.slice(6) }); const ol = $("log"); ol.prepend(li); while (ol.children.length > 40) ol.lastChild.remove();
    paintActivity();
  }
  const paintActivity = frame(() => { if (!$("view-panel").hidden) renderActivity(); else if (!$("view-history").hidden) renderHistory(); });
  /** Marca que um envio está rodando; se o app reabrir com a marca, o envio foi cortado no meio. */
  const RUN_KEY = "bm-estudio-run";
  const markRun = (what) => { try { localStorage.setItem(RUN_KEY, JSON.stringify({ what, at: Date.now() })); } catch (_) { /* ok */ } };
  /** Sinal de vida do envio: se o app reiniciar logo depois, ele continua sozinho. */
  const beatRun = () => { try { const r = JSON.parse(localStorage.getItem(RUN_KEY) || "null"); if (r) { r.at = Date.now(); localStorage.setItem(RUN_KEY, JSON.stringify(r)); } } catch (_) { /* ok */ } };
  const AUTO_RESUME_MS = 15 * 60_000;
  const clearRun = () => { try { localStorage.removeItem(RUN_KEY); } catch (_) { /* ok */ } };
  function interruptedRun() { try { return JSON.parse(localStorage.getItem(RUN_KEY) || "null"); } catch (_) { return null; } }
  function count(ms, render) { clearInterval(countdown); const end = Date.now() + ms; const tick = () => { const s = Math.max(0, Math.ceil((end - Date.now()) / 1000)); if (!document.hidden) render(s); if (s <= 0) clearInterval(countdown); }; tick(); countdown = setInterval(tick, 1000); }
  /** Quanto falta de uma espera, descontando o tempo desde o evento (eventos lidos depois de reabrir). */
  const remaining = (e) => Math.max(0, (Number(e.ms) || 0) - (e.at ? Date.now() - e.at : 0));
  const mmss = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s` : `${s} s`);
  function onEngineEvent(e) {
    const at = e.at || Date.now(), quiet = Boolean(e.silent);
    const note2 = (text) => { if (!quiet) log(text, at); };
    switch (e.type) {
      case "run-start":
        if (e.auto) {
          if (!quiet || !state.auto.since) { state.auto.since = at; save(); }
          autoInfo.since = state.auto.since;
          if (!quiet) { autoInfo.review = null; autoInfo.wheel = null; }
          $("run-work").textContent = "Modo automático"; $("run-queue").textContent = "Ligado"; setBar(0, 0); setStatus("Olhando a fila do site…"); renderAuto(); break;
        }
        $("run-queue").textContent = `${e.count} obra(s) na vez`; if (typeof e.count === "number") queueLeft = e.count; break;
      case "auto-scan": clearInterval(countdown); autoInfo.idle = false; autoInfo.scanning = true; autoInfo.hold = null; setStatus("Olhando as listas da MediocreScan e os pedidos dos leitores…"); renderAuto(); break;
      case "speed": autoInfo.perHour = Number(e.perHour) || 0; autoInfo.fast = e.fast !== false; renderAuto(); break;
      case "auto-pick": autoInfo.pick = { id: e.id, source: e.source, priority: Number(e.priority) || 0, limit: Number(e.limit) || 0, review: Number(e.review) || 0, reviewTotal: Number(e.reviewTotal) || 0 }; autoInfo.idle = false; autoInfo.scanning = false; autoInfo.hold = null; break;
      // Revisão das obras do site (ao ligar, ao abrir o app e a cada 12 h): confere cada obra e manda os capítulos novos.
      case "review-scan":
        clearInterval(countdown); autoInfo.idle = false; autoInfo.scanning = false; autoInfo.hold = null;
        autoInfo.review = { done: 0, total: 0, news: 0, added: 0, queued: 0, listing: true };
        renderAuto(); break;
      case "review-start":
        autoInfo.review = { done: Number(e.done) || 0, total: Number(e.total) || 0, news: Number(e.news) || 0, added: Number(e.added) || 0, queued: Number(e.queued) || 0 };
        autoInfo.idle = false; autoInfo.scanning = false; autoInfo.hold = null;
        if (!autoInfo.review.total) autoInfo.review = null;
        renderAuto(); break;
      case "review-progress":
        autoInfo.review = Object.assign(autoInfo.review || { queued: 0 }, { done: Number(e.done) || 0, total: Number(e.total) || 0, news: Number(e.news) || 0, added: Number(e.added) || 0, listing: false });
        renderAuto(); break;
      case "review-done":
        autoInfo.review = null; autoInfo.lastReview = { at, checked: Number(e.checked) || 0, news: Number(e.news) || 0, added: Number(e.added) || 0 };
        renderAuto(); break;
      case "review-skip":
        if (!autoInfo.lastReview && e.finishedAt) autoInfo.lastReview = { at: Number(e.finishedAt) };
        renderAuto(); break;
      case "auto-hold":
        clearInterval(countdown); autoInfo.hold = e.reason; setStatus(holdText(e.reason), true); renderAuto();
        break;
      case "run-hold":
        clearInterval(countdown); setStatus(`${e.reason} Tenta de novo sozinho em 15 min.`, true);
        if (!quiet) toast(e.reason);
        break;
      // Obras Shoujo e Shoujo 2: o automático lê as listas desses formatos e põe na fila as que não estão no site.
      case "pull-probe":
        autoInfo.pull = Object.assign(autoInfo.pull || {}, { label: e.label, probing: true });
        if (!quiet) setStatus(`Procurando os formatos ${e.label} na MediocreScan…`);
        renderAuto(); break;
      case "pull-start": case "pull-progress": case "pull-done":
        autoInfo.pull = { label: e.label || "Shoujo", seen: Number(e.seen) || 0, queued: Number(e.queued) || 0, onSite: Number(e.onSite) || 0, done: e.type === "pull-done", probing: false, at };
        if (e.type === "pull-progress" && !quiet) setStatus(`Puxando as obras ${e.label}: ${Number(e.seen || 0).toLocaleString("pt-BR")} olhadas, ${Number(e.queued || 0).toLocaleString("pt-BR")} novas na fila.`);
        renderAuto(); break;
      case "auto-plan":
        autoInfo = Object.assign(autoInfo, { queue: e.queue, updates: e.updates, works: e.works, added: e.added, idle: false, scanning: false, since: autoInfo.since || state.auto.since || null });
        if (typeof e.requests === "number") setRequestBadge(e.requests);
        setPanelNumbers(e.queue, e.requests); renderAuto();
        break;
      case "auto-idle":
        autoInfo = Object.assign(autoInfo, { idle: true, scanning: false, works: e.works, added: e.added, since: autoInfo.since || state.auto.since || null });
        $("run-work").textContent = "Modo automático"; $("run-queue").textContent = "Tudo em dia"; setBar(0, 0);
        count(remaining(e), (s) => setStatus(`Nada para enviar agora. Olha de novo em ${mmss(s)}.`)); renderAuto();
        break;
      case "auto-request": checkQueueDot(); break;
      case "work-start":
        sendingId = e.id; workClock = { id: e.id, at, done: 0 };
        if (typeof e.left === "number") queueLeft = e.left;
        note = { work: e.name, total: e.total, done: 0 };
        if (autoRunning()) { autoInfo.idle = false; renderAuto(); if (!$("view-panel").hidden && !quiet) renderPanelQueue(); }
        native.update(e.name, `${e.total} capítulo(s) para enviar · ${queueLeft} obra(s) na vez`, 0, e.total);
        setBar(0, e.total); $("run-work").textContent = autoRunning() ? `Automático · ${e.name}` : e.name;
        $("run-queue").textContent = `${queueLeft} obra(s) na vez · ${e.total} capítulo(s) nesta`;
        // Na revisão, obra sem capítulo novo não vai para a atividade (seriam dezenas de linhas iguais).
        if (!(autoInfo.review && !e.total)) note2(`${e.name}: ${e.created ? "criada no site" : "já estava no site"}, ${e.total} capítulo(s) para enviar.`);
        if (!e.total) setStatus(autoInfo.review && autoInfo.review.total ? `Revisão ${Math.min(autoInfo.review.total, autoInfo.review.done + 1)} de ${autoInfo.review.total}: ${e.name} está em dia.` : "Nenhum capítulo novo.");
        break;
      case "sending":
        fetchNote = ""; beatRun(); clearInterval(countdown);
        if (e.works) { setStatus(`Baixando ${plural(e.total, "capítulo", "capítulos")} de ${plural(e.works, "obra", "obras")}…`); break; }
        setStatus(`Enviando capítulos ${e.from}${e.to > e.from ? ` a ${e.to}` : ""} de ${e.total}…`);
        note2(`${note.work || "Envio"}: buscando capítulos ${e.from}${e.to > e.from ? `–${e.to}` : ""} de ${e.total}.`);
        break;
      // Rodízio: obra entrou (ou é a escolhida), estado das obras abertas, lote dividido entre elas.
      case "slot-open":
        if (!e.focus) note2(`${e.name}: entrou no rodízio (${plural(Number(e.total) || 0, "capítulo", "capítulos")} desta vez${e.later ? `; faltam mais ${e.later} depois` : ""}).`);
        break;
      case "wheel":
        autoInfo.wheel = { slots: Array.isArray(e.slots) ? e.slots : [], max: Number(e.max) || 1 };
        autoInfo.wheel.slots.forEach((sl) => rememberCover(Number(sl.id), sl.cover));
        autoInfo.idle = false; autoInfo.scanning = false;
        renderAuto(); break;
      case "wheel-lote":
        beatRun(); autoInfo.lastBatch = { n: Number(e.batch) || 0, ms: Number(e.batchMs) || 0 };
        setStatus(`Lote de ${plural(Number(e.batch) || 0, "capítulo", "capítulos")} em ${plural(Number(e.works) || 0, "obra", "obras")}: +${e.added} no site.`);
        renderAuto(); break;
      case "focus-start":
        autoInfo.focus = { id: Number(e.id), name: e.name, chapters: Number(e.chapters) || 0 };
        autoInfo.idle = false;
        setStatus(`${e.name}: na frente de tudo (${e.chapters > 0 ? `${e.chapters} capítulos` : "todos os capítulos que faltam"}).`);
        renderAuto(); if (work) renderSiteStatus(); break;
      case "focus-done":
        autoInfo.focus = null;
        if (!quiet) toast(e.error ? `${e.name}: ${e.error}` : e.note === "em dia" ? `${e.name} já está em dia no site.` : `${e.name}: +${e.added} capítulo(s). O automático continua.`);
        renderAuto(); if (work) renderSiteStatus(); break;
      case "progress":
        if (e.batchMs) autoInfo.lastBatch = { n: Number(e.batch) || 0, ms: Number(e.batchMs) || 0 };
        beatRun(); note.done = e.done; note.total = e.total; setBar(e.done, e.total);
        if (!workClock || workClock.id !== e.id) workClock = { id: e.id, at, done: e.done };
        if (autoRunning()) renderAuto();
        if (typeof e.left === "number") queueLeft = e.left;
        $("run-queue").textContent = `${e.done} de ${e.total} capítulos · ${queueLeft} obra(s) na vez`;
        note2(`${note.work || "Envio"}: ${e.done} de ${e.total} prontos (+${e.added} no site${e.skipped ? `, ${e.skipped} sem conteúdo` : ""}).`);
        native.update(note.work, `${e.done} de ${e.total} capítulos · ${queueLeft} obra(s) na vez`, e.done, e.total); break;
      case "waiting": {
        const n = Number(e.next) || 5, total = n * (Number(e.batches) || 1);
        count(remaining(e), (sec) => setStatus(e.cycle ? `Pausa do ciclo: próximos ${total} capítulos em ${mmss(sec)}.` : `Próximos ${n} capítulos em ${mmss(sec)}.`));
        break;
      }
      case "posting": clearInterval(countdown); fetchNote = ""; setStatus(e.works > 1 ? `Publicando ${e.count} capítulo(s) de ${e.works} obras no site…` : `Publicando ${e.count} capítulo(s) no site…`); break;
      // Recusa da API no meio do lote: o motor encolhe os lotes (15 → 10 → 5) e volta depois de 1 h sem recusa.
      case "batch-size":
        autoInfo.batchCap = Number(e.batch) || 0;
        if (!quiet) toast(e.reason === "volta" ? `Lotes de ${e.batch} capítulos de novo.` : `A MediocreScan recusou: lotes de ${e.batch} por enquanto.`);
        renderAuto(); break;
      case "fetching":
        fetchNote = `capítulo ${e.pos} de ${e.total} (${e.n}º de ${e.of} deste lote)`;
        clearInterval(countdown); setStatus(`Baixando ${fetchNote}…`);
        break;
      case "api-wait":
        { const slow = !e.gapMs || Number(e.gapMs) >= 60_000 ? " (1 por minuto)" : "";
          count(remaining(e), (sec) => setStatus(fetchNote ? `Baixando ${fetchNote}: o próximo pedido à MediocreScan sai em ${sec} s${slow}.` : `Aguardando ${sec} s para o próximo pedido à MediocreScan${slow}.`)); }
        break;
      case "net-retry":
        note2(`Falha de conexão ${e.where} (${e.detail}). Nova tentativa ${e.attempt}/${e.max} em ${Math.round(e.ms / 1000)} s.`);
        native.update(note.work, `Sem conexão. Tentando de novo (${e.attempt}/${e.max})…`, note.done, note.total);
        count(remaining(e), (sec) => setStatus(`Falha de conexão ${e.where}. Tentando de novo em ${mmss(sec)} (${e.attempt}/${e.max}).`, true));
        break;
      case "pause": {
        const mins = Math.round(e.ms / 60000);
        native.update(note.work, `A MediocreScan recusou (${e.reason}). Nova tentativa em ${mins} min…`, note.done, note.total);
        note2(`A MediocreScan recusou o pedido (${e.reason}). Espera ${e.count}/${e.max}: ${mins} min.`);
        count(remaining(e), (s) => setStatus(`A MediocreScan recusou o pedido (${e.reason}). Tentativa ${e.count} de ${e.max}: tenta de novo em ${mmss(s)}.`, true));
        break;
      }
      case "resume": clearInterval(countdown); autoInfo.hold = null; setStatus("Continuando…"); renderAuto(); break;
      case "chapters-start":
        note = { work: e.name, total: e.count, done: 0 };
        $("run-work").textContent = e.name; $("run-queue").textContent = `${e.count} capítulo(s) escolhido(s)`; setBar(0, e.count);
        note2(`${e.name}: ${e.count} capítulo(s) escolhido(s).`);
        break;
      case "chapter-state":
        if (work && work.id === e.id) { capState[e.capId] = e.state; renderChapters(); }
        break;
      case "chapters-done":
        if (!quiet && typeof e.seq !== "number") { addToday(e.added, at); addRecord({ id: e.id, name: e.name, added: e.added }, at); }
        finishRun(`${e.name}: +${e.added} capítulo(s)${e.already ? `, ${e.already} já estavam no site` : ""}${e.skipped ? `, ${e.skipped} sem conteúdo` : ""}.`, false, quiet, at);
        break;
      case "work-done":
        queueLeft = typeof e.left === "number" ? e.left : Math.max(0, queueLeft - 1); marks.imported.add(e.id); marks.queued.delete(e.id); repaint();
        // No automático, obra conferida sem capítulo novo não conta em "Hoje" nem em "Enviadas hoje".
        sendingId = null; if (!quiet && typeof e.seq !== "number" && Number(e.added) > 0) { addToday(e.added, at); addRecord(e, at); }
        if (autoRunning() && !$("view-panel").hidden) renderPanelQueue();
        const quietDone = (autoInfo.review && !Number(e.added) && !e.note && !e.skipped) || (e.wheel && !Number(e.added) && (e.note === "em dia" || !e.note));
        if (!quietDone) note2(`${e.name}: ${e.note && !Number(e.added) ? e.note : `+${e.added} capítulo(s)${e.skipped ? `, ${e.skipped} sem conteúdo` : ""}${e.later ? e.wheel ? `; faltam ${e.later}, na próxima vez dela` : `; faltam ${e.later}, que vêm depois das outras obras novas` : ""}`}.`);
        break;
      case "log": note2(e.text); break;
      case "run-done": finishRun(`Pronto: ${e.works} obra(s), ${e.added} capítulo(s) enviados.`, false, quiet, at); break;
      case "run-stopped":
        if (e.auto && restartAuto) {
          restartAuto = false; finishRun("Religando o automático com as opções novas…", false, true, at);
          const keep = autoInfo.focus;
          setTimeout(() => { if (!busy()) startAuto(true, keep ? { id: keep.id, title: keep.name, chapters: keep.chapters } : null); }, 400); break;
        }
        if (e.auto) {
          // Desligado pelo admin (aqui ou no Parar da notificação): fica desligado até ligar de novo.
          if (state.auto.on) { state.auto.on = false; save(); }
          finishRun(`Automático desligado. ${e.added} capítulo(s) enviados desde que ligou.`, false, quiet, at); break;
        }
        finishRun(`Envio parado. ${e.added} capítulo(s) enviados. A obra atual continua de onde parou na próxima vez.`, false, quiet, at); break;
      case "run-error":
        // 05/12: o automático não fica desligado por erro; religa sozinho em 1 min (a chave é testada de novo).
        if (e.auto) {
          finishRun(`Automático parou: ${e.message} Religando sozinho em 1 min…`, true, quiet, at);
          if (!quiet && state.auto.on && hasKey()) setTimeout(() => { if (state.auto.on && !busy()) startAuto(true); }, 60000);
          break;
        }
        finishRun(e.message, true, quiet, at); break;
    }
  }
  function finishRun(text, isError, quiet, at) {
    const wasAuto = jobType === "auto";
    workClock = null; if (wasAuto) { state.auto.since = null; save(); autoInfo.since = null; }
    clearRun(); sendingId = null; jobType = null; autoInfo.idle = false; setTimeout(renderAuto, 0);
    // O cartão do automático já mostra o resultado: a barra de envio some na hora.
    if (wasAuto) setTimeout(() => { if (!busy()) { $("sender-run").hidden = true; $("sender-idle").hidden = false; updateSendAll(); } }, 0);
    if (engine.running) native.stop();
    if (work && !$("view-work").hidden && chapterJob === null) refreshChapterMarks(work.id);
    clearInterval(countdown); setStatus(text, isError); if (!quiet) { log(text, at); if (!at || Date.now() - at < 120_000) toast(text); }
    setTimeout(() => { if (!busy()) { $("sender-run").hidden = true; $("sender-idle").hidden = false; repaint(); } }, 6000);
    repaint(); checkQueueDot();
  }
  let wakeLock = null;
  async function keepAwake(on) {
    try { if (on && navigator.wakeLock) wakeLock = await navigator.wakeLock.request("screen"); if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; } }
    catch (_) { /* o app Android já mantém a tela acesa */ }
  }

  /* ---------- painel e modo automático ---------- */
  // step: etapa do ciclo (fila, atualizada, conferencia, espera); pick: de onde veio a obra atual.
  // review: revisão das obras do site em andamento { done, total, news, added, queued }; lastReview: a última terminada.
  // wheel: obras abertas no rodízio { slots, max } (a escolhida vem primeiro, com focus); focus: obra escolhida.
  // pull: obras Shoujo e Shoujo 2 puxadas da MediocreScan { label, seen, queued, onSite, done, probing }.
  let autoInfo = { idle: false, scanning: false, queue: null, updates: 0, works: 0, added: 0, since: null, pick: null, review: null, lastReview: null, wheel: null, focus: null, pull: null };
  let workClock = null; // { id, at, done } para estimar quanto falta da obra atual

  /*
   * Capítulos enviados por dia, para "Hoje" e "7 dias". 06/12: o que o serviço (segundo plano) enviou vem da conta
   * dele (nativeStats, que não se perde com o app fechado); a tela só soma o que ela mesma enviou (sem o serviço).
   */
  let nativeStats = null, statsTimer = null;
  const DAYS_KEY = "bm-estudio-dias";
  const dayKey = (t) => { const d = new Date(t || Date.now()); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  function days() {
    let v = {};
    try { v = JSON.parse(localStorage.getItem(DAYS_KEY) || "{}") || {}; } catch (_) { v = {}; }
    // Contador antigo (só o dia de hoje), da versão anterior.
    try {
      const old = JSON.parse(localStorage.getItem("bm-estudio-hoje") || "null");
      if (old && old.d === new Date().toLocaleDateString("pt-BR") && !v[dayKey()]) v[dayKey()] = { caps: old.caps || 0, works: old.works || 0 };
    } catch (_) { /* ok */ }
    const nd = nativeStats && nativeStats.days;
    if (nd && typeof nd === "object") {
      const out = {};
      new Set([...Object.keys(v), ...Object.keys(nd)]).forEach((k) => {
        const a = v[k] || {}, b = nd[k] || {};
        out[k] = { caps: (Number(a.caps) || 0) + (Number(b.caps) || 0), works: (Number(a.works) || 0) + (Number(b.works) || 0) };
      });
      return out;
    }
    return v;
  }
  /** Só o que a tela enviou sozinha (sem o serviço), para não somar duas vezes com a conta do serviço. */
  function localDays() { try { return JSON.parse(localStorage.getItem(DAYS_KEY) || "{}") || {}; } catch (_) { return {}; } }
  function addToday(added, at) {
    const k = dayKey(at), v = localDays();
    const d = v[k] || { caps: 0, works: 0 };
    d.caps += Number(added) || 0; d.works += 1; v[k] = d;
    // Guarda só as duas últimas semanas.
    Object.keys(v).sort().slice(0, -14).forEach((x) => delete v[x]);
    try { localStorage.setItem(DAYS_KEY, JSON.stringify(v)); localStorage.removeItem("bm-estudio-hoje"); } catch (_) { /* ok */ }
    renderDays();
  }
  function renderDays() {
    renderPace();
    const v = days(), t = v[dayKey()] || { caps: 0, works: 0 };
    $("n-today").textContent = t.caps.toLocaleString("pt-BR");
    $("n-today-sub").textContent = t.works ? `capítulos em ${t.works} obra${t.works === 1 ? "" : "s"}` : "capítulos enviados";
    const week = [];
    for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); week.push({ d, caps: (v[dayKey(d)] || {}).caps || 0 }); }
    const max = Math.max(1, ...week.map((x) => x.caps));
    $("n-week").textContent = week.reduce((n, x) => n + x.caps, 0).toLocaleString("pt-BR");
    const bars = $("week-bars"); bars.innerHTML = "";
    week.forEach((x, i) => bars.append(el("span", { className: i === 6 ? "now" : "", title: `${x.d.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit" })}: ${x.caps}` }, el("i", { style: `--h:${Math.max(x.caps ? 10 : 4, Math.round((x.caps / max) * 100))}%` }), el("em", { textContent: x.d.toLocaleDateString("pt-BR", { weekday: "narrow" }) }))));
    bars.setAttribute("aria-label", `Capítulos por dia nos últimos 7 dias: ${week.map((x) => x.caps).join(", ")}`);
  }
  /** Capítulos por hora nas últimas 24 h (contados pelo serviço), para ver o ritmo de verdade e quando ele caiu. */
  function lastHours() {
    const h = nativeStats && nativeStats.hours && typeof nativeStats.hours === "object" ? nativeStats.hours : null;
    if (!h) return null;
    const cur = Math.floor(Date.now() / 3600_000), out = [];
    for (let i = 23; i >= 0; i--) out.push({ at: (cur - i) * 3600_000, n: Number(h[cur - i]) || 0 });
    return out;
  }
  function lastHourSum(list) {
    const part = (Date.now() % 3600_000) / 3600_000;
    return Math.round(list[23].n + list[22].n * (1 - part));
  }
  function renderPace() {
    const list = lastHours(), box = $("pace-card");
    box.hidden = !list || !list.some((x) => x.n);
    if (box.hidden) return;
    const max = Math.max(...list.map((x) => x.n)), best = list.find((x) => x.n === max), h = (t) => `${new Date(t).getHours()}h`;
    $("pace-n").textContent = lastHourSum(list).toLocaleString("pt-BR");
    $("pace-from").textContent = h(list[0].at);
    $("pace-best").textContent = `melhor: ${max.toLocaleString("pt-BR")} às ${h(best.at)}`;
    const bars = $("pace-bars"), sig = list.map((x) => x.n).join();
    if (bars.dataset.sig === sig) return;
    bars.dataset.sig = sig;
    bars.replaceChildren(...list.map((x, i) => el("i", { className: i === 23 ? "now" : x.n ? "" : "zero", title: `${h(x.at)}: ${x.n}`, style: `--h:${x.n ? Math.max(6, Math.round((x.n / max) * 100)) : 3}%` })));
    bars.setAttribute("aria-label", `Capítulos por hora nas últimas 24 horas: ${sig.replace(/,/g, ", ")}`);
  }
  /* Obras enviadas (com capa e capítulos), para "Enviadas hoje" e o ritmo por hora. */
  const SENT_KEY = "bm-estudio-envios";
  let sentMemo = null, recMemo = null;
  function localRecords() { if (!sentMemo) { try { sentMemo = JSON.parse(localStorage.getItem(SENT_KEY) || "[]") || []; } catch (_) { sentMemo = []; } } return sentMemo; }
  function records() {
    if (recMemo && recMemo.stats === nativeStats) return recMemo.list;
    const mine = localRecords();
    const nat = nativeStats && Array.isArray(nativeStats.sent)
      ? nativeStats.sent.map((r) => ({ at: Number(r.at) || 0, id: Number(r.id), name: r.name || `Obra ${r.id}`, added: Number(r.added) || 0, later: Number(r.later) || 0, cover: covers.get(Number(r.id)) || null }))
      : [];
    recMemo = { stats: nativeStats, list: mine.concat(nat).sort((a, b) => b.at - a.at) };
    return recMemo.list;
  }
  function addRecord(e, at) {
    if (!e || !e.id) return;
    const list = localRecords();
    list.unshift({ at: at || Date.now(), id: e.id, name: e.name || `Obra ${e.id}`, added: Number(e.added) || 0, later: Number(e.later) || 0, cover: covers.get(Number(e.id)) || null });
    list.length = Math.min(list.length, 150); recMemo = null;
    try { localStorage.setItem(SENT_KEY, JSON.stringify(list)); } catch (_) { /* ok */ }
    if (!$("view-panel").hidden) renderSentToday();
  }
  /** Capítulos por hora nas últimas 3 h (pelo que este celular enviou), ou 0 sem dados suficientes. */
  function ratePerHour() {
    const hs = lastHours();
    if (hs && hs.some((x) => x.n)) return lastHourSum(hs);
    const since = Date.now() - 3 * 3600_000, recent = records().filter((r) => r.at >= since && r.added > 0);
    if (!recent.length) return 0;
    const first = Math.min(...recent.map((r) => r.at)), hours = Math.max(0.5, (Date.now() - first) / 3600_000 + 0.25);
    return Math.round(recent.reduce((n, r) => n + r.added, 0) / hours);
  }
  function renderSentToday() {
    const k = dayKey(), list = records().filter((r) => dayKey(r.at) === k);
    // Uma capa por obra (somando os envios do dia).
    const byWork = new Map();
    list.forEach((r) => { const x = byWork.get(r.id) || Object.assign({}, r, { added: 0 }); x.added += r.added; x.cover = x.cover || r.cover; byWork.set(r.id, x); });
    const shelf = $("sent-today"); shelf.innerHTML = "";
    [...byWork.values()].slice(0, 20).forEach((r) => {
      const b = el("button", { type: "button", className: "shelf-item", role: "listitem" },
        el("div", { className: "cover" }, coverImg(r.cover || covers.get(Number(r.id)), r.name), el("span", { className: "mark ok", textContent: `+${r.added}` })),
        el("p", { className: "name", textContent: r.name }));
      b.onclick = () => go(`#/obra/${r.id}`);
      shelf.append(b);
    });
    $("sent-today-box").hidden = !byWork.size;
  }
  let queueAsked = 0;
  function setPanelNumbers(queue, requests) {
    if (typeof queue === "number") { $("n-queue").textContent = queue.toLocaleString("pt-BR"); $("queue-dot").hidden = queue <= 0; }
    if (typeof requests === "number") $("n-requests").textContent = String(requests);
    $("n-queue-sub").textContent = queueAsked ? `${queueAsked} pedida${queueAsked === 1 ? "" : "s"} por leitores` : "obras esperando";
  }
  const AUTO_OFF_TEXT = "Você desligou o automático. Ligado, ele fica sempre ativo: liga sozinho com internet, revisa as obras do site atrás de capítulos novos, envia a fila, atualiza as obras que ganharam capítulos e atende pedidos.";
  /** O que falta para o automático seguir, em uma frase. */
  const holdText = (r) => /wi-?fi/i.test(r) ? "Nos dados móveis ele espera. Continua sozinho quando o Wi-Fi voltar."
    : /carregador/i.test(r) ? "Continua sozinho quando o celular for para o carregador."
    : /internet/i.test(r) ? "Continua sozinho quando a internet voltar."
    : /bateria/i.test(r) ? "Continua sozinho no carregador ou com a bateria acima de 15%."
    : /^precisa de você/i.test(r) ? `${r.replace(/^precisa de você:\s*/i, "")} Corrija em Ajustes; o automático tenta de novo a cada 30 min.`
    : "Continua sozinho quando der.";
  const PICK_TEXT = { fila: "Da fila do site", atualizada: "Ganhou capítulos na MediocreScan", conferencia: "Conferência de rotina", revisao: "Revisão das obras do site" };
  const pickText = (p) => p.priority > 0 ? `Pedida por ${readers(p.priority)}`
    : p.limit > 0 ? `Obra nova: primeiros ${p.limit} capítulos`
    : p.review > 0 && p.source === "atualizada" ? `Revisão ${p.review} de ${p.reviewTotal}: ganhou capítulos`
    : p.review > 0 ? `Revisão: obra ${p.review} de ${p.reviewTotal}` : PICK_TEXT[p.source] || "";
  const plural = (n, one, many) => `${n.toLocaleString("pt-BR")} ${n === 1 ? one : many}`;
  const hhmm = (t) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  /** Muitos eventos por segundo viram um desenho só, e nenhum com o Painel fora da tela. */
  const renderAuto = frame(() => { if (!$("view-panel").hidden) renderAutoNow(); });
  let nowSig = "", artSrc = null;
  function setArt(src) {
    if (src === artSrc) return;
    artSrc = src; $("auto-art").style.backgroundImage = src ? `url("${String(src).replace(/["\\\n]/g, "")}")` : "";
  }
  function renderAutoNow() {
    const on = autoRunning(), other = busy() && !on, sw = $("auto-toggle");
    const hold = on ? autoInfo.hold : null;
    const rv = on ? autoInfo.review : null;
    // Rodízio (ou obra escolhida): várias obras recebendo capítulos. A revisão anda junto, no quadro de baixo.
    const wh = on && !hold && autoInfo.wheel && autoInfo.wheel.slots.length ? autoInfo.wheel : null;
    const focusSlot = wh ? wh.slots.find((x) => x.focus) : null;
    const sending = on && !hold && !autoInfo.idle && !autoInfo.scanning && (sendingId != null || Boolean(wh));
    // Revisão e conferência de rotina são a mesma etapa na faixa: olhar as obras que já estão no site.
    const pickStep = (autoInfo.pick && autoInfo.pick.source) || "fila";
    const step = !on || hold ? null : autoInfo.idle ? "espera" : wh ? "fila" : rv ? "revisao" : sending ? (pickStep === "conferencia" ? "revisao" : pickStep) : null;
    $("auto-card").dataset.state = on ? (hold ? "hold" : autoInfo.idle ? "idle" : "work") : other ? "busy" : "off";
    sw.setAttribute("aria-checked", String(on));
    sw.disabled = other || !NATIVE;
    $("auto-label").textContent = on ? (autoInfo.since ? `Automático ligado desde ${hhmm(autoInfo.since)}` : "Automático ligado") : "Modo automático";
    $("auto-title").textContent = !on ? (other ? "Outro envio rodando" : "Desligado")
      : hold ? (/^precisa de você/i.test(hold) ? "Precisa de você" : hold) : focusSlot ? "Obra escolhida" : wh ? `Enviando ${plural(wh.slots.length, "obra", "obras")}`
      : rv ? (rv.listing ? "Listando as obras do site" : "Revisando as obras do site")
      : autoInfo.idle ? "Tudo em dia" : autoInfo.scanning ? "Procurando novidades" : sending ? "Enviando" : "Ligado";
    if (!on) {
      const t = $("auto-text"); t.classList.remove("pause");
      t.textContent = !NATIVE ? "O modo automático funciona no app do Android (com o envio em segundo plano)." : other ? "Quando o envio atual terminar, você pode ligar o automático." : AUTO_OFF_TEXT;
    }
    // Obra que está indo agora: capa, de onde veio, capítulos e quanto falta.
    $("auto-now").hidden = Boolean(wh) || (!sending && !(hold && sendingId != null));
    if (!$("auto-now").hidden) {
      const cov = $("auto-cover"), src = covers.get(Number(sendingId));
      const sig = `${sendingId}|${src || ""}`;
      if (sig !== nowSig) { nowSig = sig; cov.innerHTML = ""; cov.append(coverImg(src, note.work)); }
      $("auto-work").textContent = note.work || `Obra ${sendingId}`;
      const p = autoInfo.pick && autoInfo.pick.id === sendingId ? autoInfo.pick : null;
      $("auto-why").textContent = p ? pickText(p) : "";
      $("auto-count").textContent = note.total ? `${(note.done || 0).toLocaleString("pt-BR")} de ${note.total.toLocaleString("pt-BR")} capítulos` : rv ? "Conferindo se tem capítulo novo…" : "Conferindo capítulos…";
      $("auto-eta").textContent = eta();
    }
    renderWheel(wh);
    const lead = wh ? focusSlot || wh.slots[0] : null;
    setArt(lead ? lead.cover || covers.get(Number(lead.id)) || null : sending ? covers.get(Number(sendingId)) || null : null);
    // Revisão das obras do site: quantas já foram conferidas e quantas tinham capítulo novo.
    $("auto-review").hidden = !rv || hold != null;
    if (rv && !hold) {
      const pct = rv.total ? Math.round((rv.done / rv.total) * 100) : 0;
      $("rv-count").textContent = rv.listing ? "listando…" : `${rv.done.toLocaleString("pt-BR")} de ${plural(rv.total, "obra", "obras")}`;
      const bar = $("rv-bar"); bar.firstElementChild.style.width = `${rv.done > 0 ? Math.max(2, pct) : 0}%`; bar.setAttribute("aria-valuenow", String(pct));
      $("rv-sub").textContent = rv.listing ? "Lendo a lista das obras que já estão no site."
        : [rv.news ? `${plural(rv.news, "obra com capítulo novo", "obras com capítulos novos")}` : "Nenhuma com capítulo novo até agora", "sem parar a fila"].join(", ") + ".";
    }
    $("auto-review-now").hidden = !on || Boolean(rv) || !NATIVE;
    document.querySelectorAll("#auto-cycle li").forEach((li) => {
      const order = ["fila", "atualizada", "revisao", "espera"], i = order.indexOf(li.dataset.step), cur = order.indexOf(step);
      li.className = !on || cur < 0 ? "" : i === cur || (rv && li.dataset.step === "revisao") ? "now" : i < cur ? "past" : "";
      if (i === cur && on) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
    });
    $("auto-cycle").hidden = !on;
    const sub = $("auto-sub");
    // Durante a revisão, o quadro dela já mostra o andamento.
    sub.hidden = !on;
    if (on) {
      const parts = !autoInfo.added ? [] : [`${(autoInfo.added || 0).toLocaleString("pt-BR")} capítulo(s) em ${autoInfo.works || 0} obra(s) desde que ligou.`];
      if (autoInfo.updates) parts.push(`${autoInfo.updates} obra(s) atualizada(s) esperando a vez.`);
      const pl = autoInfo.pull;
      if (pl && state.auto.pull !== false && !pl.probing && (pl.seen || pl.queued)) {
        parts.push(`Catálogo: ${pl.seen.toLocaleString("pt-BR")} obras olhadas${pl.done ? "" : " até agora"}, ${pl.queued.toLocaleString("pt-BR")} novas na fila.`);
      }
      const lr = autoInfo.lastReview;
      if (!rv && lr && lr.at) parts.push(typeof lr.checked === "number"
        ? `Última revisão às ${hhmm(lr.at)}: ${plural(lr.checked, "obra", "obras")}, ${lr.news ? `${lr.news} com capítulos novos` : "todas em dia"}.`
        : `Última revisão às ${hhmm(lr.at)}.`);
      sub.textContent = parts.join(" "); sub.hidden = !parts.length;
    }
    $("sender").classList.toggle("auto", on);
    const rate = ratePerHour();
    const cap = autoInfo.batchCap && autoInfo.batchCap < state.cycle.batch ? autoInfo.batchCap : 0;
    const speed = state.speed === "safe" ? "ritmo seguro" : cap ? `lotes de ${cap} (recusa)` : `lotes de ${state.cycle.batch}`;
    const lb = autoInfo.lastBatch;
    $("auto-rate").textContent = on ? [speed, lb && lb.n > 1 ? `último em ${mmss(Math.round(lb.ms / 1000))}` : "", rate ? `~${rate}/h feitos` : ""].filter(Boolean).join(" · ") : "";
    $("q-send").hidden = busy() || $("queue-dot").hidden;
  }
  /** Obras do rodízio no Painel: a escolhida primeiro, depois as outras com o quanto já receberam desta vez. */
  let wheelOpen = false;
  function renderWheel(wh) {
    $("auto-wheel").hidden = !wh;
    if (!wh) return;
    const slots = wh.slots, focusSlot = slots.find((x) => x.focus), others = slots.filter((x) => !x.focus);
    const got = slots.reduce((n, x) => n + (Number(x.got) || 0), 0), want = slots.reduce((n, x) => n + (Number(x.total) || 0), 0);
    $("wh-title").textContent = focusSlot ? "Escolhida por você" : `${plural(others.length, "obra", "obras")} ao mesmo tempo`;
    $("wh-count").textContent = focusSlot ? `${focusSlot.got} de ${focusSlot.total}` : `${got.toLocaleString("pt-BR")} de ${want.toLocaleString("pt-BR")}`;
    const list = $("wh-list"), show = wheelOpen ? others : others.slice(0, 5);
    // Mesmas obras de antes: mexe só nos números e nas barras, sem recriar as capas.
    const shown = (focusSlot ? [focusSlot] : []).concat(show), sig = shown.map((x) => `${x.id}${x.focus ? "f" : ""}${x.cover || ""}`).join("|");
    if (list.dataset.sig !== sig) {
      list.dataset.sig = sig; list.innerHTML = "";
      shown.forEach((x) => {
        const b = el("button", { type: "button", title: x.name || "", ariaLabel: x.name || `Obra ${x.id}` },
          el("div", { className: "cover" }, coverImg(x.cover || covers.get(Number(x.id)), x.name)),
          el("div", { className: "min0" }, x.focus ? el("p", { className: "t", textContent: x.name || `Obra ${x.id}` }) : null,
            el("div", { className: "bar ok" }, el("span")), el("span", { className: "n" })));
        b.onclick = () => go(`#/obra/${x.id}`);
        list.append(el("li", { className: `wh-tile${x.focus ? " focus" : focusSlot ? " wait" : ""}` }, b));
      });
    }
    shown.forEach((x, i) => {
      const total = Number(x.total) || 0, gotN = Number(x.got) || 0, li = list.children[i];
      li.querySelector(".bar span").style.width = `${gotN > 0 && total ? Math.max(4, Math.round((gotN / total) * 100)) : 0}%`;
      li.querySelector(".n").textContent = `${gotN}/${total}`;
    });
    const hiddenN = others.length - show.length;
    $("wh-more").hidden = hiddenN <= 0 && !wheelOpen;
    $("wh-more").textContent = wheelOpen ? "Mostrar menos" : `Ver todas (${others.length})`;
  }
  $("wh-more").onclick = () => { wheelOpen = !wheelOpen; renderAuto(); };
  /** Quanto falta da obra atual, pelo ritmo medido desde que ela começou. */
  function eta() {
    if (!workClock || !note.total || !note.done || note.done >= note.total) return "";
    const doneHere = note.done - workClock.done, ms = Date.now() - workClock.at;
    if (doneHere < 3 || ms < 60_000) return "";
    const left = Math.round(((note.total - note.done) * ms) / doneHere / 60_000);
    return left < 1 ? "termina já" : left < 60 ? `faltam ~${left} min` : `faltam ~${Math.floor(left / 60)} h ${String(left % 60).padStart(2, "0")}`;
  }
  /** O automático com as opções de agora (também ao religar um trabalho guardado por uma versão antiga). */
  function autoJob() {
    const a = state.auto;
    return { type: "auto", review: a.review !== false, discover: a.discover, requests: a.requests, wifiOnly: a.wifiOnly, chargingOnly: a.chargingOnly, firstPass: a.firstPass,
      works: a.works, perWork: a.perWork, pull: pullKeys() };
  }
  /** O serviço religou sozinho com os formatos antigos (app atualizado): religa com os de agora. */
  function checkAutoFormats(job) {
    if (!job || job.type !== "auto" || !autoRunning()) return;
    if ((job.pull || []).slice().sort().join() !== pullKeys().sort().join()) applyToAuto("Formatos atualizados: o automático religa com eles.");
  }
  async function startAuto(silent, focus) {
    if (!NATIVE) { toast("O modo automático funciona no app do Android."); return; }
    if (!hasKey()) { toast("Entre na MediocreScan primeiro (Ajustes)."); $("token-card").hidden = false; return; }
    if (busy()) { toast("Espere o envio atual terminar."); return; }
    state.auto.on = true; save();
    if (!silent) await askBattery();
    $("log").innerHTML = ""; state.auto.since = Date.now(); save();
    autoInfo = { idle: false, scanning: false, queue: autoInfo.queue, updates: 0, works: 0, added: 0, since: state.auto.since, pick: null, wheel: null, focus: focus || null };
    const ok = await startNative(Object.assign(autoJob(), { focus: focus || null }));
    if (!ok) { state.auto.on = false; save(); toast("O Android não deixou ligar o automático. Tente de novo."); }
    else { setStatus("Ligando…"); if (!silent) toast("Automático ligado. Pode minimizar o app."); }
    renderAuto();
  }
  function stopAuto() {
    state.auto.on = false; save();
    if (NATIVE) Native.stopJob().catch(() => {});
    setStatus("Desligando depois do passo atual…"); renderAuto();
  }
  $("auto-toggle").onclick = () => { if (autoRunning()) stopAuto(); else startAuto(false); };
  /**
   * Revisão das obras do site com o automático já rodando: ao abrir o app (o serviço só revisa se a última foi há mais
   * de 1 h) ou no botão "Revisar obras" (força, depois da obra atual).
   */
  let reviewAskedAt = 0;
  function askReview(force) {
    if (!NATIVE || !autoRunning() || typeof Native.reviewJob !== "function") return;
    if (!force && Date.now() - reviewAskedAt < 30 * 60_000) return;
    reviewAskedAt = Date.now();
    Native.reviewJob({ force: Boolean(force) }).catch(() => {});
  }
  $("auto-review-now").onclick = () => {
    if (!autoRunning()) return;
    askReview(true);
    toast("Conferindo todas as obras do site, uma por uma, junto com a fila.");
  };
  // A estimativa de tempo muda sozinha enquanto a obra é enviada.
  setInterval(() => { if (autoRunning() && sendingId != null && !$("view-panel").hidden) $("auto-eta").textContent = eta(); }, 30_000);

  function openPanel() {
    current = { tab: "painel" }; pickGroup = null;
    setView("panel", "Estúdio", false); navCurrent("painel");
    renderDays(); renderSentToday(); renderActivity(); renderAuto(); renderPanelQueue();
  }
  let panelLoading = false;
  async function renderPanelQueue() {
    if (panelLoading) return;
    panelLoading = true;
    try {
      const p = await freshPlan();
      const items = p.items || [];
      queueAsked = items.filter((i) => i.priority > 0).length;
      setPanelNumbers(Number(p.queueTotal) || (p.queue || []).length, Number(p.requestsWaiting) || 0);
      setRequestBadge(Number(p.requestsWaiting) || 0);
      const ul = $("panel-queue"); ul.innerHTML = "";
      items.slice(0, 4).forEach((i, idx) => {
        marks.queued.add(i.id); rememberCover(i.id, i.cover);
        const now = i.id === sendingId;
        const info = el("div", { className: "min0" },
          el("p", { className: "t", textContent: i.title || `Obra ${i.id}` }),
          el("p", { className: "s facts-inline" }, el("span", { textContent: `${i.chapters_on_site} no site` }), i.chapters_remaining > 0 ? el("span", { className: "left", textContent: `faltam ${i.chapters_remaining}` }) : null),
          el("div", {}, workPill(i), i.priority > 0 ? el("span", { className: "pill hot", textContent: `Pedida por ${readers(i.priority)}` }) : null));
        const b = el("button", { type: "button", className: `site-row queue-open${now ? " is-now" : ""}` }, el("span", { className: "pos", textContent: String(idx + 1) }), coverImg(i.cover, i.title), info);
        b.onclick = () => go(`#/obra/${i.id}`);
        ul.append(el("li", {}, b));
      });
      const total = Number(p.queueTotal) || items.length;
      $("panel-queue-all").textContent = total > 4 ? `Ver as ${total.toLocaleString("pt-BR")}` : "Ver fila";
      const e = $("panel-queue-empty"); e.textContent = "Fila vazia. Escolha obras em Explorar ou deixe o automático achar as novas."; e.hidden = items.length > 0;
    } catch (err) {
      const e = $("panel-queue-empty"); e.textContent = err.message; e.hidden = false;
    } finally { panelLoading = false; renderAuto(); if (!$("view-panel").hidden) renderSentToday(); }
  }
  /** Tipo de cada linha do histórico, para a cor da marca na Atividade. */
  function activityKind(text) {
    if (/recus|falha|erro|parou|sem resposta|não foi|manutenção/i.test(text)) return "warn";
    if (/^pedido|pedido "/i.test(text)) return "req";
    if (/\+\d+ capítulo|pronto:|criada no site/i.test(text)) return "ok";
    return "";
  }
  function renderActivity() {
    const lines = logLines(), ol = $("panel-log"); ol.innerHTML = "";
    if (!lines.length) { ol.append(el("li", { className: "muted" }, el("span", { textContent: "Nada ainda. O que o app enviar aparece aqui." }))); return; }
    lines.slice(0, 7).forEach((l) => {
      const m = /^(\S+) (\S+) (.*)$/.exec(l), text = redact(m ? m[3] : l);
      ol.append(el("li", { className: activityKind(text) }, el("time", { textContent: m ? m[2].slice(0, 5) : "" }), el("span", { textContent: text })));
    });
  }
  $("q-send").onclick = async () => {
    try {
      const p = await engine.plan();
      const titles = new Map((p.items || []).map((i) => [i.id, i.title]));
      const list = (p.queue || []).map((id) => ({ id, title: titles.get(id) || `Obra ${id}` }));
      if (!list.length) { toast("A fila do site está vazia."); return; }
      if (!confirm(`Enviar as ${list.length} obra(s) da fila agora, uma de cada vez? Dica: com o automático ligado isso acontece sozinho.`)) return;
      startRun(list);
    } catch (e) { toast(e.message); }
  };

  /* ---------- histórico ---------- */
  const HIST_CHIPS = [["", "Tudo"], ["ok", "Enviados"], ["warn", "Avisos"], ["req", "Pedidos"]];
  let histFilter = "";
  function openHistory() {
    current = { tab: "historico" }; pickGroup = null;
    setView("history", "Histórico", true); navCurrent("");
    $("hist-chips").innerHTML = "";
    HIST_CHIPS.forEach(([k, label]) => {
      const b = el("button", { type: "button", textContent: label }); b.setAttribute("role", "tab"); b.setAttribute("aria-selected", String(histFilter === k));
      b.onclick = () => { histFilter = k; openHistory(); }; $("hist-chips").append(b);
    });
    renderHistory();
  }
  function renderHistory() {
    const lines = logLines().map((l) => { const m = /^(\S+) (\S+) (.*)$/.exec(l); const text = redact(m ? m[3] : l); return { day: m ? m[1] : "", time: m ? m[2].slice(0, 5) : "", text, kind: activityKind(text) }; });
    // Resumo de hoje (pelos registros de envio, que têm os números certos).
    const k = dayKey(), today = records().filter((r) => dayKey(r.at) === k);
    const warns = lines.filter((l) => l.day === new Date().toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) && l.kind === "warn").length;
    $("hist-summary").innerHTML = "";
    $("hist-summary").append(
      el("div", {}, el("strong", { textContent: today.reduce((n, r) => n + r.added, 0).toLocaleString("pt-BR") }), el("span", { textContent: "capítulos hoje" })),
      el("div", {}, el("strong", { textContent: String(new Set(today.map((r) => r.id)).size) }), el("span", { textContent: "obras hoje" })),
      el("div", {}, el("strong", { textContent: String(warns) }), el("span", { textContent: "avisos hoje" })));
    const shown = lines.filter((l) => !histFilter || l.kind === histFilter);
    const box = $("hist-list"); box.innerHTML = "";
    $("hist-empty").hidden = shown.length > 0;
    const todayKey = new Date().toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
    const y = new Date(); y.setDate(y.getDate() - 1);
    const yKey = y.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
    let day = null, ol = null;
    shown.slice(0, 300).forEach((l) => {
      if (l.day !== day) {
        day = l.day;
        const count = shown.filter((x) => x.day === day).length;
        box.append(el("div", { className: "section-head" }, el("h2", { className: "caption", textContent: day === todayKey ? "Hoje" : day === yKey ? "Ontem" : day }), el("span", { className: "muted", textContent: `${count} registro${count === 1 ? "" : "s"}` })));
        ol = el("ol", { className: "activity" }); box.append(ol);
      }
      ol.append(el("li", { className: l.kind }, el("time", { textContent: l.time }), el("span", { textContent: l.text })));
    });
  }
  $("hist-copy").onclick = async () => {
    const text = redact(logLines().join("\n"));
    try { await navigator.clipboard.writeText(text); toast("Histórico copiado."); }
    catch (_) { $("json-title").textContent = "Histórico de envios"; $("json-body").textContent = text || "Vazio."; $("json-dialog").showModal(); }
  };
  $("hist-clear").onclick = () => {
    if (!confirm("Apagar o histórico guardado neste celular? Os envios e o site não mudam.")) return;
    logMemo = []; logDirty = true; flushNow();
    renderHistory(); renderActivity(); toast("Histórico apagado.");
  };

  /* ---------- chave e configurações ---------- */
  $("form-token-inline").onsubmit = (e) => {
    e.preventDefault();
    const v = $("token-inline").value.trim();
    if (v.length < 20) { toast("Essa chave parece curta demais."); return; }
    state.token = v; save(); $("token-card").hidden = hasKey(); $("token-inline").value = ""; toast("Chave salva."); route();
  };
  $("open-settings").onclick = () => go("#/ajustes");
  /** Formatos que o automático puxa: toque liga ou desliga; ele religa sozinho com a escolha. */
  function renderFormats() {
    const box = $("fmt-set"); box.innerHTML = "";
    PULL_FORMATS.forEach(([k, label]) => {
      const on = state.auto.formats.includes(k), b = el("button", { type: "button", textContent: label });
      b.setAttribute("aria-pressed", String(on));
      b.onclick = () => {
        const next = on ? state.auto.formats.filter((x) => x !== k) : state.auto.formats.concat(k);
        if (!next.length) { toast("Deixe pelo menos um formato marcado."); return; }
        state.auto.formats = next; save(); renderFormats(); applyToAuto(`${label} ${on ? "desligado" : "ligado"}: o automático religa com a mudança.`);
      };
      box.append(b);
    });
  }
  function openSettings() {
    renderFormats();
    current = { tab: "ajustes" }; pickGroup = null;
    setView("settings", "Ajustes", true); navCurrent("");
    $("token").value = state.token; $("token2").value = state.token2 || ""; $("site-url-2").value = state.site;
    $("api-base").value = state.mediocreApi || ""; $("mauth-input").value = ""; $("mauth-pass").value = ""; $("mauth-email").value = (state.mauth && state.mauth.email) || ""; try { $("mauth-snippet").value = MAUTH_SNIPPET; } catch (_) { /* ok */ } renderMauth();
    $("account").textContent = state.session && state.session.mode === "email" ? `Conectado como ${state.session.email}.` : "Conectado com código do painel.";
    $("app-version").textContent = `Versão ${window.BM_VERSION || "de teste"}. Envio ${NATIVE ? "nativo: continua com o app fechado" : "pela tela"}; o ritmo é o de Velocidade.`;
    $("open-battery").hidden = $("battery-hint").hidden = !NATIVE;
    renderAutoSwitches(); renderSpeed(); renderWheelSettings();
  }
  /** Duração aproximada de um ciclo (cada capítulo leva ~2,5 s para buscar, mais ~2 s por 5 para publicar no site). */
  function cycleSeconds(c) { return c.batches * Math.round(c.batch * 2.5 + Math.ceil(c.batch / 5) * 2) + Math.max(0, c.batches - 1) * c.gap + c.pause; }
  function renderSpeed() {
    document.querySelectorAll("[data-speed]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.speed === state.speed)));
    const c = state.cycle, cyc = state.speed !== "safe";
    $("cycle-box").hidden = !cyc;
    ["batch", "gap", "batches", "pause"].forEach((k) => { const i = $(`cy-${k}`); if (document.activeElement !== i) i.value = String(c[k]); });
    const per = c.batch * c.batches, secs = cycleSeconds(c);
    const dur = (x) => (x >= 60 && x % 60 === 0 ? `${x / 60} min` : mmss(x));
    $("speed-hint").textContent = cyc
      ? `${c.batches === 1 ? `Pega ${c.batch} de uma vez, manda ao site` : `Pega ${c.batch}, espera ${c.gap} s${c.batches > 2 ? `, pega mais ${c.batch}, espera ${c.gap} s` : ""}, pega mais ${c.batch}${c.batches > 3 ? ` (${c.batches} lotes)` : ""}`} e pausa ${dur(c.pause)}. São ${per} capítulos a cada ~${dur(secs)}, uns ${Math.round(per * 3600 / secs)} por hora. As páginas de um capítulo baixam enquanto o próximo pede à API. Se a MediocreScan recusar, o app espera, e os lotes diminuem sozinhos (de 5 em 5) e voltam depois de 1 h sem recusa; se recusar sempre, use "Segura".`
      : "1 pedido por minuto à MediocreScan e 5 capítulos a cada 1 min 12 s (uns 60 por hora, o ritmo antigo).";
  }
  const CYCLE_LIMITS = { batch: [1, 30], gap: [0, 600], batches: [1, 20], pause: [0, 3600] };
  ["batch", "gap", "batches", "pause"].forEach((k) => {
    const i = $(`cy-${k}`);
    i.onchange = () => {
      const [lo, hi] = CYCLE_LIMITS[k], v = Math.round(Number(i.value));
      state.cycle[k] = Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : state.cycle[k];
      i.value = String(state.cycle[k]); save(); renderSpeed(); applyToAuto("Ritmo salvo: o automático religa com ele.");
    };
  });
  $("cy-reset").onclick = () => { state.cycle = Object.assign({}, CYCLE_DEFAULT); save(); renderSpeed(); applyToAuto("Ritmo padrão: o automático religa com ele."); };
  /** Rodízio: quantas obras ao mesmo tempo e quantos capítulos cada uma recebe por vez (0 = até acabar). */
  const WHEEL_LIMITS = { works: [1, 30], perWork: [0, 1000] };
  function renderWheelSettings() {
    const a = state.auto, n = a.works, per = a.perWork;
    $("wh-works").value = String(n); $("wh-per").value = String(per);
    $("sw-firstpass").hidden = n > 1;
    const lote = state.speed === "safe" ? 5 : state.cycle.batch;
    $("wheel-hint").textContent = n <= 1
      ? `Uma obra da fila de cada vez, até o fim. Quando ela não enche o lote de ${lote}, entram junto as obras do site que ganharam capítulos e a próxima da fila. Ponha 2 ou mais para dividir os lotes entre várias obras.`
      : `O lote de ${lote} é dividido entre as ${n} obras: ${lote >= n ? `${Math.floor(lote / n)}${lote % n ? " ou mais" : ""} capítulo${Math.floor(lote / n) === 1 && !(lote % n) ? "" : "s"} de cada` : `1 capítulo de cada, ${lote} por lote, em roda`}. `
        + (per > 0 ? `Cada obra recebe ${per} capítulos e dá a vez para a próxima da fila; o resto dela vem na próxima vez. ` : "Cada obra fica até receber tudo o que falta. ")
        + "Pedidas por leitores e obras que ganharam capítulos entram primeiro. Para mandar uma obra específica, abra a obra e toque em Enviar agora.";
  }
  ["works", "perWork"].forEach((k) => {
    const i = $(k === "works" ? "wh-works" : "wh-per");
    i.onchange = () => {
      const [lo, hi] = WHEEL_LIMITS[k], v = Math.round(Number(i.value));
      state.auto[k] = Number.isFinite(v) && i.value !== "" ? Math.max(lo, Math.min(hi, v)) : state.auto[k];
      save(); renderWheelSettings(); applyToAuto("Rodízio salvo: o automático religa com ele.");
    };
  });
  $("wh-reset").onclick = () => { state.auto.works = 1; state.auto.perWork = 0; state.auto.firstPass = 0; save(); renderWheelSettings(); applyToAuto("Rodízio padrão: o automático religa com ele."); };
  /** Religa o que estiver rodando no automático para valer a configuração nova. */
  function applyToAuto(msg) {
    if (autoRunning() && NATIVE) { restartAuto = true; Native.stopJob().catch(() => {}); toast(msg || "Aplicando: o automático religa com a configuração nova."); }
  }
  document.querySelectorAll("[data-speed]").forEach((b) => {
    b.onclick = () => { state.speed = b.dataset.speed; save(); renderSpeed(); applyToAuto(); };
  });
  function renderAutoSwitches() {
    document.querySelectorAll("[data-auto]").forEach((sw) => {
      const k = sw.dataset.auto, on = k === "firstPass" ? state.auto.firstPass > 0 : Boolean(state.auto[k]);
      sw.setAttribute("aria-checked", String(on));
    });
  }
  let restartAuto = false;
  document.querySelectorAll("[data-auto]").forEach((sw) => {
    sw.onclick = () => {
      const k = sw.dataset.auto;
      if (k === "firstPass") state.auto.firstPass = state.auto.firstPass > 0 ? 0 : 10; else state.auto[k] = !state.auto[k];
      save(); renderAutoSwitches();
      // Com o automático ligado, religa com as opções novas (ele termina o passo atual antes).
      applyToAuto();
    };
  });
  $("open-battery").onclick = () => { if (Native) Native.openAppSettings().catch(() => toast("Abra Configurações → Aplicativos → BM Estúdio → Bateria.")); };
  $("form-settings").onsubmit = (e) => {
    e.preventDefault();
    state.token = $("token").value.trim(); state.token2 = $("token2").value.trim(); state.site = normalizeSite($("site-url-2").value) || DEFAULT_SITE;
    { const v = $("api-base").value.trim(); state.mediocreApi = /^https?:\/\//i.test(v) ? v.replace(/\/+$/, "") : ""; }
    save(); $("token-card").hidden = hasKey(); $("who").textContent = whoText();
    if (autoRunning()) applyToAuto("Ajustes salvos: o automático religa com eles."); else toast("Ajustes salvos.");
  };
  function renderMauth() {
    const m = state.mauth, on = Boolean(m && m.refreshToken);
    const st = $("mauth-status"); if (st) st.textContent = on ? `Você entrou${m.email ? ` como ${m.email}` : ""}. O app renova o acesso sozinho.` : "Você ainda não entrou na MediocreScan.";
    const out = $("mauth-out"); if (out) out.hidden = !on;
  }
  /**
   * Login por e-mail e senha no backend do site (api.laranjatoons.com/auth/login). No celular passa pelo nativo
   * (sem CORS); no preview usa fetch direto. Guarda a chave de renovação; o app renova o token de acesso sozinho.
   */
  async function mediocreLogin(email, password) {
    let status, body;
    try {
      if (Native && Native.mediocreLogin) {
        const r = await Native.mediocreLogin({ base: apiOrigin(), email: email, senha: password });
        status = r.status; body = typeof r.body === "string" ? r.body : "";
      } else {
        const r = await fetch(apiOrigin() + "/auth/login", {
          method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ email: email, senha: password })
        });
        status = r.status; body = await r.text();
      }
    } catch (e) { throw new Error("Sem internet ou a MediocreScan não respondeu."); }
    let j = null;
    try { j = body ? JSON.parse(body) : null; } catch (_) { /* resposta não-JSON */ }
    const d = (j && j.data) || j || {};
    const token = d.token || d.access_token || (j && (j.token || j.access_token));
    const refresh = d.refresh_token || (j && j.refresh_token);
    if (status < 200 || status >= 300 || !refresh) {
      if (status === 401 || status === 400) throw new Error("E-mail ou senha errados.");
      if (status === 403) throw new Error("Essa conta não tem senha. Crie uma em laranjatoons.com/entrar → \"Esqueci minha senha\".");
      if (status === 429) throw new Error("Muitas tentativas. Espere um pouco e tente de novo.");
      const msg = (d && typeof d.message === "string" && d.message.trim()) || (j && typeof j.message === "string" && j.message.trim());
      throw new Error(msg || ("Não deu para entrar" + (status ? ` (${status})` : ".")));
    }
    const exp = jwtExpMs(token);
    adoptMauth({ refreshToken: refresh, idToken: token || "", idExp: exp > 0 ? exp : Date.now() + 50 * 60000, email: (d && d.email) || email }, false);
    pushMauth();
  }
  $("mauth-login").onclick = async () => {
    const email = $("mauth-email").value.trim(), pass = $("mauth-pass").value;
    if (!email || !pass) { toast("Digite o e-mail e a senha."); return; }
    const btn = $("mauth-login"), old = btn.textContent; btn.disabled = true; btn.textContent = "Entrando...";
    try {
      await mediocreLogin(email, pass);
      $("mauth-pass").value = ""; $("token-card").hidden = hasKey(); renderMauth();
      toast("Login feito! O app renova o acesso sozinho.");
    } catch (e) { toast(String((e && e.message) || e)); }
    finally { btn.disabled = false; btn.textContent = old; }
  };
  $("mauth-save").onclick = () => {
    const p = parseLogin($("mauth-input").value);
    if (!p) { toast("Não reconheci o login. Cole a chave de renovação que o texto mostrou."); return; }
    state.mauth = { at: Date.now(), refreshToken: p.refreshToken, idToken: "", idExp: 0, email: p.email || "" };
    save(); pushMauth(); $("mauth-input").value = ""; $("token-card").hidden = hasKey(); renderMauth();
    toast("Login salvo. O app vai renovar o acesso sozinho.");
  };
  $("mauth-out").onclick = () => { state.mauth = null; state.mauthOut = Date.now(); save(); pushMauth(); renderMauth(); $("token-card").hidden = hasKey(); toast("Saiu do login da MediocreScan."); };
  $("mauth-copy").onclick = async () => {
    try { await navigator.clipboard.writeText(MAUTH_SNIPPET); toast("Texto copiado. Cole no Console do computador."); }
    catch (_) { try { $("mauth-snippet").select(); } catch (e) { /* ok */ } toast("Selecionei o texto; copie com Ctrl+C."); }
  };
  $("logout").onclick = () => {
    if (busy()) { toast("Pare o envio antes de sair."); return; }
    state.session = null; save(); $("code").value = ""; show("login");
  };

  /** Um pedido de "plan" serve o painel, o aviso da fila e o contador de pedidos ao mesmo tempo. */
  let planMemo = null;
  function freshPlan() {
    if (planMemo && Date.now() - planMemo.at < 4000) return planMemo.p;
    const p = engine.plan();
    planMemo = { at: Date.now(), p };
    p.catch(() => { planMemo = null; });
    return p;
  }
  async function checkQueueDot() {
    try {
      const p = await freshPlan();
      setPanelNumbers(Number(p.queueTotal) || (p.queue || []).length, Number(p.requestsWaiting) || 0);
      setRequestBadge(Number(p.requestsWaiting) || 0);
      renderAuto();
    } catch (_) { /* sem aviso */ }
  }
  function setRequestBadge(n) {
    const b = $("requests-count"); b.hidden = n <= 0; b.textContent = n > 99 ? "99+" : String(n);
    $("open-requests").setAttribute("aria-label", n > 0 ? `Pedidos dos leitores: ${n} esperando` : "Pedidos dos leitores");
  }

  /* ---------- início ---------- */
  /** Cartão "continuar envio": com auto=true continua sozinho em 8 s (o Android encerrou o app há pouco). */
  function showResumeCard(onGo, auto) {
    $("resume-card").hidden = false;
    let timer = null; $("resume-go").textContent = "Continuar envio";
    const go = () => { clearInterval(timer); $("resume-card").hidden = true; if (!busy()) onGo(); };
    $("resume-go").onclick = go;
    $("resume-dismiss").onclick = () => { clearInterval(timer); $("resume-card").hidden = true; $("resume-go").textContent = "Continuar envio"; };
    if (auto) {
      log("O app reiniciou durante o envio. Continuando sozinho…");
      let left = 8;
      const tick = () => { $("resume-go").textContent = `Continuando em ${left} s`; if (left-- <= 0) go(); };
      tick(); timer = setInterval(tick, 1000);
    }
  }
  function describeJob(job) {
    if (job.type === "auto") return "o modo automático";
    if (job.type === "chapters") return `${job.title || `obra ${job.workId}`} (${(job.capIds || []).length} capítulo(s))`;
    const works = job.works || [], i = Math.max(0, Number(job.index) || 0), first = works[i] || {};
    return `${Math.max(0, works.length - i)} obra(s), começando por ${first.title || `obra ${first.id || ""}`}`;
  }
  /** Ao abrir: se um envio foi cortado (app fechado, atualizado ou encerrado pelo Android), oferece continuar. */
  async function checkResume(nat) {
    if (mangaAdded) { mangaAdded = false; log("Mangás ligados no automático (Ajustes → Formatos)."); if (autoRunning()) applyToAuto("Mangás ligados: o automático religa para puxar os Mangás também."); }
    if (busy()) return;
    // Automático: o Android fechou o app com ele ligado (ou o app foi atualizado): religa sem perguntar.
    if (nat && nat.job && !nat.running && nat.job.type === "auto") { log("O Android fechou o app com o automático ligado. Religando…"); state.auto.on = true; save(); startNative(Object.assign({}, nat.job, autoJob())); return; }
    if (NATIVE && state.auto.on && !(nat && nat.job)) { log("Automático religado ao abrir o app."); startAuto(true); return; }
    // Motor nativo: o trabalho guardado no celular continua exatamente de onde parou.
    if (nat && nat.job && !nat.running) {
      const job = nat.job, what = describeJob(job);
      log(`Envio interrompido (${what}): o Android encerrou o app antes de terminar.`);
      $("resume-text").innerHTML = "";
      $("resume-text").append(el("strong", { textContent: "O envio parou no meio." }),
        document.createTextNode(` O Android encerrou o app durante o envio de ${what}. Os capítulos que já foram não são enviados de novo.`));
      showResumeCard(() => startNative(job), Date.now() - (Number(nat.beat) || 0) < AUTO_RESUME_MS);
      return;
    }
    if (NATIVE) clearRun(); // marca da versão antiga (envio pela tela) não vale mais
    const cut = NATIVE ? null : interruptedRun();
    if (cut) { log(`Envio interrompido (${cut.what}): o app foi fechado, atualizado ou encerrado pelo Android antes de terminar.`); clearRun(); }
    // Sem envio cortado, a fila aparece no Painel (sem cartão extra no topo).
    if (!cut) return;
    try {
      const p = await engine.plan();
      const items = p.items || []; const n = (p.queue || []).length;
      if (!n || busy()) return;
      const titles = new Map(items.map((i) => [i.id, i.title]));
      const list = p.queue.map((id) => ({ id, title: titles.get(id) || `Obra ${id}` }));
      $("resume-text").innerHTML = "";
      $("resume-text").append(el("strong", { textContent: cut ? "O envio parou no meio." : `${n} obra(s) esperando na fila do site.` }),
        document.createTextNode(cut ? ` O app foi fechado ou atualizado durante o envio. ${n} obra(s) continuam na fila, começando por ${list[0].title}. Os capítulos que já foram não são enviados de novo.` : ` Começando por ${list[0].title}. Os capítulos que já estão no site não são enviados de novo.`));
      showResumeCard(() => startRun(list), Boolean(cut && Date.now() - cut.at < AUTO_RESUME_MS));
    } catch (_) { /* sem aviso */ }
  }

  function enterMain() {
    show("main"); $("who").textContent = whoText(); $("token-card").hidden = hasKey();
    if (!location.hash || location.hash === "#/inicio") location.hash = "#/painel"; else route();
    checkQueueDot();
    // Abrir o app com o automático rodando também pede a revisão das obras do site (se a última foi há mais de 1 h).
    if (NATIVE) syncNative().then((r) => { if (!nativeRunning) checkResume(r); else { askReview(false); checkAutoFormats(r && r.job); } }); else checkResume();
  }
  if (state.session) enterMain(); else show("login");
  // Renova a sessão antes de vencer (durante um envio nativo quem renova é o serviço).
})();
