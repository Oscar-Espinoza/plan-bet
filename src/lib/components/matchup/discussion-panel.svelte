<script lang="ts">
  import type { MatchView } from "#lib/shared/game-view";
  import { tick, type Component } from "svelte";
  import type { SocialDiscussionView } from "#lib/shared/comment-view";
  import { arrive } from "../motion";

  type GroupDiscussionProps = {
    routeId: string;
    discussion: SocialDiscussionView;
    view: MatchView;
    groupId: string;
  };

  let {
    discussion,
    routeId,
    view,
    groupId,
  }: {
    discussion: Promise<SocialDiscussionView | null>;
    routeId: string;
    view: MatchView;
    groupId: string;
  } = $props();

  const mountedAt = performance.now();
  let shown = $state<SocialDiscussionView | null | undefined>();
  let GroupDiscussion = $state<Component<GroupDiscussionProps> | null>(null);
  let root = $state<HTMLDivElement | null>(null);

  $effect(() => {
    const request = discussion;
    let active = true;
    void request.then(
      async (value) => {
        if (!active) return;
        if (value && !GroupDiscussion) {
          const loaded = await import("./group-discussion.svelte");
          if (!active) return;
          GroupDiscussion = loaded.default;
        }
        const first = shown === undefined;
        shown = value;
        if (first && value) {
          void tick().then(() => arrive(root, mountedAt, 0));
        }
      },
      () => {
        if (active) shown = null;
      },
    );
    return () => {
      active = false;
    };
  });
</script>

{#if shown && GroupDiscussion}
  {@const Discussion = GroupDiscussion}
  <div class="conversation" bind:this={root}>
    <Discussion {routeId} discussion={shown} {view} {groupId} />
  </div>
{/if}
