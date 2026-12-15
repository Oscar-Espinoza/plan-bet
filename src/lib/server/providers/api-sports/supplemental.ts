import type { ProviderCache, ProviderDiagnostic } from "../contracts";
import { providerErrorCode } from "../provider-error";
import { ApiSportsClient, isApiSportsConfigured } from "./client";
import { API_SPORTS_PROVIDER, TRACKED_SOCCER_IDS } from "./normalize";
import type { ApiSportsFixture } from "./schemas";
import { normalizeApiSportsGameUpdate } from "./normalize";
import type { ProviderGameUpdate } from "../contracts";

const HOUR_MS = 60 * 60 * 1000;
const MAX_RECONCILE_PER_RUN = 4;
const DAY_MS = 24 * HOUR_MS;

/**
 * The free plan serves fixtures by date for yesterday, today and tomorrow
 * only, at 100 requests a day. Today changes most (kickoffs, live scores,
 * finals), tomorrow only by reschedule, yesterday only for a final that ran
 * past midnight UTC: 12 + 4 + 2 = at most 18 requests a day from the hourly
 * refresh.
 */
const WINDOW = [
  { offsetDays: -1, ttlMs: 12 * HOUR_MS },
  { offsetDays: 0, ttlMs: 2 * HOUR_MS },
  { offsetDays: 1, ttlMs: 6 * HOUR_MS },
] as const;

/**
 * Tracked clubs' fixtures in API-Sports' date window, through
 * `provider_cache`. Only the tracked clubs' rows are cached, so a busy day's
 * ~1,000 fixtures never reach D1. A day the vendor fails falls back to its
 * last cached rows; a failure is a diagnostic, never a failed refresh.
 */
export async function loadTrackedSoccerFixtures(input: {
  cache: ProviderCache;
  now: Date;
}): Promise<{
  fixtures: ApiSportsFixture[];
  diagnostics: ProviderDiagnostic[];
}> {
  if (!isApiSportsConfigured()) return { fixtures: [], diagnostics: [] };
  let client: ApiSportsClient | undefined;
  const fixtures: ApiSportsFixture[] = [];
  const diagnostics: ProviderDiagnostic[] = [];

  for (const day of WINDOW) {
    const date = new Date(input.now.getTime() + day.offsetDays * DAY_MS)
      .toISOString()
      .slice(0, 10);
    const key = {
      provider: API_SPORTS_PROVIDER,
      kind: "tracked_fixtures",
      scope: `soccer:${date}`,
    };
    const hit = (await input.cache.read(key).catch(() => undefined)) as
      ApiSportsFixture[] | undefined;
    if (Array.isArray(hit)) {
      fixtures.push(...hit);
      continue;
    }
    try {
      client ??= new ApiSportsClient({ maxRequests: WINDOW.length });
      const tracked = (await client.getFixturesByDate("soccer", date)).filter(
        (fixture) =>
          TRACKED_SOCCER_IDS.has(fixture.homeTeamId) ||
          TRACKED_SOCCER_IDS.has(fixture.awayTeamId),
      );
      await input.cache.write({ ...key, payload: tracked, ttlMs: day.ttlMs });
      fixtures.push(...tracked);
      diagnostics.push({
        provider: API_SPORTS_PROVIDER,
        operation: "supplemental_fixtures",
        status: "succeeded",
      });
    } catch (error) {
      const code = providerErrorCode(error);
      const stale = (await input.cache
        .readStale(key)
        .catch(() => undefined)) as ApiSportsFixture[] | undefined;
      if (Array.isArray(stale)) fixtures.push(...stale);
      diagnostics.push({
        provider: API_SPORTS_PROVIDER,
        operation: "supplemental_fixtures",
        status: "failed",
        code: code === "persistence_error" ? "unavailable" : code,
        message: `API-Sports fixtures for ${date} were unavailable`,
      });
    }
  }
  return { fixtures, diagnostics };
}

/**
 * Settlement's by-id re-read for cup ties stored under API-Sports. One
 * request per game (the free plan rejects batch `ids=`), capped per run so a
 * fixture that never reaches a final can't drain the daily quota.
 */
export const apiSportsGameUpdates = {
  provider: API_SPORTS_PROVIDER,
  sport: "soccer" as const,
  isConfigured: isApiSportsConfigured,
  async fetchGameUpdates(input: {
    providerGameIds: string[];
    now: Date;
  }): Promise<ProviderGameUpdate[]> {
    const ids = input.providerGameIds.slice(0, MAX_RECONCILE_PER_RUN);
    if (!ids.length) return [];
    const client = new ApiSportsClient({ maxRequests: ids.length });
    const updates: ProviderGameUpdate[] = [];
    let lastError: unknown;
    for (const id of ids) {
      try {
        const fixture = await client.getFixtureById(Number(id));
        if (fixture) {
          updates.push(normalizeApiSportsGameUpdate(fixture, input.now));
        }
      } catch (error) {
        lastError = error;
      }
    }
    if (!updates.length && lastError) throw lastError;
    return updates;
  },
};
