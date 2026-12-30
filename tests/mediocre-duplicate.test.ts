import { describe, expect, test } from "bun:test";
import { runIngest } from "../src/lib/mediocre-ingest.server";
import { enqueueWorks } from "../src/lib/mediocre-queue.server";

type Call = { table: string; ops: [string, unknown[]][] };
/** Supabase falso: `reply` decide a resposta de cada consulta pela lista de chamadas dela. */
function fake(reply: (c: Call) => { data?: unknown; error?: unknown }) {
  const calls: Call[] = [];
  const from = (table: string) => {
    const call: Call = { table, ops: [] };
    calls.push(call);
    const chain: unknown = new Proxy({}, {
      get(_t, key) {
        if (key === "then") return (ok: (v: unknown) => void) => ok({ data: null, error: null, ...reply(call) });
        return (...args: unknown[]) => { call.ops.push([String(key), args]); return chain; };
      },
    });
    return chain;
  };
  return { admin: { from } as never, calls };
}
const has = (c: Call, op: string) => c.ops.some(([k]) => k === op);
const work = { obr_id: 20111, obr_nome: "Pintura Noturna", capitulos: [{ cap_id: 1, cap_num: 1 }] };
const clash = (source: number | null) => fake((c) => {
  if (c.table !== "series") return {};
  if (has(c, "insert")) return { error: { code: "23505", message: "Já existe uma obra com esse título" } };
  if (has(c, "or") && has(c, "limit")) return { data: [{ id: "s1", slug: "pintura-noturna", kind: "Shoujo", title: "Pintura Noturna", alt_titles: null, source_mediocre_id: source }] };
  return {};
});

describe("obra com título que já é de outra", () => {
  test("ligada a outro código: sai da frente da fila com o motivo", async () => {
    const f = clash(21127);
    await expect(runIngest(f.admin, { action: "work", obraId: 20111, work, publish: true } as never, "u")).rejects.toThrow("com outro vínculo");
    const upd = f.calls.filter((c) => c.table === "mediocre_queue").flatMap((c) => c.ops).filter(([k]) => k === "update").map(([, a]) => a[0] as Record<string, unknown>);
    expect(upd.some((u) => u.status === "error" && String(u.last_error).includes("21127"))).toBe(true);
  });
  test("sem código: continua ligando a obra que já existe", async () => {
    const r = await runIngest(clash(null).admin, { action: "work", obraId: 20111, work, publish: true } as never, "u");
    expect(r).toMatchObject({ slug: "pintura-noturna", created: false, pendingCapIds: [1] });
  });
});

describe("enqueueWorks", () => {
  test("põe a página inteira com um pedido só, na ordem", async () => {
    const f = fake((c) => (has(c, "insert") ? {} : { data: [{ obra_id: 2, status: "waiting" }] }));
    expect(await enqueueWorks(f.admin, [{ obraId: 1 }, { obraId: 2 }, { obraId: 3 }], "u")).toEqual({ added: 2 });
    const ins = f.calls.flatMap((c) => c.ops).filter(([k]) => k === "insert");
    expect(ins.length).toBe(1);
    const rows = ins[0]![1][0] as { obra_id: number; created_at: string }[];
    expect(rows.map((r) => r.obra_id)).toEqual([1, 3]);
    expect(rows[0]!.created_at < rows[1]!.created_at).toBe(true);
  });
});
