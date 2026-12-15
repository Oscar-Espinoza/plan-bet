import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  ne,
  sql,
} from "drizzle-orm";
import { groupMatchActivity } from "../../shared/group-activity";
import { getDatabase, type Database } from "../db/client";
import {
  creditEntries,
  games,
  gameSnapshots,
  groupMembers,
  groups,
  user,
  wagers,
} from "../db/schema";
import {
  gameSummarySchema,
  recordSlicesSchema,
  wagerSchema,
  type GameSummary,
  type RecordSlices,
  type Sport,
  type Wager,
  type WagerOutcome,
  type WagerSettlement,
} from "../domain/contracts";

export function openWagerCountQuery(db: Database, userId: string) {
  return db
    .select({ count: sql<number>`count(*)` })
    .from(wagers)
    .where(
      and(
        eq(wagers.userId, userId),
        sql`not exists (
          select 1 from ${creditEntries}
          where ${creditEntries.wagerId} = ${wagers.id}
            and ${creditEntries.kind} = 'return'
        )`,
      ),
    );
}

/** Open wagers for one user. The account chip batches this query. */
export async function countOpenWagers(userId: string): Promise<number> {
  const [row] = await openWagerCountQuery(getDatabase(), userId);
  return row?.count ?? 0;
}

function toIso(value: Date | number | string): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

function toSafeInteger(value: unknown): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new RangeError(`Ledger aggregate out of range: ${String(value)}`);
  }
  return number;
}

/**
 * The server's own copy of status, kickoff, and result, read fresh for
 * every placement. A route that exists only in seed data has no games row
 * and is not placeable.
 */
export async function readGameForWager(routeId: string) {
  const [row] = await getDatabase()
    .select({
      canonicalId: games.canonicalId,
      sport: games.sport,
      summary: games.summary,
    })
    .from(gameSnapshots)
    .innerJoin(games, eq(gameSnapshots.gameId, games.id))
    .where(eq(gameSnapshots.routeId, routeId))
    .limit(1);
  if (!row) return undefined;
  return {
    canonicalId: row.canonicalId,
    sport: row.sport,
    summary: gameSummarySchema.parse(row.summary),
  };
}

export function rowToWager(
  row: typeof wagers.$inferSelect,
  settlement?: WagerSettlement,
): Wager {
  return wagerSchema.parse({
    id: row.id,
    routeId: row.routeId,
    canonicalGameId: row.canonicalGameId,
    groupId: row.groupId ?? undefined,
    sport: row.sport,
    marketId: row.marketId,
    marketLabel: row.marketLabel,
    selectionId: row.selectionId,
    selectionLabel: row.selectionLabel,
    line: row.line ?? undefined,
    price: row.price,
    stake: row.stake,
    potentialReturn: row.potentialReturn,
    matchup: row.matchup,
    competition: row.competition,
    scheduledAt: toIso(row.scheduledAt),
    placedAt: toIso(row.createdAt),
    settled: Boolean(settlement),
    settlement,
  });
}

type JoinedWagerRow = {
  wager: typeof wagers.$inferSelect;
  outcome: WagerOutcome | null;
  returned: number | null;
  settledAt: Date | number | null;
  summary: GameSummary | null;
};

const settlementJoin = and(
  eq(creditEntries.wagerId, wagers.id),
  eq(creditEntries.kind, "return"),
);

// Alias `settled_at` so D1 `batch()` object rows never collide with `wagers.created_at`.
const joinedWagerFields = {
  wager: wagers,
  outcome: creditEntries.outcome,
  returned: creditEntries.amount,
  settledAt: sql<Date | number | null>`${creditEntries.createdAt}`.as(
    "settled_at",
  ),
  summary: games.summary,
};

export function hydrateJoinedWager(
  row: JoinedWagerRow,
  parsedCache?: Map<string, GameSummary | null>,
): Wager {
  if (!row.outcome || !row.settledAt || row.returned == null) {
    return rowToWager(row.wager);
  }
  let finalScore: { homeScore: number; awayScore: number } | undefined;
  if (row.outcome !== "void" && row.summary) {
    let summary = parsedCache?.get(row.wager.canonicalGameId);
    if (summary === undefined) {
      const parsed = gameSummarySchema.safeParse(row.summary);
      summary = parsed.success ? parsed.data : null;
      parsedCache?.set(row.wager.canonicalGameId, summary);
    }
    if (summary?.result) {
      finalScore = {
        homeScore: summary.result.homeScore,
        awayScore: summary.result.awayScore,
      };
    }
  }
  return rowToWager(row.wager, {
    outcome: row.outcome,
    returned: row.returned,
    settledAt: toIso(row.settledAt),
    finalScore,
  });
}

const newestFirst = [desc(wagers.createdAt), desc(wagers.id)] as const;

