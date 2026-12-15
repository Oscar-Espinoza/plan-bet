import { soccerSlugs, type SoccerSlug } from "../team-feeds";
import type { EspnMatch } from "../espn/soccer";
import {
  gameScheduleSchema,
  gameSnapshotSchema,
  type GameResult,
  type GameSchedule,
  type GameStatus,
  type GameSummary,
  type TeamSlug,
} from "../../domain/contracts";
import {
  RESULT_RETENTION_DAYS,
  TERMINAL_STATUSES,
  type ProviderGameUpdate,
  type ProviderSnapshot,
} from "../contracts";
import { getTeam } from "../../domain/seed";
import { matchFixture } from "./match";
import type { ApiSportsFixture } from "./schemas";
import { API_SPORTS_TEAM_IDS } from "./teams";

export const API_SPORTS_PROVIDER = "api-sports";
export const API_SPORTS_ATTRIBUTION = {
  name: "API-Football",
  url: "https://www.api-football.com/",
} as const;

const TRACKED_SLUGS_BY_ID = new Map<number, TeamSlug>(
  soccerSlugs.map((slug) => [API_SPORTS_TEAM_IDS[slug], slug]),
);

/**
 * API-Sports' ids for the competitions football-data's plan carries (La Liga,
 * Champions League). football-data stays their one source, so a fixture in
 * either is never added from here, whatever its kickoff or status.
 */
const FOOTBALL_DATA_LEAGUE_IDS = new Set([140, 2]);

/** Football ids of the clubs the board follows, for filtering a day's pull. */
export const TRACKED_SOCCER_IDS = new Set(TRACKED_SLUGS_BY_ID.keys());

const LIVE = new Set(["1H", "HT", "2H", "ET", "BT", "P", "LIVE", "INT"]);
const FINISHED = new Set(["FT", "AET", "PEN"]);
const POSTPONED = new Set(["PST", "SUSP"]);
// An awarded match or a walkover was not played over 90 minutes, so it
// voids rather than grading on a score nobody kicked.
const CANCELLED = new Set(["CANC", "ABD", "AWD", "WO"]);

export function normalizeApiSportsStatus(short: string): GameStatus {
  const code = short.toUpperCase();
  if (code === "NS" || code === "TBD") return "scheduled";
  if (LIVE.has(code)) return "live";
  if (FINISHED.has(code)) return "finished";
  if (POSTPONED.has(code)) return "postponed";
  if (CANCELLED.has(code)) return "cancelled";
  return "unknown";
}

const COMPLETION: Record<string, GameResult["completion"]> = {
  FT: "regulation",
  AET: "extra",
  PEN: "shootout",
};

/**
 * Only a provider-confirmed final carries a result, and it says how the
 * match got there: settlement voids anything decided after 90 minutes.
 */
function toGameResult(
  fixture: ApiSportsFixture,
  fetchedAt: Date,
): GameResult | undefined {
  if (normalizeApiSportsStatus(fixture.status) !== "finished") return undefined;
  const home = fixture.goals?.home;
  const away = fixture.goals?.away;
  if (home == null || away == null) return undefined;
  return {
    homeScore: home,
    awayScore: away,
    completion: COMPLETION[fixture.status.toUpperCase()],
    source: API_SPORTS_PROVIDER,
    observedAt: fetchedAt.toISOString(),
  };
}

/** "TBD": the date is set, the kickoff time is a placeholder. */
function startTime(fixture: ApiSportsFixture) {
  return fixture.status.toUpperCase() === "TBD"
    ? { startTimeTbd: true, scheduledDate: fixture.kickoff.slice(0, 10) }
    : {};
}

function providerGameId(id: number) {
  return `${API_SPORTS_PROVIDER}-${id}`;
}

export function normalizeApiSportsGameUpdate(
  fixture: ApiSportsFixture,
  fetchedAt: Date,
): ProviderGameUpdate {
  return {
    canonicalGameId: providerGameId(fixture.id),
    status: normalizeApiSportsStatus(fixture.status),
    scheduledAt: fixture.kickoff,
    ...startTime(fixture),
    result: toGameResult(fixture, fetchedAt),
  };
}

/** What the football-data pass already knows about the team's form. */
export type SupplementalFormSource = {
  recentForm: ("W" | "D" | "L")[];
  observedAt: string;
  sourceUrl: string;
};

