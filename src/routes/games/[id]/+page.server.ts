import { productName } from "#lib/shared/brand";
import { error } from "@sveltejs/kit";
import { isAuthConfigured, requireAccount } from "#lib/server/auth";
import {
  commentPhase,
  eligibleCommentGroupsQuery,
  listCommentThreads,
  pickPins,
} from "#lib/server/data/game-comments";
import { creditSummaryQuery, toSummary } from "#lib/server/data/credits";
import {
  groupsForUserQuery,
  hydrateGroupsForUser,
} from "#lib/server/data/groups-repository";
import { toSlipWager } from "#lib/server/data/slip-wager";
import { getGameDetail } from "#lib/server/data/sports-data";
import { evaluateWagerAvailability } from "#lib/server/data/wagers";
import {
  groupWagersForGameQuery,
  hydrateGroupWagerPicks,
  hydrateJoinedWager,
  hydrateRecordSlices,
  readGameForWager,
  recordSlicesQuery,
  wagersForGameQuery,
} from "#lib/server/data/wagers-repository";
import { getDatabase, runBatch } from "#lib/server/db/client";
import type { GameSummary, Wager } from "#lib/server/domain/contracts";
import { getTeam } from "#lib/server/domain/seed";
import { getTranslation } from "#lib/server/locale";
import { buildMatchView } from "#lib/shared/game-view";
import type { SocialDiscussionView } from "#lib/shared/comment-view";
import { marketsFor } from "#lib/shared/markets";
import type { WagerPanelData } from "#lib/shared/wager-view";
import type { PageServerLoad } from "./$types";

const DESCRIPTION =
  "Make picks with friends, then compare comments before and after the game. Fictional credits only.";

type SignedInGameBundle = {
  wagering: WagerPanelData;
  game: Awaited<ReturnType<typeof readGameForWager>>;
  gameWagers: Wager[];
  eligibleGroups: {
    groupId: string | null;
    groupName: string;
    groupSlug: string;
  }[];
};

/**
 * Shared signed-in loader: reads the game row once, skips open-only reads on
 * closed fixtures, and batches all personal queries into one D1 round trip.
 */
async function loadSignedInBundle(
  userId: string,
  routeId: string,
): Promise<SignedInGameBundle> {
  const game = await readGameForWager(routeId);
  if (!game) {
    return {
      wagering: {
        signedIn: true,
        routeId,
        state: { kind: "unavailable" },
        wagers: [],
        groupPicks: [],
        matchGroups: [],
      },
      game: undefined,
      gameWagers: [],
      eligibleGroups: [],
    };
  }

  const availability = evaluateWagerAvailability(game.summary);
  const db = getDatabase();
  const wagersQ = wagersForGameQuery(db, userId, game.canonicalId);
  const picksQ = groupWagersForGameQuery(db, userId, game.canonicalId);
  const eligibleQ = eligibleCommentGroupsQuery(db, userId, game.canonicalId);

  const summaryCache = new Map<string, GameSummary | null>();
  let state: WagerPanelData["state"];
  let gameWagerRows: Awaited<typeof wagersQ>;
  let groupPickRows: Awaited<typeof picksQ>;
  let eligibleGroups: Awaited<typeof eligibleQ>;

  if (availability.open) {
    const summaryQ = creditSummaryQuery(db, userId);
    const groupsQ = groupsForUserQuery(db, userId);
    const slicesQ = recordSlicesQuery(db, userId);
    const [summaryRows, wagerRes, groupRows, sliceRows, pickRes, eligibleRes] =
      (await runBatch([
        summaryQ,
        wagersQ,
        groupsQ,
        slicesQ,
        picksQ,
        eligibleQ,
      ])) as [
        Awaited<typeof summaryQ>,
        Awaited<typeof wagersQ>,
        Awaited<typeof groupsQ>,
        Awaited<typeof slicesQ>,
        Awaited<typeof picksQ>,
        Awaited<typeof eligibleQ>,
      ];
    gameWagerRows = wagerRes;
    groupPickRows = pickRes;
    eligibleGroups = eligibleRes;
    const summary = toSummary(summaryRows[0]);
    const groups = hydrateGroupsForUser(groupRows);
    const record = hydrateRecordSlices(sliceRows);
    state = {
      kind: "open",
      markets: marketsFor(game.sport),
      balance: summary.balance,
      groups: groups.map((group) => ({
        id: group.id,
        name: group.name,
        slug: group.slug,
      })),
      byMarket: record.byMarket,
    };
  } else {
    const [wagerRes, pickRes, eligibleRes] = (await runBatch([
      wagersQ,
      picksQ,
      eligibleQ,
    ])) as [
      Awaited<typeof wagersQ>,
      Awaited<typeof picksQ>,
      Awaited<typeof eligibleQ>,
    ];
    gameWagerRows = wagerRes;
    groupPickRows = pickRes;
    eligibleGroups = eligibleRes;
    state = { kind: "closed", reason: availability.reason };
  }

  const gameWagers = gameWagerRows.map((row) =>
    hydrateJoinedWager(row, summaryCache),
  );
  const groupPicks = hydrateGroupWagerPicks(groupPickRows);
  const matchGroups = new Map<
    string,
    { id: string; name: string; slug: string }
  >();
  for (const group of eligibleGroups)
    if (group.groupId)
      matchGroups.set(group.groupId, {
        id: group.groupId,
        name: group.groupName,
        slug: group.groupSlug,
      });
  for (const row of groupPickRows)
    if (row.wager.groupId)
      matchGroups.set(row.wager.groupId, {
        id: row.wager.groupId,
        name: row.groupName,
        slug: row.groupSlug,
      });

  return {
    wagering: {
      signedIn: true,
      routeId,
      state,
      wagers: gameWagers.map(toSlipWager),
      matchGroups: [...matchGroups.values()],
      groupPicks: groupPicks.map((pick) => ({
        wager: {
          id: pick.wager.id,
          groupId: pick.wager.groupId,
          selectionId: pick.wager.selectionId,
          selectionLabel: pick.wager.selectionLabel,
          stake: pick.wager.stake,
        },
        userName: pick.userName,
      })),
    },
    game,
    gameWagers,
    eligibleGroups,
  };
}

