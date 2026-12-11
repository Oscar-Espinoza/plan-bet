/**
 * Shared local-D1 and session helpers for scripts/verify/*.
 * Uses Node's built-in `node:sqlite` directly against Miniflare's local D1
 * database file (~1 ms/query) instead of spawning `pnpm exec wrangler d1` per
 * SQL statement (~2,200 ms/query).
 */
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertLocalBase } from "./local-db-guard.ts";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

type SqliteStatement = {
  all: () => Record<string, unknown>[];
  run: () => void;
};
type SqliteDb = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
};

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDb;
};

let cachedDbPath: string | undefined;

function findLocalD1Path(): string {
  if (cachedDbPath) return cachedDbPath;
  const dir = resolve(root, ".wrangler/state/v3/d1/miniflare-D1DatabaseObject");
  const candidates = readdirSync(dir)
    .filter((name) => name.endsWith(".sqlite"))
    .map((name) => {
      const full = resolve(dir, name);
      return { full, mtime: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  if (!candidates[0]) {
    throw new Error(
      `No local D1 SQLite file found in ${dir}. Run pnpm db:migrate:local first.`,
    );
  }
  cachedDbPath = candidates[0].full;
  return cachedDbPath;
}

export function sqlString(value: unknown): string {
  return `'${String(value).replaceAll("'", "''")}'`;
}

export function d1(command: string): Record<string, unknown>[] {
  const db = new DatabaseSync(findLocalD1Path());
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    const trimmed = command.trim();
    if (/^(select|with|pragma|explain)\b/i.test(trimmed)) {
      return db.prepare(trimmed).all();
    }
    db.exec(trimmed);
    return [];
  } finally {
    db.close();
  }
}

export function argBase(defaultBase: string): string {
  const index = process.argv.indexOf("--base");
  const value = index === -1 ? defaultBase : process.argv[index + 1];
  if (!value) throw new Error("Missing value for --base");
  return assertLocalBase(value.replace(/\/+$/, ""));
}

export function readDevVar(name: string): string {
  const text = readFileSync(resolve(root, ".dev.vars"), "utf8");
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1).trim();
  }
  throw new Error(`${name} is missing from .dev.vars`);
}

export function signSession(token: string, secret: string): string {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return encodeURIComponent(`${token}.${signature}`);
}

export function ledgerViolations(): Record<string, unknown>[] {
  const sql = readFileSync(
    resolve(root, "scripts/verify/ledger-invariants.sql"),
    "utf8",
  );
  const violations: Record<string, unknown>[] = [];
  for (const statement of sql
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)) {
    violations.push(...d1(statement));
  }
  return violations;
}
