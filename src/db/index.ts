import "server-only";
import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { extractErrorMeta, logError } from "@/server/logger";
import * as schema from "./schema";

function connect() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. Run `neon env pull` or add it to .env.local.");
  // Pooled WebSocket driver: needed for interactive transactions (reading + projection in one commit).
  const pool = new Pool({
    connectionString: url,
    max: 10,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 20_000,
    allowExitOnIdle: true,
  });
  pool.on("error", (err: unknown) => logError("db.pool.error", { ...extractErrorMeta(err) }));
  return drizzle({ client: pool, schema });
}

export type Db = ReturnType<typeof connect>;
const globalForDb = globalThis as typeof globalThis & { __torquelineDb?: Db };
let instance: Db | null = null;

/** Connects on first use, so `next build` can evaluate modules before deployment env exists. */
export function getDb(): Db {
  if (process.env.NODE_ENV === "development") {
    return (globalForDb.__torquelineDb ??= connect());
  }
  return (instance ??= connect());
}

export { schema };
