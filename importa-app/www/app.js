/* BA Importa — copia as obras da MediocreScan que estão no Better Mangá (bettermanga.net, lidas no Supabase dele,
 * só leitura) para o Better Anime (betteranime.org, MySQL). Nada é pedido à MediocreScan: capa, sinopse e as
 * páginas de cada capítulo vêm prontas do Better Mangá, então não há espera entre os pedidos. */
(() => {
  "use strict";

  const SITE = "https://betteranime.org";
  const INGEST = `${SITE}/api/public/mediocre-ingest`;
  // Better Mangá: leitura pública (as mesmas regras de quem visita o site). O app nunca grava lá.
  const BM_REST = "https://olaqyjeicgopgolgidig.supabase.co/rest/v1";
  const BM_KEY = "sb_publishable_SJco4f_-TAVlgsJkGNIhNQ_VI40Ubey";
  const STORE = "ba-importa-v1";
  const PARALLEL = 3;      // pedidos de capítulos ao mesmo tempo para o Better Anime
  const PER_CALL = 5;      // capítulos por pedido (limite do site)
  const CAP_PAGE = 250;    // capítulos lidos por vez no Better Mangá

  const $ = (id) => document.getElementById(id);
  const load = () => { try { return JSON.parse(localStorage.getItem(STORE) || "{}"); } catch (_) { return {}; } };
  let state = Object.assign({ code: "" }, load());
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (_) { /* sem armazenamento */ } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fmt = (n) => Number(n || 0).toLocaleString("pt-BR");
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props || {}); kids.flat().forEach((k) => k != null && e.append(k)); return e; };

  function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 4000); }
  function log(msg) {
    const li = el("li", { textContent: `${new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })} · ${msg}` });
    $("log").prepend(li);
    while ($("log").children.length > 300) $("log").lastChild.remove();
  }

  function withTimeout(p, ms) {
    return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error("tempo esgotado")), ms); p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); }); });
  }

  class AuthError extends Error {}
  class Stopped extends Error {}
  let stopWanted = false;
  const checkStop = () => { if (stopWanted) throw new Stopped("parado"); };

  /* ---------- Better Anime ---------- */
  async function ba(body, code) {
    let wait = 3000;
    for (let attempt = 0; ; attempt++) {
      checkStop();
      let r, text = "";
      try {
        r = await withTimeout(fetch(INGEST, { method: "POST", headers: { "content-type": "application/json", "x-ingest-token": code || state.code }, body: JSON.stringify(body) }), 120_000);
        text = await r.text();
      } catch (e) {
        if (attempt >= 6) throw new Error("Sem conexão com o Better Anime.");
        setSub(`Sem conexão com o Better Anime. Tentando de novo em ${Math.round(wait / 1000)} s…`);
        await sleep(wait); wait = Math.min(wait * 2, 60_000); continue;
      }
      let j = null; try { j = JSON.parse(text); } catch (_) { /* resposta que não é JSON */ }
      if (r.status === 401 || r.status === 403) throw new AuthError((j && j.error) || "Código de envio recusado.");
      if (r.ok && j) return j;
      // Página de bloqueio do firewall, servidor ocupado ou erro passageiro: espera e tenta de novo.
      const temp = !j || r.status === 429 || r.status >= 500;
      if (temp && attempt < 6) {
        setSub(`${!j ? "O site respondeu uma página em vez dos dados" : `Site ocupado (erro ${r.status})`}. Tentando de novo em ${Math.round(wait / 1000)} s…`);
        await sleep(wait); wait = Math.min(wait * 2, 60_000); continue;
      }
      throw new Error((j && j.error) || (!j ? "O site respondeu uma página em vez dos dados (pode ser o firewall da hospedagem)." : `Erro ${r.status} no Better Anime.`));
    }
  }

  /* ---------- Better Mangá (só leitura) ---------- */
  async function bm(path) {
    let wait = 2000;
    for (let attempt = 0; ; attempt++) {
      checkStop();
      try {
        const r = await withTimeout(fetch(`${BM_REST}/${path}&apikey=${BM_KEY}`, { method: "GET", headers: { apikey: BM_KEY, Accept: "application/json" } }), 60_000);
        if (r.ok) return await r.json();
        if (r.status < 500 && r.status !== 429) throw new Error(`Better Mangá respondeu erro ${r.status}.`);
      } catch (e) {
        if (e instanceof Stopped) throw e;
        if (attempt >= 5) throw new Error(`Não deu para ler o Better Mangá: ${e.message}`);
      }
      if (attempt >= 5) throw new Error("Não deu para ler o Better Mangá.");
      await sleep(wait); wait = Math.min(wait * 2, 30_000);
    }
  }

  async function bmSeries() {
    const out = [];
    for (let off = 0; off < 20000; off += 1000) {
      const page = await bm(`series?select=id,source_mediocre_id,title,alt_titles,synopsis,cover_url,banner_url,kind,status,genres,age_rating,chapter_count,latest_chapter_number&source_mediocre_id=not.is.null&published=eq.true&order=id.asc&limit=1000&offset=${off}`);
      page.forEach((s) => { const mid = Number(s.source_mediocre_id); if (Number.isSafeInteger(mid) && mid > 0) out.push(Object.assign(s, { mid })); });
      if (page.length < 1000) break;
    }
    return out;
  }

  async function bmChapters(seriesId) {
    const out = [];
    for (let off = 0; off < 100000; off += CAP_PAGE) {
      const page = await bm(`chapters?select=number,title,pages,content&series_id=eq.${encodeURIComponent(seriesId)}&published=eq.true&order=number.asc&limit=${CAP_PAGE}&offset=${off}`);
      out.push(...page);
      setSub(`Lendo capítulos no Better Mangá: ${fmt(out.length)}`);
      if (page.length < CAP_PAGE) break;
    }
    return out;
  }

  /** Quantos capítulos cada obra (pelo ID da MediocreScan) já tem no Better Anime. */
  async function baCounts() {
    const map = new Map();
    for (let page = 1; page <= 1000; page++) {
      const r = await ba({ action: "site_list", filter: "mediocre", page });
      (r.items || []).forEach((m) => { if (m.source_mediocre_id) map.set(Number(m.source_mediocre_id), Number(m.chapter_count_total ?? m.chapter_count ?? 0)); });
      setSub(`Conferindo o Better Anime: ${fmt(map.size)} obras`);
      if (!r.items || r.items.length < (r.pageSize || 30)) break;
    }
    return map;
  }

  /* ---------- obras ---------- */
  let works = [], filter = "falta", busyId = null, running = false, checking = false;
  // Faltando = capítulos do Better Mangá − os sem página (nada a copiar) − os que o Better Anime já tem.
  const missing = (w) => Math.max(0, (Number(w.chapter_count) || 0) - (w.noPages || 0) - (w.have < 0 ? 0 : w.have));
  const shown = () => {
    const q = $("q").value.trim().toLowerCase();
    return works.filter((w) => (filter === "todas" || (filter === "falta" ? missing(w) > 0 || w.have < 0 : missing(w) === 0 && w.have >= 0))
      && (!q || w.title.toLowerCase().includes(q) || String(w.mid) === q));
  };

  function summary() {
    const total = works.length, ok = works.filter((w) => w.have >= 0 && missing(w) === 0).length;
    const miss = works.reduce((n, w) => n + missing(w), 0);
    $("s-works").textContent = fmt(total); $("s-ok").textContent = fmt(ok); $("s-miss").textContent = fmt(miss);
    const pct = total ? Math.floor((ok / total) * 100) : 0;
    $("pct").textContent = `${pct}%`;
    $("ring-fg").style.strokeDashoffset = String(327 - (327 * pct) / 100);
    $("btn-all").disabled = running || checking || !works.some((w) => missing(w) > 0 || w.have < 0);
  }

  function metaText(w) {
    const m = missing(w);
    if (w.error && m > 0) return el("span", { className: "err", textContent: w.error });
    if (w.have < 0) return [el("span", { className: "miss", textContent: `${fmt(w.chapter_count)} cap.` }), " · ainda não está no Better Anime"];
    if (m > 0) return [el("span", { className: "miss", textContent: `faltam ${fmt(m)}` }), ` · ${fmt(w.have)} de ${fmt(w.chapter_count)} no Better Anime`];
    return [el("span", { className: "done", textContent: "em dia" }), ` · ${fmt(w.have)} capítulos${w.noPages ? ` (${fmt(w.noPages)} sem páginas no Better Mangá)` : ""}`];
  }

  function render() {
    const list = shown(), ul = $("list");
    ul.innerHTML = "";
    const frag = document.createDocumentFragment();
    list.slice(0, 400).forEach((w) => {
      const img = w.cover_url ? el("img", { src: w.cover_url, alt: "", loading: "lazy", referrerPolicy: "no-referrer" }) : el("div", { className: "noimg" });
      const go = el("button", { type: "button", className: "go", textContent: busyId === w.mid ? "Copiando" : missing(w) > 0 || w.have < 0 ? "Copiar" : "Conferir" });
      go.onclick = () => { if (!running && !checking) runList([w]); };
      const pct = w.chapter_count ? Math.min(100, (Math.max(0, w.have) / Math.max(1, w.chapter_count - (w.noPages || 0))) * 100) : 0;
      const li = el("li", { className: `item${busyId === w.mid ? " busy" : ""}` }, img,
        el("div", { className: "info" }, el("p", { className: "t", textContent: w.title }), el("p", { className: "m" }, metaText(w)), el("div", { className: "pbar" }, el("i", { style: `width:${pct}%` }))), go);
      li.dataset.mid = String(w.mid);
      frag.append(li);
    });
    ul.append(frag);
    $("empty").hidden = list.length > 0;
    $("empty").textContent = !works.length ? "Toque em Conferir para ver as obras." : filter === "falta" ? "Nada faltando: tudo do Better Mangá já está no Better Anime." : "Nenhuma obra aqui.";
    summary();
  }
  function repaintOne(w) {
    const li = $("list").querySelector(`li[data-mid="${w.mid}"]`);
    if (!li) return;
    li.classList.toggle("busy", busyId === w.mid);
    const m = li.querySelector(".m"); m.innerHTML = ""; m.append(...[].concat(metaText(w)));
    li.querySelector(".go").textContent = busyId === w.mid ? "Copiando" : missing(w) > 0 || w.have < 0 ? "Copiar" : "Conferir";
    const bar = li.querySelector(".pbar i");
    if (bar) bar.style.width = `${w.chapter_count ? Math.min(100, (Math.max(0, w.have) / Math.max(1, w.chapter_count - (w.noPages || 0))) * 100) : 0}%`;
    summary();
  }

  const setStatus = (t) => { $("status").textContent = t; };
  const setSub = (t) => { $("sub").textContent = t; };
  const setBar = (f) => { $("bar").style.width = `${Math.max(0, Math.min(1, f)) * 100}%`; };

  async function check() {
    if (checking) return;
    checking = true; stopWanted = false; ui();
    try {
      setStatus("Lendo as obras do Better Mangá…"); setBar(0.05);
      const list = await bmSeries();
      setStatus("Conferindo o que já está no Better Anime…"); setBar(0.4);
      const have = await baCounts();
      const np = (live && live.noPages) || {};
      works = list.map((s) => Object.assign(s, { have: have.has(s.mid) ? have.get(s.mid) : -1, noPages: Number(np[String(s.mid)] || 0) }));
      works.sort((a, b) => missing(b) - missing(a) || a.title.localeCompare(b.title, "pt-BR"));
      setBar(1);
      const miss = works.reduce((n, w) => n + missing(w), 0);
      setStatus(miss ? `${fmt(works.filter((w) => missing(w) > 0 || w.have < 0).length)} obras com ${fmt(miss)} capítulos para copiar.` : "Tudo em dia: nada para copiar.");
      setSub(`${fmt(works.length)} obras da MediocreScan no Better Mangá`);
      log(`Conferido: ${fmt(works.length)} obras, ${fmt(miss)} capítulos faltando.`);
    } catch (e) { fail(e); }
    finally { checking = false; ui(); render(); if (running && live) applyLive(live); }
  }

  /* ---------- cópia: serviço nativo em segundo plano ---------- */
  const Native = (() => {
    const C = window.Capacitor;
    if (!C || typeof C.isNativePlatform !== "function" || !C.isNativePlatform()) return null;
    const reg = (window.capacitorExports && window.capacitorExports.registerPlugin) || C.registerPlugin;
    try { return reg ? reg("Importa") : (C.Plugins && C.Plugins.Importa) || null; } catch (_) { return (C.Plugins && C.Plugins.Importa) || null; }
  })();
  let live = null;
  const hhmm = (t) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  function showAuto(st) {
    const on = Boolean(st && st.auto);
    $("auto").checked = on;
    if (st && st.interval) $("interval").value = String(st.interval);
    const info = $("auto-info");
    const next = st && Number(st.nextAt);
    info.classList.toggle("on", on);
    info.textContent = !on ? "Confere tudo de novo sozinha, mesmo com tudo publicado, e copia o que aparecer."
      : st && st.running ? `Ligada. Depois desta volta, confere de novo a cada ${$("interval").selectedOptions[0].textContent}.`
      : next ? `Ligada. Próxima revisão às ${hhmm(next)}. Funciona com o app fechado.` : "Ligada.";
  }

  function applyLive(st) {
    if (!st) return;
    live = st;
    showAuto(st);
    const isRun = st.running === true;
    running = isRun;
    // Capítulos que cada obra tem agora no Better Anime (o serviço confere depois de cada obra).
    const have = st.have || {}, errs = st.errors || {}, np = st.noPages || {};
    works.forEach((w) => {
      const k = String(w.mid);
      if (have[k] !== undefined) w.have = Number(have[k]);
      w.error = errs[k] || "";
      w.noPages = Number(np[k] || 0);
    });
    busyId = isRun && st.currentMid ? Number(st.currentMid) : null;
    if (isRun && st.currentMid) {
      // Obra atual: o total sobe ao vivo (o serviço só confere o número exato no fim de cada obra).
      const w = works.find((x) => x.mid === Number(st.currentMid));
      if (w) { if (w._start === undefined) w._start = Math.max(0, w.have); w.have = w._start + (Number(st.curDone) || 0); }
    }
    works.forEach((w) => { if (w.mid !== busyId) delete w._start; });
    setStatus(st.status || "");
    setSub(!isRun && st.auto && Number(st.nextAt) ? `Próxima revisão automática às ${hhmm(Number(st.nextAt))}.` : st.sub || "");
    const tot = Number(st.capsTotal) || 0, done = Number(st.capsDone) || 0;
    setBar(tot ? done / tot : st.phase === "pronto" ? 1 : 0.05);
    // Cartão "copiando agora"
    $("now").hidden = !isRun || !st.currentTitle;
    if (isRun && st.currentTitle) {
      $("now-title").textContent = st.currentTitle;
      if ($("now-cover").getAttribute("src") !== st.currentCover) { $("now-cover").src = st.currentCover || ""; $("now-bg").style.backgroundImage = st.currentCover ? `url("${st.currentCover}")` : "none"; }
      const cd = Number(st.curDone) || 0, ct = Number(st.curTotal) || 0;
      $("now-bar").style.width = `${ct ? Math.min(100, (cd / ct) * 100) : 0}%`;
      $("now-sub").textContent = ct ? `${fmt(cd)} de ${fmt(ct)} capítulos desta obra` : "Lendo os capítulos no Better Mangá…";
      $("n-works").textContent = `${fmt(Math.min(Number(st.worksDone) + 1, Number(st.worksTotal) || 1))}/${fmt(st.worksTotal)}`;
      $("n-caps").textContent = fmt(st.capsAdded);
      const started = Number(st.startedAt) || Date.now(), mins = Math.max(0.5, (Date.now() - started) / 60000);
      const speed = Number(st.capsDone) / mins;
      $("n-speed").textContent = speed >= 1 ? fmt(Math.round(speed)) : "—";
      $("n-eta").textContent = speed >= 1 && tot > done ? eta((tot - done) / speed) : "—";
    }
    if (Array.isArray(st.log)) { const ol = $("log"); ol.innerHTML = ""; st.log.slice(0, 200).forEach((l) => ol.append(el("li", { textContent: l }))); }
    if (!isRun && st.phase === "erro" && /código/i.test(st.status || "")) { logout(st.status); return; }
    ui();
    // A lista só é redesenhada por inteiro quando muda de obra (e a cada 10 s): o resto atualiza só a obra atual.
    const now = Date.now();
    if (busyId !== applyLive.lastBusy || now - (applyLive.lastRender || 0) > 10000) { applyLive.lastBusy = busyId; applyLive.lastRender = now; render(); }
    else { const w = works.find((x) => x.mid === busyId); if (w) repaintOne(w); }
  }
  const eta = (m) => (m < 1 ? "< 1 min" : m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`);

  async function startCopy(list) {
    if (!Native) { toast("A cópia só roda no app instalado no celular."); return; }
    if (running) return;
    try {
      const mids = list && list.length && list.length < works.length ? list.map((w) => w.mid).join(",") : "";
      await Native.start({ code: state.code, mids });
      running = true; ui();
      setStatus("Começando a cópia…"); setSub("");
      log(list.length === 1 ? `Copiando "${list[0].title}".` : `Cópia de ${fmt(list.length)} obra(s) começou.`);
      checkBattery(true);
    } catch (e) { toast(e.message || "Não deu para começar."); }
  }
  async function runList(list) { return startCopy(list); }

  async function checkBattery(ask) {
    if (!Native || !Native.battery) return;
    try { const r = await Native.battery({ ask: Boolean(ask) }); $("btn-battery").hidden = r.free; } catch (_) { /* ok */ }
  }

  function fail(e) {
    if (e instanceof Stopped) { setStatus("Parado."); return; }
    if (e instanceof AuthError) { log(e.message); toast(e.message); logout(e.message); return; }
    setStatus(e.message || "Algo deu errado."); log(e.message || "erro");
  }

  function ui() {
    $("btn-stop").hidden = !running; $("btn-check").disabled = checking || running; $("btn-all").hidden = running; summary();
  }

  /* ---------- telas ---------- */
  function show(name) { $("login").hidden = name !== "login"; $("main").hidden = name !== "main"; }
  function logout(msg) { state.code = ""; save(); $("code").value = ""; show("login"); if (msg) { $("login-error").textContent = `${msg} Gere um código novo no painel.`; $("login-error").hidden = false; } }

  $("form-code").onsubmit = async (ev) => {
    ev.preventDefault();
    const code = $("code").value.trim();
    const btn = ev.target.querySelector("button");
    $("login-error").hidden = true;
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(code)) { $("login-error").textContent = "Esse código não parece certo. Copie de novo no painel."; $("login-error").hidden = false; return; }
    btn.disabled = true; btn.textContent = "Conferindo…";
    try {
      await ba({ action: "check", ids: [1] }, code);
      state.code = code; save(); show("main"); check();
    } catch (e) { $("login-error").textContent = e.message; $("login-error").hidden = false; }
    finally { btn.disabled = false; btn.textContent = "Entrar"; }
  };
  $("btn-out").onclick = () => { if (running) { toast("Pare a cópia antes de sair."); return; } if (confirm("Sair deste celular? Vai precisar do código de novo.")) logout(); };
  $("btn-check").onclick = check;
  $("btn-stop").onclick = () => { if (Native) Native.stop(); setSub("Parando depois do pedido atual…"); };
  $("btn-battery").onclick = () => checkBattery(true);
  async function setAuto() {
    if (!Native || !Native.setAuto) { toast("A revisão automática só roda no app instalado."); $("auto").checked = false; return; }
    const on = $("auto").checked, interval = Number($("interval").value) || 30;
    try {
      await Native.setAuto({ on, interval, code: state.code, mids: "" });
      log(on ? `Revisão automática ligada (a cada ${$("interval").selectedOptions[0].textContent}).` : "Revisão automática desligada.");
      if (on) checkBattery(true);
      await syncNative();
    } catch (e) { toast(e.message || "Não deu para mudar a revisão automática."); }
  }
  $("auto").onchange = setAuto;
  $("interval").onchange = () => { if ($("auto").checked) setAuto(); };
  $("btn-all").onclick = () => {
    const list = works.filter((w) => missing(w) > 0 || w.have < 0);
    if (!list.length) return;
    const caps = list.reduce((n, w) => n + missing(w), 0);
    if (!confirm(`Copiar ${fmt(list.length)} obra(s) com cerca de ${fmt(caps)} capítulo(s) do Better Mangá para o Better Anime?\n\nA cópia continua em segundo plano e cada obra vai até o último capítulo.`)) return;
    runList(list);
  };
  document.querySelectorAll(".tabs button").forEach((b) => { b.onclick = () => { filter = b.dataset.f; document.querySelectorAll(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b))); render(); }; });
  $("q").oninput = () => { clearTimeout(render.t); render.t = setTimeout(render, 150); };

  async function syncNative() {
    if (!Native) return;
    try {
      const r = await Native.status();
      if (r && r.state) applyLive(Object.assign({}, r.state, { running: r.running, auto: r.auto, interval: r.interval, nextAt: r.nextAt }));
      else if (r) { running = r.running; showAuto(r); ui(); }
    } catch (_) { /* ok */ }
  }
  if (Native && Native.addListener) { try { Native.addListener("state", (st) => applyLive(st)); } catch (_) { /* sem eventos: consulta a cada 3 s */ } }
  setInterval(() => { if (!document.hidden && state.code) syncNative(); }, 3000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && state.code) syncNative(); });

  if (state.code) { show("main"); syncNative().then(() => { if (!running) check(); else if (!works.length) check(); }); checkBattery(false); } else show("login");
})();
