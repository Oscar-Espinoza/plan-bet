import { env, waitUntil } from "cloudflare:workers";
import { applyScheduleMode } from "../domain/cache-policy";
import {
  gameScheduleSchema,
  type GameDetailData,
  type GameSchedule,
  type Sport,
  type TeamSlug,
} from "../domain/contracts";
import { generateGames, getSnapshot, getTeam, teams } from "../domain/seed";
import { seedConfiguredTeams } from "../db/seed";
import { getDatabase, isDatabaseConfigured } from "../db/client";
import { logEvent } from "../logger";
import {
  RESULT_RETENTION_DAYS,
  type CachedTeamMetadata,
} from "../providers/contracts";
import { providerErrorCode } from "../providers/provider-error";
import { getSportsProvider } from "../providers/registry";
import { readBoardFromKv, readGameFromKv } from "./publish";
import {
  readCache,
  readCacheStale,
  writeCache,
} from "./fixture-context-repository";
import {
  acquireRefreshLease,
  completeRefreshLease,
  getStoredTeamMetadataBatch,
  persistSportsTeamData,
  readStoredSchedule,
  readSupplementalGames,
  readStoredSnapshot,
  recordProviderDiagnostic,
} from "./sports-repository";

export type DashboardData = Record<TeamSlug, GameSchedule>;

export type RefreshOutcome = {
  sport: Sport;
  provider: string;
  status: "succeeded" | "failed" | "skipped";
  reason?: "unconfigured" | "locked";
  errorCode?: string;
  refreshed: number;
  durationMs: number;
};

const MEMO_MS = 10_000;
let boardMemo: { at: number; data?: DashboardData } = { at: 0 };
const gameMemo = new Map<
  string,
  { at: number; snapshot?: GameDetailData["snapshot"] }
>();

function isDemoMode() {
  return env.MATCHDAY_DATA_MODE?.toLowerCase() === "demo";
}

function logIngestion(
  level: "info" | "warn",
  details: Record<string, unknown>,
) {
  logEvent(level, "sports_ingestion", details);
}

const inProcessRefresh = new Map<Sport, Promise<RefreshOutcome>>();

export function scheduleRefresh(sport: Sport, requestId?: string) {
  try {
    if (!env.JOBS?.refresh) return;
    waitUntil(env.JOBS.refresh(sport).catch(() => undefined));
  } catch {
    void sport;
    void requestId;
  }
}

function demoSchedule(slug: TeamSlug, now = new Date()) {
  const team = getTeam(slug)!;
  const games = generateGames(slug, now);
  const snapshot = getSnapshot(games[0]!.id, now)!;
  return gameScheduleSchema.parse({
    team,
    games,
    context: snapshot.context,
    freshness: snapshot.freshness,
  });
}

async function cachedMetadata(
  sport: Sport,
  now: Date,
): Promise<Partial<Record<TeamSlug, CachedTeamMetadata>>> {
  const provider = getSportsProvider(sport);
  const rows = await getStoredTeamMetadataBatch(provider.teamSlugs);
  const cached: Partial<Record<TeamSlug, CachedTeamMetadata>> = {};
  for (const row of rows) {
    if (row.provider === provider.provider && row.expiresAt > now) {
      cached[row.slug as TeamSlug] = {
        team: row.canonical,
        providerExternalId: row.externalId,
        sourceObservedAt: row.sourceObservedAt,
        expiresAt: row.expiresAt,
      };
    }
  }
  return cached;
}

