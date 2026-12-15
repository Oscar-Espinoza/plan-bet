import type { TeamSlug } from "../domain/contracts";

// Every configured club must have IDs for both its primary and fallback feeds.
// Keep provider namespaces separate even when two services use the same number.
export const teamFeeds = {
  "real-madrid": {
    sport: "soccer",
    footballData: 86,
    espn: 86,
    apiSports: 541,
  },
  barcelona: { sport: "soccer", footballData: 81, espn: 83, apiSports: 529 },
  "new-york-yankees": {
    sport: "baseball",
    mlb: 147,
    savant: "NYY",
    apiSports: 25,
  },
  "boston-red-sox": {
    sport: "baseball",
    mlb: 111,
    savant: "BOS",
    apiSports: 5,
  },
} as const satisfies Record<
  TeamSlug,
  { apiSports: number } & (
    | { sport: "soccer"; footballData: number; espn: number }
    | { sport: "baseball"; mlb: number; savant: string }
  )
>;

type Club = typeof teamFeeds;
export type SoccerSlug = {
  [K in TeamSlug]: Club[K]["sport"] extends "soccer" ? K : never;
}[TeamSlug];
type BaseballSlug = Exclude<TeamSlug, SoccerSlug>;
const keys = Object.keys(teamFeeds) as TeamSlug[];
export const soccerSlugs = keys.filter(
  (s): s is SoccerSlug => teamFeeds[s].sport === "soccer",
);
export const baseballSlugs = keys.filter(
  (s): s is BaseballSlug => teamFeeds[s].sport === "baseball",
);

export function indexTeams<K extends TeamSlug, V>(
  slugs: K[],
  value: (slug: K) => V,
) {
  return Object.fromEntries(slugs.map((slug) => [slug, value(slug)])) as Record<
    K,
    V
  >;
}
export const apiSportsIds = indexTeams(keys, (s) => teamFeeds[s].apiSports);
export const apiSportsSport = indexTeams(keys, (s) => teamFeeds[s].sport);
