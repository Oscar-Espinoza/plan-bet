import type { QuickKind } from "../../shared/reactions";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  gameCommentSchema,
  type CommentVoteKind,
  gameSummarySchema,
  type GameComment,
  type GameCommentPhase,
  type GameStatus,
} from "../domain/contracts";
import { getDatabase, type Database } from "../db/client";
import {
  commentReactions,
  commentVotes,
  gameComments,
  games,
  groupMembers,
  groups,
  user,
  wagers,
} from "../db/schema";
import { isGroupMember } from "./groups-repository";

/** The second message opens only when the provider confirms full time. */
export function commentPhase(
  scheduledAt: Date | string | number,
  now: Date,
  status: GameStatus,
): GameCommentPhase | null {
  if (status === "finished") return "after";
  const kickoff = new Date(scheduledAt).getTime();
  if (status === "scheduled" && now.getTime() < kickoff) return "before";
  return null;
}

type VoteTally = {
  reactions: GameComment["reactions"];
  shameVotes: number;
  slanderVotes: number;
  viewerVoted: CommentVoteKind[];
};

const NO_VOTES: VoteTally = {
  reactions: [],
  shameVotes: 0,
  slanderVotes: 0,
  viewerVoted: [],
};

function toIso(value: Date | number | string): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

function rowToComment(
  row: typeof gameComments.$inferSelect,
  authorName: string | null,
  authorSelectionLabel: string | null,
  tally: VoteTally,
): GameComment {
  return gameCommentSchema.parse({
    id: row.id,
    parentCommentId: row.parentCommentId,
    replyToCommentId: row.replyToCommentId ?? row.parentCommentId,
    gif: row.gif,
    groupId: row.groupId,
    userId: row.userId,
    authorName,
    authorSelectionLabel: authorSelectionLabel ?? "",
    phase: row.phase,
    body: row.body,
    createdAt: toIso(row.createdAt),
    ...tally,
  });
}

export type CommentThread = {
  groupId: string;
  groupName: string;
  comments: GameComment[];
};

export function eligibleCommentGroupsQuery(
  db: Database,
  userId: string,
  canonicalGameId: string,
) {
  return db
    .selectDistinct({
      groupId: wagers.groupId,
      groupName: groups.name,
      groupSlug: groups.slug,
    })
    .from(wagers)
    .innerJoin(groups, eq(groups.id, wagers.groupId))
    .innerJoin(
      groupMembers,
      and(
        eq(groupMembers.groupId, wagers.groupId),
        eq(groupMembers.userId, userId),
      ),
    )
    .where(
      and(
        eq(wagers.userId, userId),
        eq(wagers.canonicalGameId, canonicalGameId),
        sql`${wagers.groupId} is not null`,
      ),
    );
}

/**
 * One entry per group where the viewer has a wager on this game and is still
 * a member — the same eligibility `postComment` re-checks on write.
 */