async function performSportRefresh(
  sport: Sport,
  requestId: string,
  now = new Date(),
): Promise<RefreshOutcome> {
  const refreshStartedAt = Date.now();
  const provider = getSportsProvider(sport);
  if (!isDatabaseConfigured() || !provider.isConfigured()) {
    return {
      sport,
      provider: provider.provider,
      status: "skipped",
      reason: "unconfigured",
      refreshed: 0,
      durationMs: Date.now() - refreshStartedAt,
    };
  }

  await seedConfiguredTeams(getDatabase(), now);
  const lease = await acquireRefreshLease({
    provider: provider.provider,
    operation: provider.refreshOperation,
    scope: provider.refreshScope,
    requestId,
    now,
  });
  if (!lease) {
    return {
      sport,
      provider: provider.provider,
      status: "skipped",
      reason: "locked",
      refreshed: 0,
      durationMs: Date.now() - refreshStartedAt,
    };
  }

  const startedAt = Date.now();
  try {
    const result = await provider.refresh({
      now,
      cachedTeams: await cachedMetadata(sport, now),
      previousFixtures:
        sport === "soccer"
          ? await readSupplementalGames(
              new Date(now.getTime() - RESULT_RETENTION_DAYS * 86400000),
            )
          : undefined,
      cache: {
        read: (key) => readCache(key, now),
        readStale: readCacheStale,
        write: (entry) => writeCache(entry, now),
      },
    });
    const failures = [...result.failures];
    let refreshed = 0;
    for (const bundle of result.bundles) {
      try {
        await persistSportsTeamData({ bundle, fetchedAt: now });
        refreshed += 1;
        logIngestion("info", {
          requestId,
          sport,
          provider: provider.provider,
          operation: "refresh_team",
          scope: bundle.schedule.team.slug,
          status: "succeeded",
          durationMs: Date.now() - startedAt,
        });
      } catch (error) {
        const errorCode = providerErrorCode(error);
        failures.push({
          teamSlug: bundle.schedule.team.slug,
          code: errorCode,
        });
        logIngestion("warn", {
          requestId,
          sport,
          provider: provider.provider,
          operation: "refresh_team",
          scope: bundle.schedule.team.slug,
          status: "failed",
          errorCode,
          durationMs: Date.now() - startedAt,
        });
      }
    }
    for (const diagnostic of result.diagnostics ?? []) {
      await recordProviderDiagnostic({
        ...diagnostic,
        scope: provider.refreshScope,
        requestId,
        errorCode: diagnostic.code,
        errorMessage: diagnostic.message,
        now,
      });
    }
    const failure = failures[0];
    await completeRefreshLease({
      ...lease,
      status: failure ? "failed" : "succeeded",
      cacheResult: refreshed ? "refreshed" : "stale",
      errorCode: failure?.code,
      errorMessage: failure ? `${sport} refresh was incomplete` : undefined,
    });
    logIngestion(failure ? "warn" : "info", {
      requestId,
      sport,
      provider: provider.provider,
      operation: provider.refreshOperation,
      scope: provider.refreshScope,
      status: failure ? "failed" : "succeeded",
      errorCode: failure?.code,
      refreshed,
      durationMs: Date.now() - startedAt,
    });

    return {
      sport,
      provider: provider.provider,
      status: failure ? "failed" : "succeeded",
      errorCode: failure?.code,
      refreshed,
      durationMs: Date.now() - refreshStartedAt,
    };
  } catch (error) {
    const errorCode = providerErrorCode(error);
    await completeRefreshLease({
      ...lease,
      status: "failed",
      cacheResult: "stale",
      errorCode,
      errorMessage:
        error instanceof Error ? error.message : `${sport} refresh failed`,
    });
    logIngestion("warn", {
      requestId,
      sport,
      provider: provider.provider,
      operation: provider.refreshOperation,
      scope: provider.refreshScope,
      status: "failed",
      errorCode,
      durationMs: Date.now() - startedAt,
    });
    return {
      sport,
      provider: provider.provider,
      status: "failed",
      errorCode,
      refreshed: 0,
      durationMs: Date.now() - refreshStartedAt,
    };
  }
}

export function refreshSportData(
  sport: Sport,
  requestId: string = crypto.randomUUID(),
  now = new Date(),
) {
  const running = inProcessRefresh.get(sport);
  if (running) return running;
  const refresh = performSportRefresh(sport, requestId, now).finally(() => {
    inProcessRefresh.delete(sport);
  });
  inProcessRefresh.set(sport, refresh);
  return refresh;
}

async function storedSchedule(slug: TeamSlug, now: Date) {
  try {
    return await readStoredSchedule(slug, now);
  } catch {
    return undefined;
  }
}

