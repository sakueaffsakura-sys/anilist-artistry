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
  let works = [], filter = "falta", busyId = null, running = false;
  const missing = (w) => Math.max(0, (Number(w.chapter_count) || 0) - (w.have < 0 ? 0 : w.have));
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
    $("btn-all").disabled = running || !works.some((w) => missing(w) > 0 || w.have < 0);
  }

  function metaText(w) {
    if (w.error) return el("span", { className: "err", textContent: w.error });
    const m = missing(w);
    if (w.have < 0) return [el("span", { className: "miss", textContent: `${fmt(w.chapter_count)} cap.` }), " · ainda não está no Better Anime"];
    if (m > 0) return [el("span", { className: "miss", textContent: `faltam ${fmt(m)}` }), ` · ${fmt(w.have)} de ${fmt(w.chapter_count)} no Better Anime`];
    return [el("span", { className: "done", textContent: "em dia" }), ` · ${fmt(w.have)} capítulos`];
  }

  function render() {
    const list = shown(), ul = $("list");
    ul.innerHTML = "";
    const frag = document.createDocumentFragment();
    list.slice(0, 400).forEach((w) => {
      const img = w.cover_url ? el("img", { src: w.cover_url, alt: "", loading: "lazy", referrerPolicy: "no-referrer" }) : el("div", { className: "noimg" });
      const go = el("button", { type: "button", className: "go", textContent: busyId === w.mid ? "Copiando" : missing(w) > 0 || w.have < 0 ? "Copiar" : "Conferir" });
      go.onclick = () => { if (!running) runList([w]); };
      const li = el("li", { className: `item${busyId === w.mid ? " busy" : ""}` }, img, el("div", { className: "info" }, el("p", { className: "t", textContent: w.title }), el("p", { className: "m" }, metaText(w))), go);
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
    summary();
  }

  const setStatus = (t) => { $("status").textContent = t; };
  const setSub = (t) => { $("sub").textContent = t; };
  const setBar = (f) => { $("bar").style.width = `${Math.max(0, Math.min(1, f)) * 100}%`; };

  async function check() {
    if (running) return;
    running = true; stopWanted = false; ui();
    try {
      setStatus("Lendo as obras do Better Mangá…"); setBar(0.05);
      const list = await bmSeries();
      setStatus("Conferindo o que já está no Better Anime…"); setBar(0.4);
      const have = await baCounts();
      works = list.map((s) => Object.assign(s, { have: have.has(s.mid) ? have.get(s.mid) : -1 }));
      works.sort((a, b) => missing(b) - missing(a) || a.title.localeCompare(b.title, "pt-BR"));
      setBar(1);
      const miss = works.reduce((n, w) => n + missing(w), 0);
      setStatus(miss ? `${fmt(works.filter((w) => missing(w) > 0 || w.have < 0).length)} obras com ${fmt(miss)} capítulos para copiar.` : "Tudo em dia: nada para copiar.");
      setSub(`${fmt(works.length)} obras da MediocreScan no Better Mangá`);
      log(`Conferido: ${fmt(works.length)} obras, ${fmt(miss)} capítulos faltando.`);
    } catch (e) { fail(e); }
    finally { running = false; ui(); render(); }
  }

  /** Dados da obra no formato que o Better Anime já entende (o mesmo do app Estúdio). */
  function workPayload(s, caps) {
    const genres = Array.isArray(s.genres) ? s.genres : [];
    const tags = genres.filter((g) => typeof g === "string" && g.trim()).map((g) => ({ tag_nome: g }));
    if (String(s.age_rating || "") === "18") tags.push({ tag_nome: "+18" });
    return {
      obr_id: s.mid, obr_nome: s.title, obr_descricao: s.synopsis || "", obr_imagem: s.cover_url || "", obr_banner: s.banner_url || s.cover_url || "",
      obr_status: s.status || "", formato: { formt_nome: s.kind || "Comic" }, tags,
      obr_titulos_alternativos: String(s.alt_titles || "").split(/\s*[,;|\n]\s*/).filter(Boolean).slice(0, 20),
      capitulos: caps.map((c, i) => ({ cap_id: i + 1, cap_num: Number(c.number) })),
    };
  }

  async function copyWork(w, doneBefore, grand) {
    busyId = w.mid; w.error = ""; repaintOne(w);
    setStatus(`Copiando "${w.title}"`);
    const caps = (await bmChapters(w.id)).filter((c) => Number.isFinite(Number(c.number)));
    let added = 0, skipped = 0;
    for (let round = 0; round < 60; round++) {
      checkStop();
      const r = await ba({ action: "work", obraId: w.mid, work: workPayload(w, caps), publish: true });
      const pend = (r.pendingCapIds || []).filter((id) => Number.isInteger(id) && id >= 1 && id <= caps.length);
      if (!pend.length) break;
      const batches = [];
      for (let i = 0; i < pend.length; i += PER_CALL) batches.push(pend.slice(i, i + PER_CALL));
      let next = 0;
      const worker = async () => {
        while (next < batches.length) {
          const b = batches[next++];
          const res = await ba({ action: "chapters", obraId: w.mid, chapters: b.map((id) => {
            const c = caps[id - 1];
            const num = Number(c.number);
            return { capId: id, meta: { cap_num: num, cap_nome: c.title || String(num), cap_conteudo_texto: typeof c.content === "string" && c.content.trim() ? c.content : null }, content: Array.isArray(c.pages) ? c.pages : [] };
          }) });
          added += Number(res.added) || 0; skipped += Number(res.skipped) || 0;
          w.have = Math.max(w.have, 0) + (Number(res.added) || 0);
          setSub(`"${w.title}": ${fmt(added)} de ${fmt(pend.length)} capítulos`);
          setBar(grand ? (doneBefore + added) / grand : added / pend.length);
          repaintOne(w);
        }
      };
      await Promise.all(Array.from({ length: Math.min(PARALLEL, batches.length) }, worker));
      if ((Number(r.remaining) || 0) <= pend.length) break; // a obra tinha mais de 2000 capítulos faltando: pede a próxima leva
    }
    // Se a obra estava na fila do site (do Estúdio), ela sai como terminada.
    try { await ba({ action: "finish", obraId: w.mid, added, remaining: 0, defer: false }); } catch (e) { if (e instanceof AuthError || e instanceof Stopped) throw e; }
    w.have = Math.max(0, w.have);
    if (skipped && !added) w.error = `${fmt(skipped)} capítulo(s) sem páginas no Better Mangá`;
    log(`"${w.title}": ${fmt(added)} capítulo(s) copiado(s)${skipped ? `, ${fmt(skipped)} sem páginas` : ""}.`);
    return added;
  }

  async function runList(list) {
    if (running) return;
    running = true; stopWanted = false; ui();
    const todo = list.filter((w) => w);
    const grand = todo.reduce((n, w) => n + Math.max(1, missing(w)), 0);
    let done = 0, total = 0, n = 0;
    try {
      for (const w of todo) {
        n++;
        setStatus(`(${n}/${todo.length}) Copiando "${w.title}"`);
        try { total += await copyWork(w, done, grand); }
        catch (e) {
          if (e instanceof AuthError || e instanceof Stopped) throw e;
          w.error = e.message; log(`"${w.title}": ${e.message}`);
        }
        done += Math.max(1, missing(w) || 0);
        busyId = null; repaintOne(w);
      }
      setBar(1);
      setStatus(`Pronto: ${fmt(total)} capítulo(s) copiado(s) em ${fmt(todo.length)} obra(s).`);
      toast("Cópia terminada.");
    } catch (e) { fail(e); }
    finally { busyId = null; running = false; stopWanted = false; ui(); render(); }
  }

  function fail(e) {
    if (e instanceof Stopped) { setStatus("Parado. Toque em Copiar tudo que falta para continuar de onde parou."); log("Parado."); return; }
    if (e instanceof AuthError) { log(e.message); toast(e.message); logout(e.message); return; }
    setStatus(e.message || "Algo deu errado."); log(e.message || "erro");
  }

  function ui() {
    $("btn-stop").hidden = !running; $("btn-check").disabled = running; summary();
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
  $("btn-stop").onclick = () => { stopWanted = true; setSub("Parando depois do pedido atual…"); };
  $("btn-all").onclick = () => {
    const list = works.filter((w) => missing(w) > 0 || w.have < 0);
    if (!list.length) return;
    const caps = list.reduce((n, w) => n + missing(w), 0);
    if (!confirm(`Copiar ${fmt(list.length)} obra(s) com ${fmt(caps)} capítulo(s) do Better Mangá para o Better Anime?\n\nDeixe o app aberto na tela. Cada obra vai até o último capítulo.`)) return;
    runList(list);
  };
  document.querySelectorAll(".tabs button").forEach((b) => { b.onclick = () => { filter = b.dataset.f; document.querySelectorAll(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b))); render(); }; });
  $("q").oninput = () => { clearTimeout(render.t); render.t = setTimeout(render, 150); };

  if (state.code) { show("main"); check(); } else show("login");
})();