export function wagersForGameQuery(
  db: Database,
  userId: string,
  canonicalGameId: string,
) {
  return db
    .select(joinedWagerFields)
    .from(wagers)
    .leftJoin(creditEntries, settlementJoin)
    .leftJoin(games, eq(games.canonicalId, wagers.canonicalGameId))
    .where(
      and(
        eq(wagers.userId, userId),
        eq(wagers.canonicalGameId, canonicalGameId),
      ),
    )
    .orderBy(...newestFirst);
}

export async function listWagersForGame(
  userId: string,
  canonicalGameId: string,
) {
  const rows = await wagersForGameQuery(getDatabase(), userId, canonicalGameId);
  const cache = new Map<string, GameSummary | null>();
  return rows.map((row) => hydrateJoinedWager(row, cache));
}

export function groupMatchActivityQuery(
  db: Database,
  groupId: string,
  limit = 20,
) {
  const recent = db
    .select({ canonicalGameId: wagers.canonicalGameId })
    .from(wagers)
    .where(eq(wagers.groupId, groupId))
    .groupBy(wagers.canonicalGameId)
    .orderBy(desc(sql`max(${wagers.createdAt})`), wagers.canonicalGameId)
    .limit(limit);
  return db
    .select(joinedWagerFields)
    .from(wagers)
    .leftJoin(creditEntries, settlementJoin)
    .leftJoin(games, eq(games.canonicalId, wagers.canonicalGameId))
    .where(
      and(eq(wagers.groupId, groupId), inArray(wagers.canonicalGameId, recent)),
    )
    .orderBy(...newestFirst);
}

export function hydrateGroupMatchActivity(rows: JoinedWagerRow[]) {
  if (!rows.length) return [];
  const parsedCache = new Map<string, GameSummary | null>();
  const summaries = new Map<string, GameSummary>();
  const bets = rows.map((row) => {
    if (row.summary && !parsedCache.has(row.wager.canonicalGameId)) {
      const parsed = gameSummarySchema.safeParse(row.summary);
      parsedCache.set(
        row.wager.canonicalGameId,
        parsed.success ? parsed.data : null,
      );
      if (parsed.success) {
        summaries.set(row.wager.canonicalGameId, parsed.data);
      }
    }
    return {
      userId: row.wager.userId,
      wager: hydrateJoinedWager(row, parsedCache),
    };
  });
  return groupMatchActivity(bets, summaries);
}

/** Limit matches, not bets: every selected match retains all group picks. */
export async function listGroupMatchActivity(groupId: string, limit = 20) {
  const rows = await groupMatchActivityQuery(getDatabase(), groupId, limit);
  return hydrateGroupMatchActivity(rows);
}

export type GroupWagerPick = {
  wager: Wager;
  userName: string | null;
  groupName: string;
};

export function groupWagersForGameQuery(
  db: Database,
  userId: string,
  canonicalGameId: string,
) {
  return db
    .select({
      ...joinedWagerFields,
      userName: sql<string | null>`${user.name}`.as("user_name"),
      groupName: sql<string>`${groups.name}`.as("group_name"),
      groupSlug: groups.slug,
    })
    .from(wagers)
    .innerJoin(
      groupMembers,
      and(
        eq(groupMembers.groupId, wagers.groupId),
        eq(groupMembers.userId, userId),
      ),
    )
    .innerJoin(user, eq(user.id, wagers.userId))
    .innerJoin(groups, eq(groups.id, wagers.groupId))
    .leftJoin(creditEntries, settlementJoin)
    .leftJoin(games, eq(games.canonicalId, wagers.canonicalGameId))
    .where(
      and(
        eq(wagers.canonicalGameId, canonicalGameId),
        ne(wagers.userId, userId),
      ),
    )
    .orderBy(...newestFirst);
}

export function hydrateGroupWagerPicks(
  rows: (JoinedWagerRow & { userName: string | null; groupName: string })[],
): GroupWagerPick[] {
  const cache = new Map<string, GameSummary | null>();
  return rows.map((row) => ({
    wager: hydrateJoinedWager(row, cache),
    userName: row.userName,
    groupName: row.groupName,
  }));
}

/**
 * Other members' picks on this game, across every group the viewer belongs
 * to. The viewer's own wagers are excluded.
 */
export async function listGroupWagersForGame(
  userId: string,
  canonicalGameId: string,
): Promise<GroupWagerPick[]> {
  const rows = await groupWagersForGameQuery(
    getDatabase(),
    userId,
    canonicalGameId,
  );
  return hydrateGroupWagerPicks(rows);
}

export async function listWagers(userId: string, limit: number) {
  const rows = await getDatabase()
    .select(joinedWagerFields)
    .from(wagers)
    .leftJoin(creditEntries, settlementJoin)
    .leftJoin(games, eq(games.canonicalId, wagers.canonicalGameId))
    .where(eq(wagers.userId, userId))
    .orderBy(...newestFirst)
    .limit(limit);
  const cache = new Map<string, GameSummary | null>();
  return rows.map((row) => hydrateJoinedWager(row, cache));
}

