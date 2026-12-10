import { redirect } from "@sveltejs/kit";
import { z } from "zod";
import { requireAccount } from "#lib/server/auth";
import { creditSummaryQuery, toSummary } from "#lib/server/data/credits";
import { toSlipWager } from "#lib/server/data/slip-wager";
import {
  hydrateRecordSlices,
  hydrateWagerHistory,
  openWagerCountQuery,
  recordSlicesQuery,
  wagerHistoryQuery,
} from "#lib/server/data/wagers-repository";
import { getDatabase, runBatch } from "#lib/server/db/client";
import { getTranslation } from "#lib/server/locale";
import type {
  HistoryView,
  OpenWagersView,
  RecordSliceView,
  Standing,
} from "#lib/shared/wager-view";
import type { PageServerLoad } from "./$types";

const PAGE_SIZE = 20;

const sportSchema = z.enum(["all", "soccer", "baseball"]).catch("all");
const outcomeSchema = z
  .enum(["all", "won", "lost", "void", "open"])
  .catch("all");
const rangeSchema = z.enum(["all", "7d", "30d", "90d"]).catch("all");
const scopeSchema = z.enum(["all", "solo", "group"]).catch("all");
const pageSchema = z.coerce.number().int().min(1).catch(1);
const tabSchema = z.enum(["overview", "bets", "settings"]).catch("overview");

const RANGE_DAYS: Record<string, number> = { "7d": 7, "30d": 30, "90d": 90 };

function sinceFor(range: string): Date | undefined {
  const days = RANGE_DAYS[range];
  return days ? new Date(Date.now() - days * 24 * 60 * 60 * 1000) : undefined;
}

export const load: PageServerLoad = async (event) => {
  const { t } = getTranslation({
    cookieLocale: event.locals.locale,
    acceptLanguage: event.request.headers.get("accept-language"),
  });
  const title = t("You");
  const account = requireAccount(event);

  if (!account.ok && account.reason === "unconfigured") {
    return { status: "unconfigured" as const, title };
  }
  if (!account.ok) redirect(303, "/sign-in?callbackUrl=/you");

  const params = event.url.searchParams;
  const filters = {
    sport: sportSchema.parse(params.get("sport") ?? undefined),
    outcome: outcomeSchema.parse(params.get("outcome") ?? undefined),
    range: rangeSchema.parse(params.get("range") ?? undefined),
    scope: scopeSchema.parse(params.get("scope") ?? undefined),
  };
  const page = pageSchema.parse(params.get("page") ?? undefined);
  const tab = tabSchema.parse(params.get("tab") ?? undefined);

  // One D1 batch for the entire account surface instead of 7 separate RPCs.
  const db = getDatabase();
  const summaryQ = creditSummaryQuery(db, account.userId);
  const openCountQ = openWagerCountQuery(db, account.userId);
  const openQ = wagerHistoryQuery(db, account.userId, {
    outcome: "open",
    limit: 5,
    offset: 0,
  });
  const settledQ = wagerHistoryQuery(db, account.userId, {
    outcome: "settled",
    limit: 3,
    offset: 0,
  });
  const slicesQ = recordSlicesQuery(db, account.userId);
  const historyQ = wagerHistoryQuery(db, account.userId, {
    sport: filters.sport === "all" ? undefined : filters.sport,
    outcome: filters.outcome === "all" ? undefined : filters.outcome,
    since: sinceFor(filters.range),
    scope: filters.scope === "all" ? undefined : filters.scope,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  });

  const [
    summaryRows,
    openCountRows,
    openRows,
    settledRows,
    sliceRows,
    historyRows,
  ] = (await runBatch([
    summaryQ,
    openCountQ,
    openQ,
    settledQ,
    slicesQ,
    historyQ,
  ])) as [
    Awaited<typeof summaryQ>,
    Awaited<typeof openCountQ>,
    Awaited<typeof openQ>,
    Awaited<typeof settledQ>,
    Awaited<typeof slicesQ>,
    Awaited<typeof historyQ>,
  ];

  const fullSummary = toSummary(summaryRows[0]);
  const resolvedSummary: Standing = {
    balance: fullSummary.balance,
    won: fullSummary.won,
    lost: fullSummary.lost,
    voided: fullSummary.voided,
    net: fullSummary.net,
  };
  const openHistory = hydrateWagerHistory(openRows, 5);
  const resolvedOpen: OpenWagersView = {
    count: openCountRows[0]?.count ?? 0,
    items: openHistory.items.map(toSlipWager),
  };
  const settledHistory = hydrateWagerHistory(settledRows, 3);
  const resolvedSettled: HistoryView = {
    items: settledHistory.items.map(toSlipWager),
    hasMore: settledHistory.hasMore,
  };
  const resolvedSlices: {
    bySport: RecordSliceView[];
    byMarket: RecordSliceView[];
  } = hydrateRecordSlices(sliceRows);
  const filteredHistory = hydrateWagerHistory(historyRows, PAGE_SIZE);
  const resolvedHistory: HistoryView = {
    items: filteredHistory.items.map(toSlipWager),
    hasMore: filteredHistory.hasMore,
  };

  return {
    status: "ready" as const,
    title,
    name: account.name,
    email: account.email,
    tab,
    filters,
    page,
    summary: resolvedSummary,
    open: resolvedOpen,
    settled: resolvedSettled,
    slices: resolvedSlices,
    history: resolvedHistory,
    resetCount: fullSummary.resetCount,
  };
};