function apiGame(
  slug: SoccerSlug,
  fixture: ApiSportsFixture,
  fetchedAt: Date,
): GameSummary {
  const homeTeamSlug = TRACKED_SLUGS_BY_ID.get(fixture.homeTeamId);
  const awayTeamSlug = TRACKED_SLUGS_BY_ID.get(fixture.awayTeamId);
  const routeId = `${providerGameId(fixture.id)}-${slug}`;
  return {
    id: routeId,
    sport: "soccer",
    teamSlug: slug,
    competition: fixture.league,
    // Tracked clubs keep the board's own names (so a cup Clásico reads the
    // same from either route); the opponent is as sent.
    homeTeam: homeTeamSlug ? getTeam(homeTeamSlug)!.name : fixture.homeTeam,
    awayTeam: awayTeamSlug ? getTeam(awayTeamSlug)!.name : fixture.awayTeam,
    homeTeamCrestUrl: fixture.homeLogo,
    awayTeamCrestUrl: fixture.awayLogo,
    homeTeamSlug,
    awayTeamSlug,
    scheduledAt: fixture.kickoff,
    ...startTime(fixture),
    venue: fixture.venue,
    status: normalizeApiSportsStatus(fixture.status),
    result: toGameResult(fixture, fetchedAt),
  };
}

function fixtureSnapshot(input: {
  game: GameSummary;
  provider: "api-sports" | "espn";
  id: string;
  round?: string;
  url: string;
  teamName: string;
  form: SupplementalFormSource;
  fetchedAt: Date;
}): ProviderSnapshot {
  const { game, provider, form, fetchedAt } = input;
  const { id: routeId, teamSlug: slug } = game;
  const observedAt = fetchedAt.toISOString();
  const sourceIds = {
    schedule: `${routeId}-source-schedule`,
    form: `${routeId}-source-form`,
  };
  const trackedIsHome = game.homeTeamSlug === slug;
  const factPrefix = `${routeId}-fact`;
  const facts = [
    {
      id: `${factPrefix}-schedule`,
      label: "Scheduled time",
      value: game.scheduledAt,
      valueType: "datetime" as const,
      sourceId: sourceIds.schedule,
      observedAt,
    },
    {
      id: `${factPrefix}-matchup`,
      label: "Matchup",
      value: `${game.homeTeam} (home) vs ${game.awayTeam} (away); ${input.teamName} is ${trackedIsHome ? "at home" : "away"}`,
      sourceId: sourceIds.schedule,
      observedAt,
    },
    {
      id: `${factPrefix}-competition`,
      label: "Competition",
      value: game.competition,
      sourceId: sourceIds.schedule,
      observedAt,
    },
    {
      id: `${factPrefix}-stage`,
      label: "Competition stage",
      value: input.round ?? "Not provided",
      sourceId: sourceIds.schedule,
      observedAt,
    },
    {
      id: `${factPrefix}-status`,
      label: "Fixture status",
      value: game.status,
      sourceId: sourceIds.schedule,
      observedAt,
    },
    {
      id: `${factPrefix}-venue`,
      label: "Venue",
      value: game.venue ?? "Not provided",
      sourceId: sourceIds.schedule,
      observedAt,
    },
    // A cup tie has no league table behind it; say so instead of borrowing
    // the La Liga row.
    {
      id: `${factPrefix}-standing`,
      label: "Competition standing",
      value: "Not provided",
      sourceId: sourceIds.schedule,
      observedAt,
    },
    ...(game.result
      ? [
          {
            id: `${factPrefix}-final-score`,
            label: "Final score",
            value: `${game.homeTeam} ${game.result.homeScore} – ${game.result.awayScore} ${game.awayTeam}${game.result.completion && game.result.completion !== "regulation" ? ` (after ${game.result.completion === "shootout" ? "penalties" : "extra time"})` : ""}`,
            sourceId: sourceIds.schedule,
            observedAt: game.result.observedAt,
          },
        ]
      : []),
    {
      id: `${factPrefix}-form`,
      label: "Last five completed league and Champions League matches",
      value: form.recentForm.length
        ? form.recentForm.join(" · ")
        : "Not provided",
      sourceId: sourceIds.form,
      observedAt: form.observedAt,
    },
  ];
  const snapshot = gameSnapshotSchema.parse({
    game,
    context: {
      kind: "soccer",
      recentForm: form.recentForm,
      availability: [],
      matchupNotes: [],
    },
    sources: [
      {
        id: sourceIds.schedule,
        name: provider === "espn" ? "ESPN fixtures" : "API-Football fixtures",
        description:
          "Fixture time, competition, round, teams, status, venue and score.",
        provider,
        operation: provider === "espn" ? "team_schedule" : "fixtures_by_date",
        url: input.url,
        observedAt,
      },
      {
        id: sourceIds.form,
        name: "football-data.org completed matches",
        description:
          "Last five completed league and Champions League matches from the tracked team perspective.",
        provider: "football-data",
        operation: "recent_matches",
        url: form.sourceUrl,
        observedAt: form.observedAt,
      },
    ],
    evidenceFacts: facts,
    freshness: {
      mode: "live",
      provider,
      sourceObservedAt: observedAt,
      fetchedAt: observedAt,
      expiresAt: new Date(fetchedAt.getTime() + 60 * 60 * 1000).toISOString(),
      attribution:
        provider === "espn"
          ? { name: "ESPN", url: "https://www.espn.com/soccer/" }
          : API_SPORTS_ATTRIBUTION,
    },
  });
  return {
    provider,
    providerGameId: input.id,
    canonicalGameId: provider + "-" + input.id,
    route: { id: routeId, teamSlug: slug },
    snapshot,
  };
}

