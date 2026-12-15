import { env } from "cloudflare:workers";
import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { applyScheduleMode, applySnapshotMode } from "../domain/cache-policy";
import {
  evidenceFactSchema,
  gameScheduleSchema,
  gameSnapshotSchema,
  gameSummarySchema,
  type GameResult,
  type GameSchedule,
  type GameSnapshot,
  type GameStatus,
  type TeamSlug,
} from "../domain/contracts";
import { stableHash } from "../domain/stable-hash";
import { getDatabase, runBatch } from "../db/client";
import { logEvent } from "../logger";
import {
  buddyMessages,
  fixtureContext,
  gameSnapshots,
  games,
  ingestionRuns,
  teamGames,
  teams,
} from "../db/schema";
import { withContextFacts } from "./fixture-facts";

const LEASE_TIMEOUT_MS = 2 * 60 * 1000;
const METADATA_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type ProviderSnapshot = {
  /** Set when the game is stored under a provider other than the bundle's. */
  provider?: string;
  providerGameId: string;
  canonicalGameId: string;
  route: {
    id: string;
    teamSlug: TeamSlug;
  };
  snapshot: GameSnapshot;
};

export type CanonicalTeamBundle = {
  provider: string;
  providerExternalId: string;
  metadataRefreshed: boolean;
  metadataObservedAt: Date;
  schedule: GameSchedule;
  snapshots: ProviderSnapshot[];
};

export type ProviderGameUpdate = {
  canonicalGameId: string;
  status: GameStatus;
  scheduledAt: string;
  startTimeTbd?: boolean;
  scheduledDate?: string;
  result?: GameResult;
};

function changedRows(result: unknown) {
  if (!result || typeof result !== "object" || !("meta" in result)) return 0;
  const meta = result.meta;
  if (!meta || typeof meta !== "object" || !("changes" in meta)) return 0;
  return typeof meta.changes === "number" ? meta.changes : 0;
}

// Keep the identity of a cup tie when it enters another feed's window.
export async function readSupplementalGames(since: Date) {
  const rows = await getDatabase()
    .select({ game: games.summary })
    .from(games)
    .where(
      and(
        inArray(games.provider, ["api-sports", "espn"]),
        gte(games.scheduledAt, since),
      ),
    );
  return rows.map((row) => gameSummarySchema.parse(row.game));
}

export async function getStoredTeamMetadataBatch(slugs: readonly TeamSlug[]) {
  if (slugs.length === 0) return [];
  return getDatabase()
    .select()
    .from(teams)
    .where(inArray(teams.slug, [...slugs]));
}

export async function readStoredSchedule(slug: TeamSlug, now = new Date()) {
  const [row] = await getDatabase()
    .select({ schedule: teams.schedule })
    .from(teams)
    .where(eq(teams.slug, slug))
    .limit(1);
  if (!row?.schedule) return undefined;
  return applyScheduleMode(gameScheduleSchema.parse(row.schedule), now);
}

export async function readStoredSnapshot(routeId: string, now = new Date()) {
  const [row] = await getDatabase()
    .select({
      snapshot: gameSnapshots.snapshot,
      facts: fixtureContext.facts,
    })
    .from(gameSnapshots)
    .leftJoin(fixtureContext, eq(fixtureContext.gameId, gameSnapshots.gameId))
    .where(eq(gameSnapshots.routeId, routeId))
    .limit(1);
  if (!row) return undefined;
  let snapshot = applySnapshotMode(gameSnapshotSchema.parse(row.snapshot), now);
  if (row.facts != null) {
    const parsedFacts = evidenceFactSchema.array().safeParse(row.facts);
    if (parsedFacts.success) {
      snapshot = withContextFacts(snapshot, parsedFacts.data);
    }
  }
  return snapshot;
}

