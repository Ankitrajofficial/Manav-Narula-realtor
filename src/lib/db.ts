import "server-only";
import fs from "node:fs";
import path from "node:path";

export type Row = Record<string, unknown>;
interface Client {
  query<T = Row>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

const g = globalThis as unknown as { __mnDb?: Promise<Client> };

const statements = (sql: string) => sql.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);
const migrationsDir = () => path.join(process.cwd(), "src", "db", "migrations");
const migrationFiles = () => (fs.existsSync(migrationsDir()) ? fs.readdirSync(migrationsDir()).filter((f) => f.endsWith(".sql")).sort() : []);
const isConcurrent = (stmt: string) => /\bCONCURRENTLY\b/i.test(stmt);

async function ensureAdminsOn(c: Client) {
  const { ensureAdmins, ensurePrimaryAdmin } = await import("@/db/admins");
  await ensureAdmins(c);
  await ensurePrimaryAdmin(c);
}

/** True when every numbered migration is already recorded, so schema.sql does not need to be replayed. */
async function schemaIsCurrent(c: Client): Promise<boolean> {
  const exists = await c.query<{ t: string | null }>("SELECT to_regclass('public.schema_migrations') AS t");
  if (!exists.rows[0]?.t) return false;
  const applied = new Set((await c.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
  return migrationFiles().every((f) => applied.has(f));
}

async function applySchema(c: Client, opts: { concurrentOk: boolean; deferred: string[] }) {
  const schema = fs.readFileSync(path.join(process.cwd(), "src", "db", "schema.sql"), "utf8");
  for (const stmt of statements(schema)) await c.query(stmt);

  // A brand-new database gets the demo data before the migrations, the order every existing database went through,
  // so the migrations' data fixes apply to it and the listings they add are the newest.
  const { rows } = await c.query<{ n: number | string }>("SELECT count(*)::int AS n FROM users");
  if (Number(rows[0].n) === 0) {
    const { seed } = await import("@/db/seed");
    await seed(c);
  }

  // Numbered migrations in src/db/migrations run once each, in file-name order.
  await c.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  const applied = new Set((await c.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
  for (const file of migrationFiles()) {
    if (applied.has(file)) continue;
    console.log(`[db] applying migration ${file}`);
    // Statements are written to be safe to re-run, so a migration interrupted part-way can simply run again.
    for (const stmt of statements(fs.readFileSync(path.join(migrationsDir(), file), "utf8"))) {
      // CREATE INDEX CONCURRENTLY cannot run inside the migration transaction.
      if (isConcurrent(stmt)) {
        if (opts.concurrentOk) opts.deferred.push(stmt);
        else {
          try { await c.query(stmt.replace(/\s+CONCURRENTLY/i, "")); } catch (e) { console.warn("[db] search index skipped", (e as Error).message); }
        }
        continue;
      }
      if (/CREATE EXTENSION IF NOT EXISTS pg_trgm/i.test(stmt)) {
        try { await c.query(stmt); } catch (e) { console.warn("[db] pg_trgm is not available; search will keep using ILIKE without a trigram index", (e as Error).message); }
        continue;
      }
      if (/gin_trgm_ops/i.test(stmt)) {
        try { await c.query(stmt); } catch (e) { console.warn("[db] search index skipped", (e as Error).message); }
        continue;
      }
      await c.query(stmt);
    }
    await c.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
  }

  await ensureAdminsOn(c);
}

async function connect(): Promise<Client> {
  let client: Client;
  /** Runs the schema, seed and migrations. With Postgres it runs on one connection holding a lock (see below). */
  let prepare: (run: (c: Client) => Promise<void>) => Promise<void> = (run) => run(client);
  let runSql: (text: string) => Promise<void> = async (text) => { await client.query(text); };
  const deferred: string[] = [];
  const concurrentOk = !!process.env.DATABASE_URL;
  if (process.env.DATABASE_URL) {
    const { Pool } = await import("pg");
    // Keep connections open between clicks: opening a new TLS connection to the database costs several round trips.
    // pg's default closes an idle connection after 10 s, so almost every click paid that cost again.
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL.includes("localhost") ? undefined : { rejectUnauthorized: false }, max: 10, idleTimeoutMillis: 5 * 60_000, keepAlive: true });
    pool.on("error", (e) => console.error("[db] idle connection error", e.message));
    client = { query: (t, p) => pool.query(t, p as never[]) as unknown as Promise<{ rows: never[] }> };
    runSql = async (text) => { await pool.query(text); };
    // A production build renders pages in several processes at once, and each one connects and brings the schema up to
    // date. Two of them creating the same new table at the same moment fails with a duplicate error and fails the whole
    // build. So the schema, seed and migrations run as one transaction holding a transaction-scoped advisory lock: the
    // other processes wait, then find everything applied. It has to be transaction-scoped because DATABASE_URL may point
    // at a pooler (Neon's "-pooler" host, PgBouncer in transaction mode), which can run each statement of a session on a
    // different server connection; a session lock taken that way neither excludes the others nor reliably unlocks.
    prepare = async (run) => {
      const conn = await pool.connect();
      const one: Client = { query: (t, p) => conn.query(t, p as never[]) as unknown as Promise<{ rows: never[] }> };
      try {
        await conn.query("BEGIN");
        await conn.query("SELECT pg_advisory_xact_lock(73517002)");
        await run(one);
        await conn.query("COMMIT");
      } catch (e) {
        await conn.query("ROLLBACK").catch(() => undefined);
        throw e;
      } finally {
        conn.release();
      }
    };
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    const dir = path.join(process.cwd(), ".data", "pglite");
    fs.mkdirSync(dir, { recursive: true });
    console.log(`[db] opening embedded PostgreSQL at ${dir} (pid ${process.pid})`);
    const open = async () => { const db = new PGlite(dir); await db.waitReady; return db; };
    let db: Awaited<ReturnType<typeof open>> | undefined;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4 && !db; attempt++) {
      try {
        db = await open();
      } catch (err) {
        lastErr = err;
        // A process killed mid-write leaves a stale postmaster.pid, and two openers racing at boot
        // trip over each other: clear the pid file, wait, and try again.
        const pid = path.join(dir, "postmaster.pid");
        if (fs.existsSync(pid)) fs.rmSync(pid);
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
    if (!db) throw new Error(`The embedded database in ${dir} could not start (${(lastErr as Error)?.message}). Stop every other dev server or build using it, or delete web/.data to reset to seed data.`);
    client = { query: (t, p) => db.query(t, p as never[]) as Promise<{ rows: never[] }> };
  }

  // After a restart the first request used to replay schema.sql plus every migration check, which is dozens of
  // round trips to Sydney. If the migration list is already current, skip straight to the admin bootstrap.
  if (await schemaIsCurrent(client).catch(() => false)) {
    await ensureAdminsOn(client);
  } else {
    await prepare((c) => applySchema(c, { concurrentOk, deferred }));
  }

  // Concurrent indexes are collected only while 049 is being applied. If a previous start marked the migration
  // applied and then failed to build an index, pick up any that are still missing.
  if (concurrentOk) {
    const pending = deferred.length ? deferred : await missingConcurrentIndexes(client);
    for (const stmt of pending) {
      try {
        await runSql(stmt);
      } catch (e) {
        console.error("[db] concurrent index failed", (e as Error).message);
      }
    }
  } else {
    for (const stmt of deferred) await client.query(stmt.replace(/\s+CONCURRENTLY/i, "")).catch((e) => console.warn("[db] search index skipped", (e as Error).message));
  }
  return client;
}

const SEARCH_INDEXES: [string, string][] = [
  ["leads_name_trgm_idx", "CREATE INDEX CONCURRENTLY IF NOT EXISTS leads_name_trgm_idx ON leads USING gin (name gin_trgm_ops)"],
  ["leads_phone_trgm_idx", "CREATE INDEX CONCURRENTLY IF NOT EXISTS leads_phone_trgm_idx ON leads USING gin (phone gin_trgm_ops)"],
  ["leads_email_trgm_idx", "CREATE INDEX CONCURRENTLY IF NOT EXISTS leads_email_trgm_idx ON leads USING gin (email gin_trgm_ops)"],
  ["prospects_name_trgm_idx", "CREATE INDEX CONCURRENTLY IF NOT EXISTS prospects_name_trgm_idx ON prospects USING gin (name gin_trgm_ops)"],
  ["prospects_phone_trgm_idx", "CREATE INDEX CONCURRENTLY IF NOT EXISTS prospects_phone_trgm_idx ON prospects USING gin (phone gin_trgm_ops)"],
  ["properties_title_trgm_idx", "CREATE INDEX CONCURRENTLY IF NOT EXISTS properties_title_trgm_idx ON properties USING gin (title gin_trgm_ops)"],
  ["projects_name_trgm_idx", "CREATE INDEX CONCURRENTLY IF NOT EXISTS projects_name_trgm_idx ON projects USING gin (name gin_trgm_ops)"],
];

async function missingConcurrentIndexes(c: Client): Promise<string[]> {
  try {
    const ext = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_extension WHERE extname = 'pg_trgm'");
    if (!Number(ext.rows[0]?.n)) return [];
    const have = new Set((await c.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])", [SEARCH_INDEXES.map(([n]) => n)])).rows.map((r) => r.indexname));
    return SEARCH_INDEXES.filter(([n]) => !have.has(n)).map(([, sql]) => sql);
  } catch {
    return [];
  }
}

export function getDb(): Promise<Client> {
  if (!g.__mnDb) g.__mnDb = connect().catch((e) => { g.__mnDb = undefined; throw e; });
  return g.__mnDb;
}

/** Run a query and return rows. Use $1, $2 placeholders. JSON values must be passed as strings with a ::jsonb cast. */
export async function q<T = Row>(text: string, params: unknown[] = []): Promise<T[]> {
  const db = await getDb();
  return (await db.query<T>(text, params)).rows;
}

export async function one<T = Row>(text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(text, params);
  return rows[0] ?? null;
}

export const json = (v: unknown) => JSON.stringify(v ?? null);