export async function listCommentThreads(
  userId: string,
  canonicalGameId: string,
  preloadedGroups?: { groupId: string | null; groupName: string }[],
): Promise<CommentThread[]> {
  const eligibleGroups =
    preloadedGroups ??
    (await eligibleCommentGroupsQuery(getDatabase(), userId, canonicalGameId));
  if (eligibleGroups.length === 0) return [];

  const groupIds = eligibleGroups.map((row) => row.groupId!);
  const commentRows = await getDatabase()
    .select({
      comment: gameComments,
      authorName: user.name,
      authorSelectionLabel: sql<string | null>`(
        select ${wagers.selectionLabel} from ${wagers}
        where ${wagers.groupId} = ${gameComments.groupId}
          and ${wagers.userId} = ${gameComments.userId}
          and ${wagers.canonicalGameId} = ${canonicalGameId}
        limit 1
      )`,
    })
    .from(gameComments)
    .innerJoin(user, eq(user.id, gameComments.userId))
    .where(
      and(
        sql`${gameComments.groupId} in (select value from json_each(${JSON.stringify(groupIds)}))`,
        eq(gameComments.canonicalGameId, canonicalGameId),
      ),
    )
    .orderBy(asc(gameComments.createdAt));

  // Bound variables stay constant even on threads with over 100 messages.
  const ids = JSON.stringify(commentRows.map((row) => row.comment.id));
  const db = getDatabase();
  const tallyByComment = new Map<string, VoteTally>();
  if (commentRows.length) {
    const [votes, reactions] = await db.batch([
      db
        .select({
          commentId: commentVotes.commentId,
          kind: commentVotes.kind,
          count: sql<number>`count(*)`,
          mine: sql<number>`max(${commentVotes.userId}=${userId})`,
        })
        .from(commentVotes)
        .where(
          sql`${commentVotes.commentId} in (select value from json_each(${ids}))`,
        )
        .groupBy(commentVotes.commentId, commentVotes.kind),
      db
        .select({
          commentId: commentReactions.commentId,
          kind: commentReactions.kind,
          count: sql<number>`count(*)`,
          mine: sql<number>`max(${commentReactions.userId}=${userId})`,
        })
        .from(commentReactions)
        .where(
          sql`${commentReactions.commentId} in (select value from json_each(${ids}))`,
        )
        .groupBy(commentReactions.commentId, commentReactions.kind),
    ]);
    for (const { commentId, kind, count, mine } of [...votes, ...reactions]) {
      const tally: VoteTally = tallyByComment.get(commentId) ?? {
        ...NO_VOTES,
        reactions: [],
        viewerVoted: [],
      };
      if (kind === "shame" || kind === "slander") {
        if (kind === "shame") tally.shameVotes = count;
        else tally.slanderVotes = count;
        if (mine) tally.viewerVoted.push(kind);
      } else tally.reactions.push({ kind, count, mine: !!mine });
      tallyByComment.set(commentId, tally);
    }
  }
  const commentsByGroup = new Map<string, GameComment[]>();
  for (const row of commentRows) {
    const comment = rowToComment(
      row.comment,
      row.authorName,
      row.authorSelectionLabel,
      tallyByComment.get(row.comment.id) ?? NO_VOTES,
    );
    const list = commentsByGroup.get(row.comment.groupId);
    if (list) list.push(comment);
    else commentsByGroup.set(row.comment.groupId, [comment]);
  }

  return eligibleGroups.map((group) => ({
    groupId: group.groupId!,
    groupName: group.groupName,
    comments: commentsByGroup.get(group.groupId!) ?? [],
  }));
}

export function pickPins(comments: GameComment[]): {
  shame?: string;
  slander?: string;
} {
  let shame: { id: string; votes: number } | undefined;
  let slander: { id: string; votes: number } | undefined;
  for (const comment of comments) {
    if (
      comment.shameVotes > 0 &&
      (!shame || comment.shameVotes > shame.votes)
    ) {
      shame = { id: comment.id, votes: comment.shameVotes };
    }
    if (
      comment.slanderVotes > 0 &&
      (!slander || comment.slanderVotes > slander.votes)
    ) {
      slander = { id: comment.id, votes: comment.slanderVotes };
    }
  }
  return { shame: shame?.id, slander: slander?.id };
}

export type PostCommentResult =
  | { ok: true; comment: GameComment }
  | { ok: false; reason: "not_eligible" }
  | { ok: false; reason: "already_commented" }
  | { ok: false; reason: "phase_closed" }
  | { ok: false; reason: "invalid_parent" }
  | { ok: false; reason: "unavailable" };

