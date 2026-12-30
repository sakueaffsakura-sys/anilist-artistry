import { useSyncExternalStore } from "react";

/**
 * Modo de leitura das obras de imagem, guardado neste aparelho (dez/2026, pedido do dono):
 * "rolagem" (tudo numa coluna, o padrão de Comic/Manhwa) ou "paginas" (uma página por vez, o padrão dos Mangás).
 * O sentido das páginas vale só no modo página: "rtl" (como no Japão: da direita para a esquerda) ou "ltr".
 */
export type ReaderMode = "rolagem" | "paginas";
export type ReaderDirection = "rtl" | "ltr";
export interface ReaderPrefs { mode: ReaderMode; direction: ReaderDirection }

/** Formatos que abrem página por página quando a pessoa ainda não escolheu. */
const PAGED_KINDS = new Set(["Manga", "One-shot", "Doujinshi"]);
const KEY = "bm:modo-leitura";
const listeners = new Set<() => void>();
let cache: { raw: string | null; value: Partial<Record<string, ReaderPrefs>> } | null = null;

function readAll(): Partial<Record<string, ReaderPrefs>> {
  if (typeof window === "undefined") return {};
  let raw: string | null = null;
  try { raw = window.localStorage.getItem(KEY); } catch { raw = null; }
  if (cache && cache.raw === raw) return cache.value;
  let value: Partial<Record<string, ReaderPrefs>> = {};
  try { const parsed = raw ? JSON.parse(raw) : {}; if (parsed && typeof parsed === "object") value = parsed; } catch { value = {}; }
  cache = { raw, value };
  return value;
}

/** Grupo da preferência: Mangás e parecidos guardam a escolha separada das obras de rolagem (Comic, Manhwa…). */
export function readerGroup(kind: string | null | undefined): "manga" | "outras" {
  return PAGED_KINDS.has(kind ?? "") ? "manga" : "outras";
}

export function defaultReaderPrefs(kind: string | null | undefined): ReaderPrefs {
  return readerGroup(kind) === "manga" ? { mode: "paginas", direction: "rtl" } : { mode: "rolagem", direction: "ltr" };
}

function prefsFor(kind: string | null | undefined): ReaderPrefs {
  const saved = readAll()[readerGroup(kind)];
  const base = defaultReaderPrefs(kind);
  return {
    mode: saved?.mode === "paginas" || saved?.mode === "rolagem" ? saved.mode : base.mode,
    direction: saved?.direction === "rtl" || saved?.direction === "ltr" ? saved.direction : base.direction,
  };
}

export function setReaderPrefs(kind: string | null | undefined, next: Partial<ReaderPrefs>) {
  const all = { ...readAll() };
  all[readerGroup(kind)] = { ...prefsFor(kind), ...next };
  try { window.localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* sem armazenamento: vale até recarregar */ }
  cache = null;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Preferência atual para o formato da obra (no servidor, o padrão do formato). */
export function useReaderPrefs(kind: string | null | undefined): ReaderPrefs {
  const mode = useSyncExternalStore(subscribe, () => prefsFor(kind).mode, () => defaultReaderPrefs(kind).mode);
  const direction = useSyncExternalStore(subscribe, () => prefsFor(kind).direction, () => defaultReaderPrefs(kind).direction);
  return { mode, direction };
}