export type WagerHistoryFilter = {
  sport?: Sport;
  outcome?: WagerOutcome | "open" | "settled";
  since?: Date;
  scope?: "solo" | "group";
  limit: number;
  offset: number;
};

export function wagerHistoryQuery(
  db: Database,
  userId: string,
  filter: WagerHistoryFilter,
) {
  const conditions = [eq(wagers.userId, userId)];
  if (filter.sport) conditions.push(eq(wagers.sport, filter.sport));
  if (filter.since) conditions.push(gte(wagers.createdAt, filter.since));
  if (filter.outcome === "open") {
    conditions.push(isNull(creditEntries.id));
  } else if (filter.outcome === "settled") {
    conditions.push(isNotNull(creditEntries.outcome));
  } else if (filter.outcome) {
    conditions.push(eq(creditEntries.outcome, filter.outcome));
  }
  if (filter.scope === "solo") conditions.push(isNull(wagers.groupId));
  else if (filter.scope === "group") conditions.push(isNotNull(wagers.groupId));

  return db
    .select(joinedWagerFields)
    .from(wagers)
    .leftJoin(creditEntries, settlementJoin)
    .leftJoin(games, eq(games.canonicalId, wagers.canonicalGameId))
    .where(and(...conditions))
    .orderBy(...newestFirst)
    .limit(filter.limit + 1)
    .offset(filter.offset);
}

export function hydrateWagerHistory(
  rows: JoinedWagerRow[],
  limit: number,
): { items: Wager[]; hasMore: boolean } {
  const hasMore = rows.length > limit;
  const cache = new Map<string, GameSummary | null>();
  const items = rows
    .slice(0, limit)
    .map((row) => hydrateJoinedWager(row, cache));
  return { items, hasMore };
}

/**
 * Newest first. `limit + 1` rows so the next page needs no count query.
 * Settlement and the final score come from the same join.
 */
export async function listWagerHistory(
  userId: string,
  filter: WagerHistoryFilter,
): Promise<{ items: Wager[]; hasMore: boolean }> {
  const rows = await wagerHistoryQuery(getDatabase(), userId, filter);
  return hydrateWagerHistory(rows, filter.limit);
}

const SPORT_LABELS: Record<Sport, string> = {
  soccer: "Soccer",
  baseball: "Baseball",
};

export function recordSlicesQuery(db: Database, userId: string) {
  return db
    .select({
      sport: wagers.sport,
      key: wagers.marketId,
      label: wagers.marketLabel,
      won: sql`count(*) filter (where ${creditEntries.outcome} = 'won')`.mapWith(
        toSafeInteger,
      ),
      lost: sql`count(*) filter (where ${creditEntries.outcome} = 'lost')`.mapWith(
        toSafeInteger,
      ),
      voided:
        sql`count(*) filter (where ${creditEntries.outcome} = 'void')`.mapWith(
          toSafeInteger,
        ),
    })
    .from(wagers)
    .leftJoin(creditEntries, settlementJoin)
    .where(and(eq(wagers.userId, userId), isNotNull(creditEntries.outcome)))
    .groupBy(wagers.sport, wagers.marketId, wagers.marketLabel);
}

export function hydrateRecordSlices(
  rows: {
    sport: Sport;
    key: string;
    label: string;
    won: number;
    lost: number;
    voided: number;
  }[],
): RecordSlices {
  const sportMap = new Map<
    Sport,
    { key: Sport; label: string; won: number; lost: number; voided: number }
  >();
  const marketMap = new Map<
    string,
    { key: string; label: string; won: number; lost: number; voided: number }
  >();

  for (const row of rows) {
    const sportEntry = sportMap.get(row.sport);
    if (sportEntry) {
      sportEntry.won += row.won;
      sportEntry.lost += row.lost;
      sportEntry.voided += row.voided;
    } else {
      sportMap.set(row.sport, {
        key: row.sport,
        label: SPORT_LABELS[row.sport],
        won: row.won,
        lost: row.lost,
        voided: row.voided,
      });
    }
    const marketKey = `${row.key}\0${row.label}`;
    const marketEntry = marketMap.get(marketKey);
    if (marketEntry) {
      marketEntry.won += row.won;
      marketEntry.lost += row.lost;
      marketEntry.voided += row.voided;
    } else {
      marketMap.set(marketKey, {
        key: row.key,
        label: row.label,
        won: row.won,
        lost: row.lost,
        voided: row.voided,
      });
    }
  }

  return recordSlicesSchema.parse({
    bySport: [...sportMap.values()],
    byMarket: [...marketMap.values()],
  });
}

/** Settled counts grouped by sport and by market. Open wagers are excluded. */
export async function getRecordSlices(userId: string): Promise<RecordSlices> {
  const rows = await recordSlicesQuery(getDatabase(), userId);
  return hydrateRecordSlices(rows);
}