export async function postComment(input: {
  userId: string;
  groupId: string;
  canonicalGameId: string;
  body: string;
  parentCommentId?: string;
  gif?: number;
  phase?: GameCommentPhase;
  now: Date;
  actorName?: string | null;
  game?: { scheduledAt: string; status: GameStatus };
}): Promise<PostCommentResult> {
  const db = getDatabase();

  let scheduledAt: Date | string;
  let status: GameStatus;
  if (input.game) {
    scheduledAt = input.game.scheduledAt;
    status = input.game.status;
  } else {
    const [game] = await db
      .select({
        scheduledAt: games.scheduledAt,
        summary: games.summary,
      })
      .from(games)
      .where(eq(games.canonicalId, input.canonicalGameId))
      .limit(1);
    if (!game) return { ok: false, reason: "unavailable" };
    scheduledAt = game.scheduledAt;
    status = gameSummarySchema.parse(game.summary).status;
  }

  const phase = commentPhase(scheduledAt, input.now, status);
  if (!phase || (input.phase && input.phase !== phase))
    return { ok: false, reason: "phase_closed" };

  let parentCommentId: string | null = null;
  if (input.parentCommentId) {
    // Do not reveal whether a target exists to an ineligible reader.
    if (
      !(await db.get(
        sql`select 1 from group_members m join wagers w on w.group_id=m.group_id and w.user_id=m.user_id where m.group_id=${input.groupId} and m.user_id=${input.userId} and w.canonical_game_id=${input.canonicalGameId} limit 1`,
      ))
    )
      return { ok: false, reason: "not_eligible" };
    const [target] = await db
      .select()
      .from(gameComments)
      .where(
        and(
          eq(gameComments.id, input.parentCommentId),
          eq(gameComments.groupId, input.groupId),
          eq(gameComments.canonicalGameId, input.canonicalGameId),
        ),
      )
      .limit(1);
    if (!target || target.userId === input.userId)
      return { ok: false, reason: "invalid_parent" };
    parentCommentId = target.parentCommentId ?? target.id;
    if (target.parentCommentId) {
      const [root] = await db
        .select({ id: gameComments.id })
        .from(gameComments)
        .where(
          and(
            eq(gameComments.id, parentCommentId),
            eq(gameComments.groupId, input.groupId),
            eq(gameComments.canonicalGameId, input.canonicalGameId),
            sql`${gameComments.parentCommentId} is null`,
          ),
        )
        .limit(1);
      if (!root) return { ok: false, reason: "invalid_parent" };
    }
  }

  const commentId = crypto.randomUUID();
  const nowMs = input.now.getTime();
  const [row] = await db
    .insert(gameComments)
    .select(
      sql`
      select
        ${commentId},
        ${input.groupId},
        ${input.canonicalGameId},
        ${input.userId},
        ${parentCommentId},
        ${phase},
        ${input.body},
        ${nowMs},
        ${input.parentCommentId ?? null},
        ${input.gif ?? null}
      where exists (
        select 1 from ${groupMembers}
        where ${groupMembers.groupId} = ${input.groupId}
          and ${groupMembers.userId} = ${input.userId}
      )
      and exists (
        select 1 from ${wagers}
        where ${wagers.userId} = ${input.userId}
          and ${wagers.groupId} = ${input.groupId}
          and ${wagers.canonicalGameId} = ${input.canonicalGameId}
      )
    `,
    )
    .onConflictDoNothing()
    .returning();

  if (!row) {
    if (!(await isGroupMember(input.groupId, input.userId))) {
      return { ok: false, reason: "not_eligible" };
    }
    const [eligible] = await db
      .select({ selectionLabel: wagers.selectionLabel })
      .from(wagers)
      .where(
        and(
          eq(wagers.userId, input.userId),
          eq(wagers.groupId, input.groupId),
          eq(wagers.canonicalGameId, input.canonicalGameId),
        ),
      )
      .limit(1);
    if (!eligible) return { ok: false, reason: "not_eligible" };
    return { ok: false, reason: "already_commented" };
  }

  const [eligible] = await db
    .select({ selectionLabel: wagers.selectionLabel })
    .from(wagers)
    .where(
      and(
        eq(wagers.userId, input.userId),
        eq(wagers.groupId, input.groupId),
        eq(wagers.canonicalGameId, input.canonicalGameId),
      ),
    )
    .limit(1);

  return {
    ok: true,
    comment: rowToComment(
      row,
      input.actorName ?? null,
      eligible?.selectionLabel ?? null,
      NO_VOTES,
    ),
  };
}

