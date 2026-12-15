import { espnFixtures, type EspnMatch } from "../espn/soccer";
import type { GameSummary, TeamSlug } from "../../domain/contracts";
import type {
  CachedTeamMetadata,
  ProviderCache,
  ProviderDiagnostic,
  ProviderRefreshFailure,
  SportsProvider,
} from "../contracts";
import { mergeSupplementalFixtures } from "../api-sports/normalize";
import { loadTrackedSoccerFixtures } from "../api-sports/supplemental";
import type { ApiSportsFixture } from "../api-sports/schemas";
import { FootballDataClient } from "./client";
import {
  FOOTBALL_DATA_PROVIDER,
  normalizeFootballGameUpdate,
  normalizeSoccerTeamData,
  SOCCER_PROVIDER_IDS,
} from "./normalize";
import type { FootballDataTeam } from "./schemas";
import { providerErrorCode } from "../provider-error";
import { providerEnv } from "../worker-env";

type SoccerSlug = keyof typeof SOCCER_PROVIDER_IDS;

function formatDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function cachedProviderTeam(
  slug: SoccerSlug,
  cached: CachedTeamMetadata | undefined,
): FootballDataTeam | undefined {
  if (!cached) return undefined;
  return {
    id: SOCCER_PROVIDER_IDS[slug],
    name: cached.team.name,
    shortName: cached.team.shortName,
    tla: cached.team.abbreviation,
    crest: cached.team.crestUrl,
    lastUpdated: cached.sourceObservedAt.toISOString(),
  };
}

/**
 * The supplemental fixtures are extra: a bad one is a diagnostic and the
 * team keeps its football-data schedule, never a failed team refresh.
 */
function safeMerge(
  diagnostics: ProviderDiagnostic[],
  fallback: ReturnType<typeof normalizeSoccerTeamData>,
  input: Parameters<typeof mergeSupplementalFixtures>[0],
) {
  try {
    return mergeSupplementalFixtures(input);
  } catch (error) {
    diagnostics.push({
      provider: "api-sports",
      operation: "supplemental_merge",
      status: "failed",
      code: "invalid_payload",
      message: error instanceof Error ? error.name : "merge failed",
    });
    return fallback;
  }
}

export class FootballDataProvider implements SportsProvider {
  readonly sport = "soccer" as const;
  readonly provider = FOOTBALL_DATA_PROVIDER;
  readonly refreshOperation = "refresh_soccer";
  readonly refreshScope = "configured-teams";
  readonly teamSlugs = Object.keys(SOCCER_PROVIDER_IDS) as SoccerSlug[];

  isConfigured() {
    return Boolean(providerEnv("FOOTBALL_DATA_API_TOKEN"));
  }

  async refresh(input: {
    now: Date;
    cachedTeams: Partial<Record<TeamSlug, CachedTeamMetadata>>;
    cache?: ProviderCache;
    previousFixtures?: GameSummary[];
  }) {
    const client = new FootballDataClient();
    const standings = await client.getLaLigaStandings();
    const bundles = [];
    const failures: ProviderRefreshFailure[] = [];
    // football-data's plan carries La Liga and the Champions League only;
    // cups, the Supercopa and friendlies come from API-Sports' date window.
    let supplemental: ApiSportsFixture[] = [];
    let diagnostics: ProviderDiagnostic[] = [];
    if (input.cache) {
      ({ fixtures: supplemental, diagnostics } =
        await loadTrackedSoccerFixtures({
          cache: input.cache,
          now: input.now,
        }));
    }

    for (const slug of this.teamSlugs) {
      try {
        const providerId = SOCCER_PROVIDER_IDS[slug];
        const cachedTeam = cachedProviderTeam(slug, input.cachedTeams[slug]);
        const team = cachedTeam ?? (await client.getTeam(providerId));
        const dateTo = new Date(input.now);
        dateTo.setUTCFullYear(dateTo.getUTCFullYear() + 1);
        const [upcoming, recent] = await Promise.all([
          client.getTeamMatches(providerId, "upcoming_matches", {
            dateFrom: formatDate(input.now),
            dateTo: formatDate(dateTo),
            limit: "50",
          }),
          client.getTeamMatches(providerId, "recent_matches", {
            status: "FINISHED",
            limit: "20",
          }),
        ]);
        const footballData = normalizeSoccerTeamData({
          slug,
          team,
          upcoming: upcoming.matches,
          recent: recent.matches,
          standings,
          fetchedAt: input.now,
        });
        const lastFinished = recent.matches
          .filter((match) => match.status === "FINISHED")
          .sort((a, b) => b.utcDate.localeCompare(a.utcDate))[0];
        const previous = (input.previousFixtures ?? []).filter(
          (g) =>
            g.teamSlug === slug ||
            g.homeTeamSlug === slug ||
            g.awayTeamSlug === slug,
        );
        let espn: EspnMatch[] = [];
        try {
          espn = await espnFixtures(slug, input.now, previous);
          diagnostics.push({
            provider: "espn",
            operation: "team_schedule",
            status: "succeeded",
          });
        } catch (error) {
          const code = providerErrorCode(error);
          diagnostics.push({
            provider: "espn",
            operation: "team_schedule",
            status: "failed",
            code: code === "persistence_error" ? "unavailable" : code,
          });
          // Do not erase a still-upcoming cup tie if the team feed is down.
          if (
            previous.some(
              (g) =>
                g.id.startsWith("espn-") &&
                (g.status === "live" ||
                  (g.status === "scheduled" &&
                    Date.parse(g.scheduledAt) >= input.now.getTime())),
            )
          )
            throw error;
        }
        const normalized = safeMerge(diagnostics, footballData, {
          slug,
          schedule: footballData.schedule,
          snapshots: footballData.snapshots,
          knownKickoffs: [...upcoming.matches, ...recent.matches].map(
            (match) => match.utcDate,
          ),
          fixtures: supplemental,
          espn,
          previous,
          form: {
            recentForm:
              footballData.schedule.context.kind === "soccer"
                ? footballData.schedule.context.recentForm
                : [],
            observedAt: lastFinished?.lastUpdated ?? input.now.toISOString(),
            sourceUrl: `https://api.football-data.org/v4/teams/${providerId}/matches`,
          },
          fetchedAt: input.now,
        });
        bundles.push({
          provider: this.provider,
          providerExternalId: String(providerId),
          metadataRefreshed: !cachedTeam,
          metadataObservedAt: new Date(team.lastUpdated ?? input.now),
          schedule: normalized.schedule,
          snapshots: normalized.snapshots,
        });
      } catch (error) {
        failures.push({ teamSlug: slug, code: providerErrorCode(error) });
      }
    }

    return { bundles, failures, diagnostics };
  }

  async fetchGameUpdates(input: { providerGameIds: string[]; now: Date }) {
    if (!input.providerGameIds.length) return [];
    const response = await new FootballDataClient().getMatchesById(
      input.providerGameIds.map(Number),
    );
    return response.matches.map((match) =>
      normalizeFootballGameUpdate(match, input.now),
    );
  }
}
