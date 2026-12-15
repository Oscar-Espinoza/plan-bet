import { z } from "zod";
import {
  gameSummarySchema,
  type GameSummary,
  type GameStatus,
  type GameResult,
} from "../../domain/contracts";
import { defaultFetch, fetchWithTimeout } from "../abort-timeout";
import { ProviderError } from "../provider-error";
import { soccerSlugs, teamFeeds, type SoccerSlug } from "../team-feeds";
import { getTeam } from "../../domain/seed";
import { TERMINAL_STATUSES, type ProviderGameUpdate } from "../contracts";

const base = "https://site.api.espn.com/apis/site/v2/sports/soccer/all";
const digits = z.string().regex(/^\d+$/);
const competitor = z.object({
  homeAway: z.enum(["home", "away"]),
  team: z.object({
    id: digits,
    displayName: z.string().trim().min(1),
    logo: z.url().optional(),
  }),
  score: z
    .union([
      digits.transform(Number),
      z
        .object({ value: z.number().int().nonnegative() })
        .transform((s) => s.value),
    ])
    .nullish(),
});
const competition = z
  .object({
    id: digits,
    date: z.union([
      z.iso.datetime({ offset: true }),
      z.iso.datetime({ offset: true, precision: -1 }),
    ]),
    timeValid: z.boolean().optional(),
    status: z.object({
      type: z.object({
        name: z.string(),
        state: z.string(),
        completed: z.boolean(),
        detail: z.string().optional(),
      }),
    }),
    venue: z.object({ fullName: z.string().optional() }).nullish(),
    competitors: z.array(competitor).length(2),
  })
  .refine(
    (c) =>
      c.competitors[0]!.homeAway !== c.competitors[1]!.homeAway &&
      c.competitors[0]!.team.id !== c.competitors[1]!.team.id,
  );
const event = z.object({
  id: digits,
  league: z.object({ slug: z.string().min(1), name: z.string().trim().min(1) }),
  seasonType: z.object({ name: z.string().optional() }).optional(),
  timeValid: z.boolean().optional(),
  competitions: z.array(competition).length(1),
});
const schedule = z.object({
  team: z.object({ id: digits }),
  events: z.array(event),
});
const summary = z.object({
  header: z.object({
    id: digits,
    competitions: z.array(competition).length(1),
  }),
});
const slugs = new Map<string, SoccerSlug>(
  soccerSlugs.map((s) => [String(teamFeeds[s].espn), s]),
);

async function load(url: string): Promise<unknown> {
  const res = await fetchWithTimeout(
    defaultFetch(),
    url,
    { headers: { Accept: "application/json" } },
    7500,
  );
  if (!res.ok)
    throw new ProviderError(
      res.status === 429 ? "rate_limited" : "unavailable",
      "ESPN unavailable",
      "soccer_schedule",
    );
  return res.json();
}

function update(
  c: z.infer<typeof competition>,
  now: Date,
  valid = c.timeValid,
): ProviderGameUpdate {
  const { name, state, completed, detail } = c.status.type;
  const home = c.competitors.find((t) => t.homeAway === "home")!;
  const away = c.competitors.find((t) => t.homeAway === "away")!;
  let status: GameStatus = "unknown";
  let result: GameResult | undefined;
  if (name === "STATUS_POSTPONED") status = "postponed";
  else if (
    ["STATUS_CANCELED", "STATUS_CANCELLED", "STATUS_ABANDONED"].includes(name)
  )
    status = "cancelled";
  else if (completed && state === "post") {
    // A running score, ambiguous final or missing score cannot settle a wager.
    const completion =
      /PENALTY|SHOOTOUT/.test(name) || /penalt|\bpens?\b/i.test(detail ?? "")
        ? "shootout"
        : /EXTRA_TIME/.test(name) || /extra time|\baet\b/i.test(detail ?? "")
          ? "extra"
          : name === "STATUS_FULL_TIME" && detail === "FT"
            ? "regulation"
            : undefined;
    if (completion && home.score != null && away.score != null) {
      status = "finished";
      result = {
        homeScore: home.score,
        awayScore: away.score,
        completion,
        source: "espn",
        observedAt: now.toISOString(),
      };
    }
  } else if (state === "in") status = "live";
  else if (
    state === "pre" &&
    ["STATUS_SCHEDULED", "STATUS_TIME_TBD"].includes(name)
  )
    status = "scheduled";
  const scheduledAt = new Date(c.date).toISOString();
  return {
    canonicalGameId: "espn-" + c.id,
    status,
    scheduledAt,
    result,
    ...(valid === false || name === "STATUS_TIME_TBD"
      ? { startTimeTbd: true, scheduledDate: scheduledAt.slice(0, 10) }
      : {}),
  };
}