export async function acquireRefreshLease(input: {
  provider: string;
  operation: string;
  scope: string;
  requestId: string;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const id = crypto.randomUUID();
  const database = getDatabase();
  const staleBefore = new Date(now.getTime() - LEASE_TIMEOUT_MS);
  const [, inserted] = await runBatch([
    database
      .update(ingestionRuns)
      .set({
        status: "failed",
        completedAt: now,
        errorCode: "lease_expired",
        errorMessage: "Previous refresh lease expired",
      })
      .where(
        and(
          eq(ingestionRuns.provider, input.provider),
          eq(ingestionRuns.operation, input.operation),
          eq(ingestionRuns.scope, input.scope),
          eq(ingestionRuns.status, "running"),
          lt(ingestionRuns.startedAt, staleBefore),
        ),
      ),
    database
      .insert(ingestionRuns)
      .values({
        id,
        provider: input.provider,
        operation: input.operation,
        scope: input.scope,
        status: "running",
        requestId: input.requestId,
        startedAt: now,
      })
      .onConflictDoNothing(),
  ]);
  if (changedRows(inserted) !== 1) return undefined;
  return { id, startedAt: now };
}

/**
 * Compare-and-set: only a lease still running can complete. One that
 * outlived LEASE_TIMEOUT_MS was already marked failed (lease_expired) by
 * the next acquirer and stays that way; this then changes no row and
 * returns false and logs refresh_lease_lost. The
 * ingestion_runs_status_final trigger (0005) refuses the overwrite too.
 */
export async function completeRefreshLease(input: {
  id: string;
  startedAt: Date;
  status: "succeeded" | "failed";
  cacheResult?: "refreshed" | "stale" | "demo";
  errorCode?: string;
  errorMessage?: string;
}): Promise<boolean> {
  const completedAt = new Date();
  const durationMs = Math.max(
    0,
    completedAt.getTime() - input.startedAt.getTime(),
  );
  const result = await getDatabase()
    .update(ingestionRuns)
    .set({
      status: input.status,
      cacheResult: input.cacheResult,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage?.slice(0, 240),
      completedAt,
      durationMs,
    })
    .where(
      and(eq(ingestionRuns.id, input.id), eq(ingestionRuns.status, "running")),
    );
  const completed = changedRows(result) === 1;
  if (!completed) {
    logEvent("warn", "refresh_lease_lost", {
      leaseId: input.id,
      status: input.status,
      durationMs,
    });
  }
  return completed;
}

export async function recordProviderDiagnostic(input: {
  provider: string;
  operation: string;
  scope: string;
  requestId: string;
  status: "succeeded" | "failed";
  errorCode?: string;
  errorMessage?: string;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  await getDatabase()
    .insert(ingestionRuns)
    .values({
      provider: input.provider,
      operation: input.operation,
      scope: input.scope,
      status: input.status,
      requestId: input.requestId,
      startedAt: now,
      completedAt: now,
      durationMs: 0,
      cacheResult: input.status === "succeeded" ? "refreshed" : "stale",
      errorCode: input.errorCode,
      errorMessage: input.errorMessage?.slice(0, 240),
    });
}

export async function persistSportsTeamData(input: {
  bundle: CanonicalTeamBundle;
  fetchedAt: Date;
}) {
  const schedule = input.bundle.schedule;
  const slug = schedule.team.slug;
  for (const item of input.bundle.snapshots) {
    if (item.route.id !== item.snapshot.game.id) {
      throw new Error("Snapshot route ownership does not match its game ID");
    }
    if (item.route.teamSlug !== slug) {
      throw new Error("Snapshot route is owned by a different team");
    }
  }

  const metadataExpiry = new Date(input.fetchedAt.getTime() + METADATA_TTL_MS);
  const scheduleExpiry = new Date(schedule.freshness.expiresAt!);
  const teamValues = {
    slug,
    sport: schedule.team.sport,
    provider: input.bundle.provider,
    externalId: input.bundle.providerExternalId,
    canonical: schedule.team,
    schedule,
    scheduleFetchedAt: input.fetchedAt,
    scheduleExpiresAt: scheduleExpiry,
    schedulePayloadHash: stableHash(schedule),
    sourceObservedAt: input.bundle.metadataObservedAt,
    fetchedAt: input.fetchedAt,
    expiresAt: metadataExpiry,
    payloadHash: stableHash(schedule.team),
    updatedAt: input.fetchedAt,
  };
  const metadataSet = input.bundle.metadataRefreshed
    ? teamValues
    : {
        sport: teamValues.sport,
        provider: teamValues.provider,
        externalId: teamValues.externalId,
        canonical: teamValues.canonical,
        schedule: teamValues.schedule,
        scheduleFetchedAt: teamValues.scheduleFetchedAt,
        scheduleExpiresAt: teamValues.scheduleExpiresAt,
        schedulePayloadHash: teamValues.schedulePayloadHash,
        updatedAt: teamValues.updatedAt,
      };

  const database = getDatabase();
  const statements: BatchItem<"sqlite">[] = [
    database
      .insert(teams)
      .values(teamValues)
      .onConflictDoUpdate({ target: teams.slug, set: metadataSet }),
  ];

  for (const item of input.bundle.snapshots) {
    const game = item.snapshot.game;
    const gameValues = {
      canonicalId: item.canonicalGameId,
      sport: game.sport,
      provider: item.provider ?? input.bundle.provider,
      externalId: item.providerGameId,
      summary: game,
      scheduledAt: new Date(game.scheduledAt),
      sourceObservedAt: new Date(item.snapshot.freshness.sourceObservedAt),
      fetchedAt: input.fetchedAt,
      expiresAt: scheduleExpiry,
      payloadHash: stableHash(game),
      updatedAt: input.fetchedAt,
    };
    const teamId = sql`(select ${teams.id} from ${teams} where ${teams.slug} = ${slug})`;
    const gameId = sql`(select ${games.id} from ${games} where ${games.canonicalId} = ${item.canonicalGameId})`;
    statements.push(
      database
        .insert(games)
        .values(gameValues)
        // A final never goes back: a refresh served from an older cached
        // read (pre-match or in-play) must not overwrite the result
        // settlement already graded on.
        .onConflictDoUpdate({
          target: games.canonicalId,
          set: gameValues,
          setWhere: sql`${games.status} is not 'finished' or json_extract(excluded.summary, '$.status') = 'finished'`,
        }),
      database
        .insert(teamGames)
        .select(
          database
            .select({ teamId: teams.id, gameId: games.id })
            .from(teams)
            .innerJoin(games, eq(games.canonicalId, item.canonicalGameId))
            .where(eq(teams.slug, slug)),
        )
        .onConflictDoNothing(),
      database
        .insert(gameSnapshots)
        .values({
          routeId: item.route.id,
          gameId,
          teamId,
          snapshot: item.snapshot,
          sourceObservedAt: new Date(item.snapshot.freshness.sourceObservedAt),
          fetchedAt: input.fetchedAt,
          expiresAt: new Date(item.snapshot.freshness.expiresAt!),
          payloadHash: stableHash(item.snapshot),
          updatedAt: input.fetchedAt,
        })
        .onConflictDoUpdate({
          target: gameSnapshots.routeId,
          setWhere: sql`json_extract(${gameSnapshots.snapshot}, '$.game.status') is not 'finished' or json_extract(excluded.snapshot, '$.game.status') = 'finished'`,
          set: {
            gameId: sql`excluded.game_id`,
            teamId: sql`excluded.team_id`,
            snapshot: sql`excluded.snapshot`,
            sourceObservedAt: sql`excluded.source_observed_at`,
            fetchedAt: sql`excluded.fetched_at`,
            expiresAt: sql`excluded.expires_at`,
            payloadHash: sql`excluded.payload_hash`,
            updatedAt: sql`excluded.updated_at`,
          },
        }),
    );
  }

  await runBatch(statements);
}

/**
 * Applies by-id status updates to games already stored. Only `games.summary`
 * changes: status, kickoff and result are replaced together. The current
 * summary is read first because the merge keeps every other contract field
 * and is re-parsed before the write. A game this provider never stored is
 * ignored. Returns the rows updated.
 */
export async function applyGameUpdates(input: {
  provider: string;
  updates: ProviderGameUpdate[];
  fetchedAt: Date;
}) {
  if (!input.updates.length) return 0;
  const database = getDatabase();
  const rows = await database
    .select({ canonicalId: games.canonicalId, summary: games.summary })
    .from(games)
    .where(
      and(
        eq(games.provider, input.provider),
        inArray(
          games.canonicalId,
          input.updates.map((update) => update.canonicalGameId),
        ),
      ),
    );
  const stored = new Map(rows.map((row) => [row.canonicalId, row.summary]));
  const statements: BatchItem<"sqlite">[] = [];
  for (const update of input.updates) {
    const current = stored.get(update.canonicalGameId);
    if (!current) continue;
    const summary = gameSummarySchema.parse({
      ...current,
      status: update.status,
      scheduledAt: update.scheduledAt,
      startTimeTbd: update.startTimeTbd,
      scheduledDate: update.scheduledDate,
      result: update.result,
    });
    statements.push(
      database
        .update(games)
        .set({
          summary,
          scheduledAt: new Date(summary.scheduledAt),
          fetchedAt: input.fetchedAt,
          payloadHash: stableHash(summary),
          updatedAt: input.fetchedAt,
        })
        .where(eq(games.canonicalId, update.canonicalGameId)),
    );
  }
  for (let i = 0; i < statements.length; i += 50) {
    await runBatch(statements.slice(i, i + 50));
  }
  return statements.length;
}

export type ProviderHealthState = {
  lastRunAt?: Date;
  lastStatus?: "running" | "succeeded" | "failed";
  lastErrorCode?: string;
  lastDurationMs?: number;
  lastSuccessAt?: Date;
};

/**
 * Single D1 batch for GET /api/health: schema tables, applied migrations,
 * per-provider latest/last-success ingestion rows (via index seeks), and the
 * latest buddy generation timestamp. Falls back cleanly if d1_migrations is
 * absent on an unmigrated database.
 */
export async function readHealthSnapshot(
  providers: readonly string[],
): Promise<{
  tables: { name: string }[];
  migrations: { name: string }[] | null;
  byProvider: Map<string, ProviderHealthState>;
  lastAiGenerationAt?: Date;
}> {
  const rawDb = env.DB;
  if (!rawDb) {
    throw new Error("DB binding is not configured");
  }
  const uniqueProviders = [...new Set(providers)];
  const providerStmts: ReturnType<typeof rawDb.prepare>[] = [];
  for (const provider of uniqueProviders) {
    providerStmts.push(
      rawDb
        .prepare(
          "select status, started_at, duration_ms, error_code from ingestion_runs where provider = ?1 order by started_at desc limit 1",
        )
        .bind(provider),
      rawDb
        .prepare(
          "select started_at from ingestion_runs where provider = ?1 and status = 'succeeded' order by started_at desc limit 1",
        )
        .bind(provider),
    );
  }

  let tables: { name: string }[] = [];
  let migrations: { name: string }[] | null = null;
  let lastAiMs: number | null = null;
  const byProvider = new Map<string, ProviderHealthState>();

  try {
    // One single D1 round trip for schema, migrations, AI timestamp, and all providers.
    const results = await rawDb.batch([
      rawDb.prepare("select name from sqlite_master where type = 'table'"),
      rawDb.prepare("select name from d1_migrations"),
      rawDb.prepare("select max(created_at) as last_gen from buddy_messages"),
      ...providerStmts,
    ]);
    tables = (results[0]?.results ?? []) as { name: string }[];
    migrations = (results[1]?.results ?? []) as { name: string }[];
    const aiRow = (results[2]?.results?.[0] ?? undefined) as
      { last_gen: number | null } | undefined;
    lastAiMs = aiRow?.last_gen ?? null;
    for (let i = 0; i < uniqueProviders.length; i += 1) {
      const provider = uniqueProviders[i]!;
      const latest = results[3 + i * 2]?.results?.[0] as
        | {
            status: "running" | "succeeded" | "failed";
            started_at: number;
            duration_ms: number | null;
            error_code: string | null;
          }
        | undefined;
      const succeeded = results[4 + i * 2]?.results?.[0] as
        { started_at: number } | undefined;
      byProvider.set(provider, {
        lastRunAt: latest ? new Date(latest.started_at) : undefined,
        lastStatus: latest?.status,
        lastErrorCode: latest?.error_code ?? undefined,
        lastDurationMs: latest?.duration_ms ?? undefined,
        lastSuccessAt: succeeded ? new Date(succeeded.started_at) : undefined,
      });
    }
  } catch {
    // Fallback when d1_migrations or another table is absent on an unmigrated DB.
    const tablesRes = await rawDb
      .prepare("select name from sqlite_master where type = 'table'")
      .all<{ name: string }>();
    tables = tablesRes.results ?? [];
    migrations = null;
  }

  return {
    tables,
    migrations,
    byProvider,
    lastAiGenerationAt: lastAiMs == null ? undefined : new Date(lastAiMs),
  };
}

export async function getProviderHealthState(provider: string) {
  const database = getDatabase();
  const [[latest], [succeeded]] = (await runBatch([
    database
      .select({
        status: ingestionRuns.status,
        startedAt: ingestionRuns.startedAt,
        durationMs: ingestionRuns.durationMs,
        errorCode: ingestionRuns.errorCode,
      })
      .from(ingestionRuns)
      .where(eq(ingestionRuns.provider, provider))
      .orderBy(desc(ingestionRuns.startedAt))
      .limit(1),
    database
      .select({ startedAt: ingestionRuns.startedAt })
      .from(ingestionRuns)
      .where(
        and(
          eq(ingestionRuns.provider, provider),
          eq(ingestionRuns.status, "succeeded"),
        ),
      )
      .orderBy(desc(ingestionRuns.startedAt))
      .limit(1),
  ])) as [
    {
      status: "running" | "succeeded" | "failed";
      startedAt: Date;
      durationMs: number | null;
      errorCode: string | null;
    }[],
    { startedAt: Date }[],
  ];
  return {
    lastRunAt: latest?.startedAt,
    lastStatus: latest?.status,
    lastErrorCode: latest?.errorCode ?? undefined,
    lastDurationMs: latest?.durationMs ?? undefined,
    lastSuccessAt: succeeded?.startedAt,
  };
}

export async function getLastAiGenerationAt() {
  const [row] = await getDatabase()
    .select({
      lastGenerationAt: sql<number | null>`max(${buddyMessages.createdAt})`,
    })
    .from(buddyMessages);
  if (row?.lastGenerationAt == null) return undefined;
  return new Date(row.lastGenerationAt);
}
