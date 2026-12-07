// Test stand-in for Cloudflare D1 on Node's built-in SQLite, built from the real migration files.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../migrations/", import.meta.url);
export const migrations = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();

export function fakeD1(upTo = migrations.length) {
  const sql = new DatabaseSync(":memory:");
  const migrate = (n: number) => sql.exec(readFileSync(new URL(migrations[n], dir), "utf8"));
  for (let i = 0; i < upTo; i++) migrate(i);
  const stmt = (q: string, args: any[] = []): any => ({
    bind: (...a: any[]) => stmt(q, a),
    first: async () => { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    all: async () => ({ results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }),
    run: async () => ({ meta: { changes: Number(sql.prepare(q).run(...args).changes) } }),
    reads: /^\s*SELECT/i.test(q),
  });
  const db: any = {
    prepare: (q: string) => stmt(q),
    batch: async (list: any[]) => { // D1 batches are one transaction
      sql.exec("BEGIN");
      try { const out = []; for (const s of list) out.push(s.reads ? await s.all() : await s.run()); sql.exec("COMMIT"); return out; }
      catch (e) { sql.exec("ROLLBACK"); throw e; }
    },
    sql, migrate,
  };
  return db as D1Database & { sql: DatabaseSync; migrate: (n: number) => void };
}

export function fakeKV() {
  const store = new Map<string, string>();
  return {
    store,
    get: async (k: string, type?: string) => (store.has(k) ? (type === "json" ? JSON.parse(store.get(k)!) : store.get(k)) : null),
    put: async (k: string, v: string) => void store.set(k, v),
    delete: async (k: string) => void store.delete(k),
  } as unknown as KVNamespace & { store: Map<string, string> };
}
