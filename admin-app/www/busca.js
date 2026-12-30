/**
 * Busca de obras no próprio celular: sem acento, em qualquer ordem e com erro de digitação. Não faz pedido nenhum.
 * Usada no catálogo guardado (obras que o automático já viu), nos resultados da MediocreScan e nas obras do site.
 */
(function (root) {
  const norm = (v) => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  /** Erros de digitação entre duas palavras (letra trocada, a mais, a menos ou fora de ordem), até `max`; acima dele, max + 1. */
  function typos(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let before = null, prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      let low = i;
      for (let j = 1; j <= b.length; j++) {
        let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (before && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, before[j - 2] + 1);
        cur[j] = v;
        if (v < low) low = v;
      }
      if (low > max) return max + 1;
      before = prev; prev = cur;
    }
    return prev[b.length];
  }
  const slack = (t) => (t.length >= 8 ? 2 : t.length >= 4 ? 1 : 0);

  /** Nota do título para a busca (0 = não tem a ver). `loose` aceita erro de digitação. */
  function score(key, q, tokens, loose) {
    if (!key || !q) return 0;
    if (key === q) return 100;
    const short = Math.max(0, 9 - Math.floor(key.length / 12));
    if (key.startsWith(`${q} `)) return 85 + short;
    if (key.startsWith(q)) return 80 + short;
    const at = key.indexOf(q);
    if (at > 0) return (key[at - 1] === " " ? 68 : 55) + short;
    const words = key.split(" ");
    let pts = 0;
    for (const t of tokens) {
      if (words.includes(t)) pts += 3;
      else if (words.some((w) => w.startsWith(t))) pts += 2;
      else if (t.length > 2 && key.includes(t)) pts += 1;
      else if (loose) {
        const max = slack(t);
        // A palavra ainda pode estar pela metade: compara também com o começo da palavra do título.
        if (!max || !words.some((w) => typos(t, w, max) <= max || (w.length > t.length && typos(t, w.slice(0, t.length), max) <= max))) return 0;
        pts += 0.5;
      } else return 0;
    }
    return (loose ? 10 : 30) + Math.round((pts / (tokens.length * 3)) * 15) + short;
  }

  /** As melhores de `items` ({key}) para o texto. Só tolera erro de digitação quando há poucas exatas. */
  function find(items, text, limit) {
    const q = norm(text), tokens = [...new Set(q.split(" ").filter(Boolean))], max = limit || 60;
    if (!q) return [];
    const id = /^\d{1,9}$/.test(q) ? Number(q) : 0;
    const run = (loose, skip) => {
      const out = [];
      for (const it of items) {
        if (skip && skip.has(it)) continue;
        const s = id && it.id === id ? 200 : score(it.key, q, tokens, loose);
        if (s) out.push({ it, s });
      }
      return out;
    };
    let hits = run(false);
    if (hits.length < 5 && q.length >= 4) hits = hits.concat(run(true, new Set(hits.map((h) => h.it))));
    return hits.sort((a, b) => b.s - a.s || a.it.key.length - b.it.key.length || (a.it.key < b.it.key ? -1 : 1)).slice(0, max).map((h) => h.it);
  }

  /** Mesma lista, com as mais parecidas com o texto primeiro (nenhuma sai). */
  function rank(list, text, titleOf) {
    const q = norm(text), tokens = q.split(" ").filter(Boolean);
    if (!q) return list.slice();
    return list.map((w, i) => { const k = norm(titleOf(w)); return { w, i, s: score(k, q, tokens, false) || score(k, q, tokens, true) }; })
      .sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.w);
  }

  /** A palavra que mais identifica o título, para tentar de novo quando a MediocreScan não acha o texto inteiro. */
  function mainWord(text) {
    const words = norm(text).split(" ").filter((w) => w.length >= 4);
    return words.length < 2 ? null : words.reduce((a, b) => (b.length > a.length ? b : a));
  }

  const api = { norm, typos, find, rank, mainWord };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.Busca = api;
})(typeof self !== "undefined" ? self : this);