async function loadSocialDiscussion(
  userId: string,
  bundlePromise: Promise<SignedInGameBundle>,
): Promise<SocialDiscussionView | null> {
  const { game, gameWagers, eligibleGroups } = await bundlePromise;
  if (!game || eligibleGroups.length === 0) return null;

  const threads = await listCommentThreads(
    userId,
    game.canonicalId,
    eligibleGroups,
  );
  if (threads.length === 0) return null;

  const selectionByGroup = new Map<string, string>();
  for (const wager of gameWagers) {
    if (wager.groupId && !selectionByGroup.has(wager.groupId)) {
      selectionByGroup.set(wager.groupId, wager.selectionLabel);
    }
  }

  const currentPhase = commentPhase(
    game.summary.scheduledAt,
    new Date(),
    game.summary.status,
  );

  return {
    viewerId: userId,
    threads: threads.map((thread) => ({
      groupId: thread.groupId,
      groupName: thread.groupName,
      comments: thread.comments,
      postingPhase: currentPhase,
      hasCommented: thread.comments.some(
        (comment) =>
          comment.userId === userId &&
          !comment.parentCommentId &&
          comment.phase === currentPhase,
      ),
      viewerSelectionLabel: selectionByGroup.get(thread.groupId) ?? null,
      pins: pickPins(thread.comments),
    })),
  };
}

export const load: PageServerLoad = async (event) => {
  const id = event.params.id;
  const detail = await getGameDetail(id);
  if (!detail) error(404, "Game not found");
  const team = getTeam(detail.snapshot.game.teamSlug);
  if (!team) error(404, "Game not found");

  const { t } = getTranslation({
    cookieLocale: event.locals.locale,
    acceptLanguage: event.request.headers.get("accept-language"),
  });
  const account = requireAccount(event);
  const { game } = detail.snapshot;
  const page = {
    view: buildMatchView(detail.snapshot, team),
    sport: game.sport,
    finished: game.status === "finished",
    home: game.homeTeam,
    away: game.awayTeam,
    routeId: id,
    title: `${game.awayTeam} at ${game.homeTeam} · ${productName}`,
    description: t(DESCRIPTION),
  };

  // Signed-out (auth configured) matches T06: the sign-in card, and no
  // wagering promise for the edge cache to store. Unconfigured renders
  // nothing, as legacy does. Signed-in streams the panel.
  if (!account.ok) {
    return {
      ...page,
      signedOut: isAuthConfigured() && account.reason === "unauthenticated",
    };
  }

  const bundlePromise = loadSignedInBundle(account.userId, id);
  return {
    ...page,
    signedOut: false as const,
    wagering: bundlePromise.then((bundle) => bundle.wagering),
    socialDiscussion: loadSocialDiscussion(account.userId, bundlePromise),
  };
};
