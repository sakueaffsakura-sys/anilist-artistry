import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ReaderDirection } from "@/lib/reader-mode";

/**
 * Leitura página por página (Mangás): uma página por vez, ajustada à altura da tela.
 * Toque na metade da página, setas do teclado ou deslizar o dedo para passar. No sentido japonês (rtl)
 * a página seguinte fica à esquerda, como num mangá impresso. Depois da última página, `onEnd` leva ao fim do
 * capítulo (próximo capítulo e comentários), sem trocar o resto do leitor.
 */
export function MangaPager({ pages, page, onPage, direction, onEnd, onBeforeStart }: {
  pages: string[];
  page: number;
  onPage: (index: number) => void;
  direction: ReaderDirection;
  onEnd: () => void;
  onBeforeStart?: (() => void) | undefined;
}) {
  const total = pages.length;
  const idx = Math.min(Math.max(page, 0), Math.max(total - 1, 0));
  const [state, setState] = useState<"loading" | "ok" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const stage = useRef<HTMLDivElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const src = pages[idx] ?? "";
  const url = attempt ? `${src}${src.includes("?") ? "&" : "?"}tentativa=${attempt}` : src;

  const nextPage = () => { if (idx < total - 1) onPage(idx + 1); else onEnd(); };
  const prevPage = () => { if (idx > 0) onPage(idx - 1); else onBeforeStart?.(); };
  // "Lado" da tela: no sentido japonês, a esquerda avança.
  const side = (s: "left" | "right") => { if ((s === "left") === (direction === "rtl")) nextPage(); else prevPage(); };

  useEffect(() => { setState("loading"); setAttempt(0); }, [src]);

  // As duas páginas seguintes já começam a baixar, para a troca ser imediata.
  useEffect(() => {
    for (const next of pages.slice(idx + 1, idx + 3)) { const img = new Image(); img.decoding = "async"; img.src = next; }
  }, [pages, idx]);

  // Página nova: volta o leitor para o topo da página (com a barra do site logo acima).
  useEffect(() => {
    const box = stage.current;
    if (!box) return;
    const top = box.getBoundingClientRect().top + window.scrollY - 56;
    if (Math.abs(window.scrollY - top) > 4 && window.scrollY > top - 200) window.scrollTo({ top: Math.max(0, top) });
  }, [idx]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const t = event.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const box = stage.current?.getBoundingClientRect();
      // Só quando a página está à vista (lá embaixo, nos comentários, as setas rolam a página normalmente).
      if (!box || box.bottom < 80 || box.top > window.innerHeight - 80) return;
      if (event.key === "ArrowLeft") { event.preventDefault(); side("left"); }
      else if (event.key === "ArrowRight") { event.preventDefault(); side("right"); }
      else if (event.key === " " && !event.shiftKey) { event.preventDefault(); nextPage(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="manga-pager" data-direction={direction}>
      <div
        ref={stage}
        className="manga-stage"
        data-state={state}
        onTouchStart={(e) => { const t = e.touches[0]; touch.current = t ? { x: t.clientX, y: t.clientY } : null; }}
        onTouchEnd={(e) => {
          const start = touch.current, t = e.changedTouches[0];
          touch.current = null;
          if (!start || !t) return;
          const dx = t.clientX - start.x, dy = t.clientY - start.y;
          // Deslizar para a esquerda mostra o que está à direita, e vice-versa.
          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) side(dx < 0 ? "right" : "left");
        }}
      >
        {state === "error" ? (
          <div className="reader-page-error" role="alert">
            <p>A página {idx + 1} não carregou.</p>
            <Button size="sm" variant="secondary" onClick={() => { setState("loading"); setAttempt((n) => n + 1); }}><RotateCw /> Tentar de novo</Button>
          </div>
        ) : (
          <img
            key={url}
            src={url}
            alt={`Página ${idx + 1} de ${total}`}
            data-reader-page=""
            decoding="async"
            fetchPriority="high"
            draggable={false}
            onLoad={() => setState("ok")}
            onError={() => setState("error")}
          />
        )}
        <button type="button" className="manga-zone left" aria-label={direction === "rtl" ? "Próxima página" : "Página anterior"} onClick={() => side("left")} />
        <button type="button" className="manga-zone right" aria-label={direction === "rtl" ? "Página anterior" : "Próxima página"} onClick={() => side("right")} />
      </div>
      <div className="manga-controls">
        <Button variant="secondary" size="icon" type="button" className="h-10 w-10" onClick={() => side("left")} aria-label={direction === "rtl" ? "Próxima página" : "Página anterior"} disabled={direction === "ltr" && idx === 0 && !onBeforeStart}>
          <ChevronLeft className="h-5 w-5" />
        </Button>
        <label className="manga-slider">
          <span className="tabular-nums">Página <b>{idx + 1}</b> de {total}</span>
          <input
            type="range"
            min={1}
            max={Math.max(total, 1)}
            value={idx + 1}
            dir={direction}
            aria-label="Ir para a página"
            onChange={(event) => onPage(Number(event.target.value) - 1)}
          />
        </label>
        <Button variant="secondary" size="icon" type="button" className="h-10 w-10" onClick={() => side("right")} aria-label={direction === "rtl" ? "Página anterior" : "Próxima página"} disabled={direction === "rtl" && idx === 0 && !onBeforeStart}>
          <ChevronRight className="h-5 w-5" />
        </Button>
      </div>
    </div>
  );
}