const UPCOMING: readonly GameStatus[] = ["scheduled", "live", "postponed"];
// A kickoff can slip a little without the vendor saying so yet.
const LATE_KICKOFF_MS = 3 * 60 * 60 * 1000;

/**
 * Whether a supplemental game belongs in the team's upcoming list. The date
 * window reaches back to yesterday, so a game that was due earlier and is
 * neither live nor finished (postponed, suspended, never updated) is kept as
 * a snapshot for settlement but never takes the board's next-match slot.
 */
function isUpcoming(game: GameSummary, now: Date) {
  if (game.status === "live") return true;
  const kickoff = Date.parse(game.scheduledAt);
  if (game.status === "scheduled") {
    return kickoff >= now.getTime() - LATE_KICKOFF_MS;
  }
  return game.status === "postponed" && kickoff >= now.getTime();
}

/**
 * Adds the fixtures football-data's plan doesn't carry (cups, Supercopa,
 * friendlies) to a team's football-data schedule. A fixture football-data
 * already has, matched by kickoff, is dropped: football-data stays the one
 * source for every match it covers, so no game is listed twice.
 */
export function mergeSupplementalFixtures(input: {
  slug: SoccerSlug;
  schedule: GameSchedule;
  snapshots: ProviderSnapshot[];
  /** Kickoffs of every match football-data returned, upcoming and recent. */
  knownKickoffs: string[];
  fixtures: readonly ApiSportsFixture[];
  espn: EspnMatch[];
  previous: GameSummary[];
  form: SupplementalFormSource;
  fetchedAt: Date;
}): { schedule: GameSchedule; snapshots: ProviderSnapshot[] } {
  const teamId = API_SPORTS_TEAM_IDS[input.slug];
  const known = input.knownKickoffs.map((kickoff) => ({ kickoff }));
  const retainedFrom =
    input.fetchedAt.getTime() - RESULT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const extra = [
    ...new Map(input.fixtures.map((fixture) => [fixture.id, fixture])).values(),
  ].filter(
    (fixture) =>
      (fixture.homeTeamId === teamId || fixture.awayTeamId === teamId) &&
      !(fixture.leagueId && FOOTBALL_DATA_LEAGUE_IDS.has(fixture.leagueId)) &&
      Date.parse(fixture.kickoff) >= retainedFrom &&
      !matchFixture({ scheduledAt: fixture.kickoff }, known),
  );
  // Prefer the original source once a route exists, even when another
  // provider starts listing the same game. IDs own wagers and discussions.
  const prior = input.previous.map((game) => ({
    kickoff: game.scheduledAt,
    id: game.id,
  }));
  const candidates = [
    ...input.espn.map((m) => ({ ...m, provider: "espn" as const })),
    ...extra.map((f) => ({
      id: String(f.id),
      game: apiGame(input.slug, f, input.fetchedAt),
      round: f.round,
      url: "https://v3.football.api-sports.io/fixtures",
      provider: API_SPORTS_PROVIDER as "api-sports",
    })),
  ];
  const added: ProviderSnapshot[] = [];
  for (const item of candidates) {
    const game = item.game;
    const priorMatch = matchFixture(game, prior);
    if (
      priorMatch &&
      !priorMatch.id.startsWith(item.provider + "-" + item.id + "-")
    )
      continue;
    if (matchFixture(game, known)) continue;
    known.push({ kickoff: game.scheduledAt });
    added.push(
      fixtureSnapshot({
        ...item,
        teamName: input.schedule.team.name,
        form: input.form,
        fetchedAt: input.fetchedAt,
      }),
    );
  }
  if (!added.length)
    return { schedule: input.schedule, snapshots: input.snapshots };
  const upcoming = added
    .map((item) => item.snapshot.game)
    .filter((game) => isUpcoming(game, input.fetchedAt));
  const games = [...input.schedule.games, ...upcoming]
    .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
    .slice(0, 5);
  const kept = added.filter(
    (item) =>
      TERMINAL_STATUSES.includes(item.snapshot.game.status) ||
      UPCOMING.includes(item.snapshot.game.status),
  );
  return {
    schedule: gameScheduleSchema.parse({ ...input.schedule, games }),
    snapshots: [...input.snapshots, ...kept],
  };
}
