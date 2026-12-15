import type { GameCommentView } from "#lib/shared/comment-view";
export function total(m: GameCommentView) {
  return (
    m.shameVotes +
    m.slanderVotes +
    m.reactions.reduce((sum, r) => sum + r.count, 0)
  );
}
