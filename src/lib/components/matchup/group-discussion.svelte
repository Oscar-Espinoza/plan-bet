<script lang="ts">
  import GameThread from "./game-thread.svelte";
  import type { SocialDiscussionView } from "#lib/shared/comment-view";
  import type { MatchView } from "#lib/shared/game-view";
  let {
    routeId,
    discussion,
    groupId,
    view,
  }: {
    routeId: string;
    discussion: SocialDiscussionView;
    groupId: string;
    view: MatchView;
  } = $props();
</script>

{#each discussion.threads as thread (thread.groupId)}
  <div hidden={thread.groupId !== groupId}>
    <GameThread
      {routeId}
      {thread}
      {view}
      viewerId={discussion.viewerId}
      active={groupId === thread.groupId}
    />
  </div>
{/each}
