import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { applyScheduleMode, applySnapshotMode } from "../domain/cache-policy";
import {
  evidenceFactSchema,
  gameScheduleSchema,
  gameSnapshotSchema,
  type GameSchedule,
  type GameSnapshot,
  type TeamSlug,
} from "../domain/contracts";
import { generateGames, teams } from "../domain/seed";
import { getDatabase, isDatabaseConfigured, runBatch } from "../db/client";
import {
  fixtureContext,
  gameSnapshots,
  games,
  teams as teamsTable,
} from "../db/schema";
import { logEvent } from "../logger";
import { withContextFacts } from "./fixture-facts";

export type BoardReadModel = Record<
  TeamSlug,
  Pick<GameSchedule, "team" | "games" | "freshness" | "context">
>;

export type GameReadModel = {
  snapshot: GameSnapshot;
  expiresAt: string;
};

const BOARD_KEY = "board:v1";
const ROUTES_KEY = "routes:v1";
const VERSION_KEY = "publish:version";
const HASHES_KEY = "publish:hashes:v1";
export const PUBLISH_LAST_AT_KEY = "publish:lastAt";

/**
 * Key-sorted JSON. D1 row order must not look like a content change.
 * The stored string is the string we hash.
 */
function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value instanceof Date) return value.toISOString();
  if (!value || typeof value !== "object") return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const source = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(source).sort()) {
    if (source[key] !== undefined) sorted[key] = canonicalize(source[key]);
  }
  return sorted;
}

async function contentHash(json: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(json),
  );
  let hex = "";
  for (const byte of new Uint8Array(digest)) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex.slice(0, 16);
}

function hashManifest(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const manifest: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") manifest[key] = value;
  }
  return manifest;
}

export function gameReadModelKey(routeId: string) {
  return `game:v1:${routeId}`;
}

async function loadPublishModels(now: Date): Promise<{
  board?: BoardReadModel;
  routes: Record<string, string>;
  gamePayloads: Array<[string, GameReadModel]>;
}> {
  const database = getDatabase();
  const [teamRows, snapshotRows] = (await runBatch([
    database
      .select({ slug: teamsTable.slug, schedule: teamsTable.schedule })
      .from(teamsTable),
    database
      .select({
        routeId: gameSnapshots.routeId,
        snapshot: gameSnapshots.snapshot,
        expiresAt: gameSnapshots.expiresAt,
        canonicalId: games.canonicalId,
        facts: fixtureContext.facts,
      })
      .from(gameSnapshots)
      .innerJoin(games, eq(games.id, gameSnapshots.gameId))
      .leftJoin(
        fixtureContext,
        eq(fixtureContext.gameId, gameSnapshots.gameId),
      ),
  ])) as [
    Array<{ slug: string; schedule: GameSchedule | null }>,
    Array<{
      routeId: string;
      snapshot: GameSnapshot;
      expiresAt: Date;
      canonicalId: string;
      facts: unknown;
    }>,
  ];

  const configuredSlugs = new Set<string>(teams.map((team) => team.slug));
  const board = {} as BoardReadModel;
  for (const row of teamRows) {
    if (!row.schedule || !configuredSlugs.has(row.slug)) continue;
    const schedule = gameScheduleSchema.parse(row.schedule);
    board[row.slug as TeamSlug] = {
      team: schedule.team,
      games: schedule.games.slice(0, 1),
      context: schedule.context,
      freshness: schedule.freshness,
    };
  }
  if (Object.keys(board).length === 0) {
    return { routes: {}, gamePayloads: [] };
  }

  const routes: Record<string, string> = {};
  const gamePayloads: Array<[string, GameReadModel]> = [];
  for (const row of snapshotRows) {
    routes[row.routeId] = row.canonicalId;
    let snapshot = gameSnapshotSchema.parse(row.snapshot);
    if (row.facts != null) {
      const parsedFacts = evidenceFactSchema.array().safeParse(row.facts);
      if (parsedFacts.success) {
        snapshot = withContextFacts(snapshot, parsedFacts.data);
      }
    }
    gamePayloads.push([
      gameReadModelKey(row.routeId),
      {
        snapshot,
        expiresAt: row.expiresAt.toISOString(),
      },
    ]);
  }
  for (const team of teams) {
    for (const game of generateGames(team.slug, now)) {
      routes[game.id] = game.id;
    }
  }
  return { board, routes, gamePayloads };
}

/**
 * Rebuilds KV read models from D1 last-known-good. Writes a key only when its
 * content hash changed, and bumps `publish:version` only then. Failures are
 * logged and never thrown into refresh or enrich.
 */
export async function publishReadModels(now = new Date()) {
  const kv = env.PUBLIC;
  if (!isDatabaseConfigured() || !kv) return;
  try {
    const { board, routes, gamePayloads } = await loadPublishModels(now);
    if (!board) return;
    const [manifestRaw, versionRaw] = await Promise.all([
      kv.get(HASHES_KEY, "json"),
      kv.get(VERSION_KEY),
    ]);
    const manifest = hashManifest(manifestRaw);
    const current = versionRaw?.trim() || "0";
    const entries = [
      { key: BOARD_KEY, json: stableStringify(board) },
      ...gamePayloads.map(([key, value]) => ({
        key,
        json: stableStringify(value),
      })),
      { key: ROUTES_KEY, json: stableStringify(routes) },
    ];
    const hashed = await Promise.all(
      entries.map(async (entry) => ({
        ...entry,
        hash: await contentHash(entry.json),
      })),
    );
    const nextManifest: Record<string, string> = {};
    const puts: Promise<unknown>[] = [];
    let written = 0;
    let unchanged = 0;
    for (const entry of hashed) {
      nextManifest[entry.key] = entry.hash;
      if (manifest[entry.key] === entry.hash) {
        unchanged += 1;
        continue;
      }
      written += 1;
      puts.push(kv.put(entry.key, entry.json));
    }
    await Promise.all(puts);
    let version = current;
    if (written > 0) {
      version = String((Number(current) || 0) + 1);
      await Promise.all([
        kv.put(VERSION_KEY, version),
        kv.put(PUBLISH_LAST_AT_KEY, now.toISOString()),
        kv.put(HASHES_KEY, stableStringify(nextManifest)),
      ]);
    }
    logEvent("info", "publish_read_models", {
      games: gamePayloads.length,
      written,
      unchanged,
      version,
    });
  } catch (error) {
    logEvent("warn", "publish_read_models", {
      status: "failed",
      errorName: error instanceof Error ? error.name : "unknown",
      message:
        error instanceof Error ? error.message.slice(0, 240) : "publish failed",
    });
  }
}

export async function readBoardFromKv(now = new Date()) {
  if (!env.PUBLIC) return undefined;
  const raw = await env.PUBLIC.get(BOARD_KEY, "json");
  if (!raw || typeof raw !== "object") return undefined;
  const parsed = raw as BoardReadModel;
  const entries = Object.entries(parsed).map(([slug, schedule]) => [
    slug,
    applyScheduleMode(gameScheduleSchema.parse(schedule), now),
  ]);
  return Object.fromEntries(entries) as BoardReadModel;
}

export async function readGameFromKv(routeId: string, now = new Date()) {
  if (!env.PUBLIC) return undefined;
  const raw = await env.PUBLIC.get(gameReadModelKey(routeId), "json");
  if (!raw || typeof raw !== "object") return undefined;
  const model = raw as GameReadModel;
  return applySnapshotMode(gameSnapshotSchema.parse(model.snapshot), now);
}
