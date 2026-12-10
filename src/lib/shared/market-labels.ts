import type { Sport } from "../server/domain/contracts";

export const MIN_STAKE = 1;

export type MarketKind =
  | "match_result"
  | "total"
  | "both_teams_to_score"
  | "exact_score"
  | "double_chance"
  | "draw_no_bet"
  | "team_threshold"
  | "clean_sheet"
  | "handicap";

export type MarketCategory = "popular" | "totals" | "teams";

export type Selection = {
  id: string;
  label: string;
  price: number;
  threshold?: number;
  handicap?: number;
};

export type Market = {
  id: string;
  kind: MarketKind;
  label: string;
  line?: number;
  category?: MarketCategory;
  team?: "home" | "away";
  selections: Selection[];
};

export type SkeletonMarket = {
  id: string;
  kind: MarketKind;
  label: string;
  team?: "home" | "away";
  selections: { id: string; label: string }[];
};

/** Self-contained labels survive history, group activity and notifications. */
export function namedSelection(
  market: Pick<Market, "kind" | "team">,
  selection: Pick<Selection, "id" | "label">,
  matchup?: { home: string; away: string },
): string {
  if (matchup && market.kind === "draw_no_bet") {
    return `${selection.id === "home" ? matchup.home : matchup.away} — draw no bet`;
  }
  if (
    matchup &&
    market.kind === "double_chance" &&
    selection.id !== "home-away"
  ) {
    return `${selection.id === "home-draw" ? matchup.home : matchup.away} or draw`;
  }
  return market.team
    ? `${matchup?.[market.team] ?? (market.team === "home" ? "Home" : "Away")} — ${selection.label}`
    : selection.label;
}

export function inMarketCategory(
  market: Pick<Market, "kind" | "category">,
  category: MarketCategory,
): boolean {
  if (category === "totals")
    return ["total", "both_teams_to_score", "exact_score"].includes(
      market.kind,
    );
  return (market.category ?? "popular") === category;
}

/** Older wagers stored "Over" separately from its line; newer labels include it. */
export function wagerSelectionLabel(wager: {
  selectionLabel: string;
  line?: number;
}): string {
  const { selectionLabel, line } = wager;
  return line !== undefined && !selectionLabel.includes(String(line))
    ? `${selectionLabel} ${line}`
    : selectionLabel;
}

const POPULAR_SKELETON: Record<Sport, SkeletonMarket[]> = {
  soccer: [
    {
      id: "soccer-match-result",
      kind: "match_result",
      label: "Match Result",
      selections: [
        { id: "home", label: "Home" },
        { id: "draw", label: "Draw" },
        { id: "away", label: "Away" },
      ],
    },
    {
      id: "soccer-total-2-5",
      kind: "total",
      label: "Over/Under 2.5 Goals",
      selections: [
        { id: "over", label: "Over 2.5" },
        { id: "under", label: "Under 2.5" },
      ],
    },
    {
      id: "soccer-btts",
      kind: "both_teams_to_score",
      label: "Both Teams to Score",
      selections: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
    },
    {
      id: "soccer-exact-score",
      kind: "exact_score",
      label: "Exact Score",
      selections: [],
    },
    {
      id: "soccer-double-chance",
      kind: "double_chance",
      label: "Double chance",
      selections: [
        { id: "home-draw", label: "Home or draw" },
        { id: "away-draw", label: "Away or draw" },
        { id: "home-away", label: "Either team wins" },
      ],
    },
    {
      id: "soccer-draw-no-bet",
      kind: "draw_no_bet",
      label: "Draw no bet",
      selections: [
        { id: "home", label: "Home — draw no bet" },
        { id: "away", label: "Away — draw no bet" },
      ],
    },
  ],
  baseball: [
    {
      id: "baseball-moneyline",
      kind: "match_result",
      label: "Moneyline",
      selections: [
        { id: "home", label: "Home" },
        { id: "away", label: "Away" },
      ],
    },
    {
      id: "baseball-total-8-5",
      kind: "total",
      label: "Over/Under 8.5 Runs",
      selections: [
        { id: "over", label: "Over 8.5" },
        { id: "under", label: "Under 8.5" },
      ],
    },
  ],
};

export function popularSkeletonMarkets(sport: Sport): SkeletonMarket[] {
  return POPULAR_SKELETON[sport];
}
