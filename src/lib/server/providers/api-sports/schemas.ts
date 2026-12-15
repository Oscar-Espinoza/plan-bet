import { z } from "zod";

/**
 * API-Sports wraps every response in the same five keys and returns HTTP 200
 * with a populated `errors` object on failure, so the envelope is parsed
 * loosely first: `errors` decides whether `response` is data at all.
 * `errors` is `[]` when empty and a `{ field: message }` map when not.
 */
export const apiSportsEnvelopeSchema = z.object({
  errors: z.union([z.array(z.unknown()), z.record(z.string(), z.string())]),
  results: z.number().int().nonnegative().optional(),
  response: z.unknown(),
});

export function envelopeErrorMessages(
  errors: z.infer<typeof apiSportsEnvelopeSchema>["errors"],
) {
  return Array.isArray(errors)
    ? errors.map(String)
    : Object.entries(errors).map(([field, message]) => `${field}: ${message}`);
}

export const apiSportsStatusSchema = z.object({
  subscription: z.object({
    plan: z.string().min(1),
    active: z.boolean(),
    end: z.string().nullable().optional(),
  }),
  requests: z.object({
    current: z.number().int().nonnegative(),
    limit_day: z.number().int().nonnegative(),
  }),
});
export type ApiSportsStatus = z.infer<typeof apiSportsStatusSchema>;

/**
 * One fixture, flattened from the two vendor shapes. Football nests everything
 * under `fixture`; baseball puts the same fields at the top level. Both
 * transform into this so `matchFixture` and the cache are sport-generic.
 */
export type ApiSportsFixture = {
  id: number;
  kickoff: string;
  status: string;
  league: string;
  homeTeamId: number;
  homeTeam: string;
  awayTeamId: number;
  awayTeam: string;
  /**
   * Football only, and optional so rows cached before these fields existed
   * still read. Enough to list a cup tie the schedule provider doesn't carry
   * and to settle it: venue, round, crests and the score.
   */
  leagueId?: number;
  venue?: string;
  round?: string;
  homeLogo?: string;
  awayLogo?: string;
  /** Goals at the final whistle, extra time included and penalties not. */
  goals?: ScorePair;
};

export type ScorePair = { home: number | null; away: number | null };

const teamRefSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
});

// One unrelated fixture's empty string must not fail a worldwide day's pull,
// so the optional display fields degrade to absent instead of throwing.
const optionalText = z
  .string()
  .nullish()
  .transform((value) => value?.trim() || undefined);
const optionalHttpsUrl = z
  .string()
  .nullish()
  .transform((value) =>
    value && value.startsWith("https://") && URL.canParse(value)
      ? value
      : undefined,
  );

const footballTeamRefSchema = teamRefSchema.extend({
  logo: optionalHttpsUrl,
});

const scorePairSchema = z.object({
  home: z
    .number()
    .int()
    .nonnegative()
    .nullish()
    .transform((v) => v ?? null),
  away: z
    .number()
    .int()
    .nonnegative()
    .nullish()
    .transform((v) => v ?? null),
});

export const footballFixtureSchema = z
  .object({
    fixture: z.object({
      id: z.number().int().positive(),
      date: z.iso.datetime({ offset: true }),
      status: z.object({ short: z.string().min(1) }),
      venue: z.object({ name: optionalText }).nullish(),
    }),
    league: z.object({
      id: z.number().int().positive().nullish(),
      name: z.string().min(1),
      round: optionalText,
    }),
    teams: z.object({
      home: footballTeamRefSchema,
      away: footballTeamRefSchema,
    }),
    goals: scorePairSchema.nullish(),
  })
  .transform(({ fixture, league, teams, goals }): ApiSportsFixture => ({
    id: fixture.id,
    kickoff: new Date(fixture.date).toISOString(),
    status: fixture.status.short,
    league: league.name,
    homeTeamId: teams.home.id,
    homeTeam: teams.home.name,
    awayTeamId: teams.away.id,
    awayTeam: teams.away.name,
    leagueId: league.id ?? undefined,
    venue: fixture.venue?.name,
    round: league.round,
    homeLogo: teams.home.logo,
    awayLogo: teams.away.logo,
    goals: goals ?? undefined,
  }));

/**
 * The flat shape as this build caches it in `provider_cache`. A cached row is
 * re-checked against it, so a row from an older build or a corrupted payload
 * reads as a miss instead of reaching normalization.
 */
export const apiSportsFixtureRowsSchema = z.array(
  z.object({
    id: z.number().int().positive(),
    kickoff: z.iso.datetime(),
    status: z.string().min(1),
    league: z.string().min(1),
    homeTeamId: z.number().int().positive(),
    homeTeam: z.string().min(1),
    awayTeamId: z.number().int().positive(),
    awayTeam: z.string().min(1),
    leagueId: z.number().int().positive().optional(),
    venue: z.string().min(1).optional(),
    round: z.string().min(1).optional(),
    homeLogo: z.url().optional(),
    awayLogo: z.url().optional(),
    goals: z
      .object({
        home: z.number().int().nonnegative().nullable(),
        away: z.number().int().nonnegative().nullable(),
      })
      .optional(),
  }),
);

export const baseballGameSchema = z
  .object({
    id: z.number().int().positive(),
    date: z.iso.datetime({ offset: true }),
    status: z.object({ short: z.string().min(1) }),
    league: z.object({ name: z.string().min(1) }),
    teams: z.object({ home: teamRefSchema, away: teamRefSchema }),
  })
  .transform(({ id, date, status, league, teams }): ApiSportsFixture => ({
    id,
    kickoff: new Date(date).toISOString(),
    status: status.short,
    league: league.name,
    homeTeamId: teams.home.id,
    homeTeam: teams.home.name,
    awayTeamId: teams.away.id,
    awayTeam: teams.away.name,
  }));

export type ApiSportsTeamMatch = { id: number; name: string; country?: string };

export const footballTeamsSchema = z.array(
  z
    .object({
      team: z.object({
        id: z.number().int().positive(),
        name: z.string().min(1),
        country: z.string().nullable().optional(),
      }),
    })
    .transform(({ team }): ApiSportsTeamMatch => ({
      id: team.id,
      name: team.name,
      country: team.country ?? undefined,
    })),
);

export const baseballTeamsSchema = z.array(
  z
    .object({
      id: z.number().int().positive(),
      name: z.string().min(1),
      country: z.object({ name: z.string() }).nullable().optional(),
    })
    .transform((team): ApiSportsTeamMatch => ({
      id: team.id,
      name: team.name,
      country: team.country?.name,
    })),
);

export const footballFixturesSchema = z.array(footballFixtureSchema);
export const baseballGamesSchema = z.array(baseballGameSchema);

/**
 * Injuries are the one thing API-Sports carries that no other source does, and
 * the reason its adapter survives Phase G2 at all. Football-only; the baseball
 * host has no such endpoint.
 */
export type ApiSportsInjury = {
  team: string;
  player: string;
  reason: string;
};

export const apiSportsInjuriesSchema = z.array(
  z
    .object({
      player: z.object({
        name: z.string().min(1),
        reason: z.string().min(1).nullish(),
      }),
      team: z.object({ name: z.string().min(1) }),
    })
    .transform((row): ApiSportsInjury => ({
      team: row.team.name,
      player: row.player.name,
      reason: row.player.reason ?? "Unavailable",
    })),
);