export type CastVoteResult =
  | { ok: true }
  | { ok: false; reason: "not_eligible" }
  | { ok: false; reason: "already_voted" }
  | { ok: false; reason: "unavailable" };

export async function castVote(input: {
  userId: string;
  commentId: string;
  kind: CommentVoteKind;
}): Promise<CastVoteResult> {
  const db = getDatabase();
  const [comment] = await db
    .select({
      groupId: gameComments.groupId,
      canonicalGameId: gameComments.canonicalGameId,
      authorId: gameComments.userId,
    })
    .from(gameComments)
    .where(eq(gameComments.id, input.commentId))
    .limit(1);
  if (!comment) return { ok: false, reason: "unavailable" };

  const participantWagers = await db
    .select({
      userId: wagers.userId,
      selectionId: wagers.selectionId,
    })
    .from(wagers)
    .where(
      and(
        inArray(wagers.userId, [input.userId, comment.authorId]),
        eq(wagers.groupId, comment.groupId),
        eq(wagers.canonicalGameId, comment.canonicalGameId),
      ),
    );
  const voterWager = participantWagers.find(
    (row) => row.userId === input.userId,
  );
  if (!voterWager) return { ok: false, reason: "not_eligible" };

  const authorWager = participantWagers.find(
    (row) => row.userId === comment.authorId,
  );
  if (!authorWager) return { ok: false, reason: "unavailable" };

  if (voterWager.selectionId === authorWager.selectionId) {
    return { ok: false, reason: "not_eligible" };
  }

  const nowMs = Date.now();
  const [voted] = await db
    .insert(commentVotes)
    .select(
      sql`
      select
        ${input.commentId},
        ${input.userId},
        ${input.kind},
        ${nowMs}
      where exists (
        select 1 from ${groupMembers}
        where ${groupMembers.groupId} = ${comment.groupId}
          and ${groupMembers.userId} = ${input.userId}
      )
      and exists (
        select 1 from ${wagers}
        where ${wagers.userId} = ${input.userId}
          and ${wagers.groupId} = ${comment.groupId}
          and ${wagers.canonicalGameId} = ${comment.canonicalGameId}
      )
    `,
    )
    .onConflictDoNothing()
    .returning();

  if (!voted) {
    if (!(await isGroupMember(comment.groupId, input.userId))) {
      return { ok: false, reason: "not_eligible" };
    }
    return { ok: false, reason: "already_voted" };
  }

  return { ok: true };
}

// Quick reactions may be added or removed. Votes remain permanent and
// restricted to opposing picks. Recheck eligibility inside each write.
export async function setReaction(input: {
  userId: string;
  commentId: string;
  kind: QuickKind;
  active: boolean;
}): Promise<CastVoteResult> {
  const { userId, commentId, kind, active } = input;
  const db = getDatabase();
  const eligible = sql`exists (select 1 from game_comments c
 join group_members m on m.group_id=c.group_id and m.user_id=${userId}
 join wagers w on w.group_id=c.group_id and w.canonical_game_id=c.canonical_game_id and w.user_id=m.user_id
 where c.id=${commentId})`;
  const write = active
    ? sql`insert into comment_reactions(comment_id,user_id,kind) select ${commentId},${userId},${kind} where ${eligible} on conflict do nothing`
    : sql`delete from comment_reactions where comment_id=${commentId} and user_id=${userId} and kind=${kind} and ${eligible}`;
  const result = await db.run(write);
  if (!result.meta.changes && !(await db.get(sql`select 1 where ${eligible}`)))
    return { ok: false, reason: "not_eligible" };
  return { ok: true };
}