export type EspnMatch = {
  game: GameSummary;
  id: string;
  url: string;
  round?: string;
};

async function byId(id: string, now: Date) {
  const url = base + "/summary?event=" + digits.parse(id);
  const { header } = summary.parse(await load(url));
  const c = header.competitions[0]!;
  if (header.id !== id || c.id !== id)
    throw new ProviderError(
      "invalid_payload",
      "Unexpected event",
      "soccer_summary",
    );
  return { url, change: update(c, now) };
}

// Follow the club across competitions. The schedule drops matches at kickoff,
// so re-read stored fixtures by their original ID until the final whistle.
export async function espnFixtures(
  slug: SoccerSlug,
  now: Date,
  previous: GameSummary[],
) {
  const teamId = String(teamFeeds[slug].espn);
  const url = base + "/teams/" + teamId + "/schedule?fixture=true";
  const response = schedule.parse(await load(url));
  if (response.team.id !== teamId)
    throw new ProviderError(
      "invalid_payload",
      "Unexpected team",
      "soccer_schedule",
    );
  const matches = new Map<string, EspnMatch>();
  for (const row of response.events) {
    if (["esp.1", "uefa.champions"].includes(row.league.slug)) continue;
    const c = row.competitions[0]!;
    const home = c.competitors.find((t) => t.homeAway === "home")!.team;
    const away = c.competitors.find((t) => t.homeAway === "away")!.team;
    if (c.id !== row.id || (home.id !== teamId && away.id !== teamId)) continue;
    const homeTeamSlug = slugs.get(home.id),
      awayTeamSlug = slugs.get(away.id);
    const change = update(c, now, row.timeValid ?? c.timeValid);
    if (change.status === "unknown") continue;
    const game = gameSummarySchema.parse({
      ...change,
      id: change.canonicalGameId + "-" + slug,
      sport: "soccer",
      teamSlug: slug,
      competition:
        row.league.slug === "esp.copa_del_rey"
          ? "Copa del Rey"
          : row.league.name,
      homeTeamSlug,
      awayTeamSlug,
      homeTeam: homeTeamSlug ? getTeam(homeTeamSlug)!.name : home.displayName,
      awayTeam: awayTeamSlug ? getTeam(awayTeamSlug)!.name : away.displayName,
      homeTeamCrestUrl: home.logo,
      awayTeamCrestUrl: away.logo,
      venue: c.venue?.fullName,
    });
    matches.set(row.id, { id: row.id, game, url, round: row.seasonType?.name });
  }
  for (const old of previous) {
    const id = old.id.match(/^espn-(\d+)-/)?.[1];
    if (!id || TERMINAL_STATUSES.includes(old.status)) continue;
    if (
      matches.has(id) &&
      Date.parse(matches.get(id)!.game.scheduledAt) > now.getTime()
    )
      continue;
    const fresh = await byId(id, now);
    if (fresh.change.status === "unknown") continue;
    const game = gameSummarySchema.parse({
      ...old,
      startTimeTbd: undefined,
      scheduledDate: undefined,
      ...fresh.change,
      teamSlug: slug,
      id: "espn-" + id + "-" + slug,
    });
    matches.set(id, { id, game, url: fresh.url });
  }
  return [...matches.values()];
}

export const espnGameUpdates = {
  provider: "espn",
  sport: "soccer" as const,
  isConfigured: () => true,
  async fetchGameUpdates(input: { providerGameIds: string[]; now: Date }) {
    const results = await Promise.allSettled(
      input.providerGameIds.slice(0, 8).map((id) => byId(id, input.now)),
    );
    const updates = results.flatMap((r) =>
      r.status === "fulfilled" && r.value.change.status !== "unknown"
        ? [r.value.change]
        : [],
    );
    if (!updates.length && results[0]?.status === "rejected")
      throw results[0].reason;
    return updates;
  },
};