export async function getTeamSchedule(
  slug: TeamSlug,
  options: { now?: Date; forceRefresh?: boolean; requestId?: string } = {},
) {
  const now = options.now ?? new Date();
  const requestId = options.requestId ?? crypto.randomUUID();
  const team = getTeam(slug)!;
  if (isDemoMode() || !isDatabaseConfigured()) {
    return demoSchedule(slug, now);
  }

  const cached = await storedSchedule(slug, now);
  if (cached && !options.forceRefresh) {
    if (cached.freshness.mode !== "live") {
      scheduleRefresh(team.sport, requestId);
    }
    return cached;
  }

  if (!options.forceRefresh) {
    scheduleRefresh(team.sport, requestId);
    return demoSchedule(slug, now);
  }
  await refreshSportData(team.sport, requestId, now).catch(() => undefined);
  return (await storedSchedule(slug, now)) ?? cached ?? demoSchedule(slug, now);
}

export async function getDashboardData(
  options: { now?: Date; requestId?: string } = {},
) {
  const now = options.now ?? new Date();
  const requestId = options.requestId ?? crypto.randomUUID();
  const entries = await Promise.all(
    teams.map(async (team) => {
      const schedule = await getTeamSchedule(team.slug, { now, requestId });
      return [team.slug, schedule];
    }),
  );
  return Object.fromEntries(entries) as DashboardData;
}

async function boardScheduleForTeam(
  slug: TeamSlug,
  now: Date,
  requestId: string,
  fromKv?: GameSchedule,
): Promise<GameSchedule> {
  if (fromKv) return fromKv;
  const stored = await storedSchedule(slug, now);
  if (stored) return applyScheduleMode(stored, now);
  const team = getTeam(slug)!;
  scheduleRefresh(team.sport, requestId);
  return demoSchedule(slug, now);
}

async function completeDashboard(
  now: Date,
  requestId: string,
  kvBoard?: Partial<Record<TeamSlug, GameSchedule>>,
) {
  const stale = new Set<Sport>();
  const entries = await Promise.all(
    getConfiguredTeams().map(async (team) => {
      const schedule = await boardScheduleForTeam(
        team.slug,
        now,
        requestId,
        kvBoard?.[team.slug],
      );
      if (schedule.freshness.mode === "stale") stale.add(team.sport);
      return [team.slug, schedule] as const;
    }),
  );
  for (const sport of stale) scheduleRefresh(sport, requestId);
  return Object.fromEntries(entries) as DashboardData;
}

export async function getCachedDashboardData() {
  if (isDemoMode() || !isDatabaseConfigured()) {
    return getDashboardData();
  }
  const now = new Date();
  const requestId = crypto.randomUUID();
  try {
    if (Date.now() - boardMemo.at < MEMO_MS && boardMemo.data) {
      return boardMemo.data;
    }
    const fromKv = await readBoardFromKv(now);
    const data = await completeDashboard(now, requestId, fromKv ?? undefined);
    boardMemo = { at: Date.now(), data };
    return data;
  } catch {
    return getDashboardData();
  }
}

async function storedSnapshot(gameId: string, now: Date) {
  try {
    return await readStoredSnapshot(gameId, now);
  } catch {
    return undefined;
  }
}

export async function getGameDetail(
  gameId: string,
  options: { now?: Date; requestId?: string } = {},
): Promise<GameDetailData | undefined> {
  const now = options.now ?? new Date();
  const requestId = options.requestId ?? crypto.randomUUID();
  const demoSnapshot = getSnapshot(gameId, now);
  if (demoSnapshot) return { snapshot: demoSnapshot };
  if (isDemoMode() || !isDatabaseConfigured()) return undefined;

  const memo = gameMemo.get(gameId);
  if (memo && Date.now() - memo.at < MEMO_MS && memo.snapshot) {
    return { snapshot: memo.snapshot };
  }

  const fromKv = await readGameFromKv(gameId, now);
  if (fromKv) {
    if (fromKv.freshness.mode === "stale") {
      scheduleRefresh(fromKv.game.sport, requestId);
    }
    gameMemo.set(gameId, { at: Date.now(), snapshot: fromKv });
    return { snapshot: fromKv };
  }

  const snapshot = await storedSnapshot(gameId, now);
  if (snapshot?.freshness.mode === "stale") {
    scheduleRefresh(snapshot.game.sport, requestId);
  }
  if (!snapshot) return undefined;
  gameMemo.set(gameId, { at: Date.now(), snapshot });
  return { snapshot };
}

export function getConfiguredTeams() {
  return teams;
}
