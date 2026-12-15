<script lang="ts">
  import { page } from "$app/state";
  import GameDetail from "#lib/components/game-detail.svelte";
  import DiscussionPanel from "#lib/components/matchup/discussion-panel.svelte";
  import SignedOutWager from "#lib/components/matchup/signed-out-wager.svelte";
  import WageringPanel from "#lib/components/matchup/wagering-panel.svelte";
  import StadiumPreload from "#lib/components/stadium-preload.svelte";
  import type { PageData } from "./$types";

  let { data }: { data: PageData } = $props();
  let selected = $state<{ route: string; id: string }>();
  const groupId = $derived(selected?.route === data.routeId ? selected.id : "");
</script>

<svelte:head>
  <title>{data.title}</title>
  <meta name="description" content={data.description} />
</svelte:head>

<StadiumPreload />
{#key data.routeId}
  <GameDetail view={data.view} {groupId}>
    {#snippet wageringPanel()}
      {#if data.signedOut}
        <SignedOutWager routeId={data.routeId} finished={data.finished} />
      {:else if data.wagering}
        <WageringPanel
          {groupId}
          requested={page.url.searchParams.get("group") ?? ""}
          selectGroup={(id) => (selected = { route: data.routeId, id })}
          wagering={data.wagering}
          finished={data.finished}
          home={data.home}
          away={data.away}
        />
      {/if}
    {/snippet}
    {#snippet socialPanel()}
      {#if data.socialDiscussion}
        <DiscussionPanel
          discussion={data.socialDiscussion}
          routeId={data.routeId}
          {groupId}
          view={data.view}
        />
      {/if}
    {/snippet}
  </GameDetail>
{/key}
