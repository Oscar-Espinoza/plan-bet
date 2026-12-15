<script lang="ts">
  import type { Snippet } from "svelte";
  import type { MatchView } from "#lib/shared/game-view";
  import { useTranslation } from "./language.svelte";
  import BuddyLauncher from "./buddy-launcher.svelte";
  import ContextBlocks from "./matchup/context-blocks.svelte";
  import Scorebug from "./matchup/scorebug.svelte";
  import ChartNoAxesColumn from "@lucide/svelte/icons/chart-no-axes-column";
  let {
    view,
    groupId,
    wageringPanel,
    socialPanel,
  }: {
    view: MatchView;
    groupId: string;
    wageringPanel?: Snippet;
    socialPanel?: Snippet;
  } = $props();
  const i18n = useTranslation();
</script>

<div class="fixture">
  <div class="match-info">
    <h1 class="sr-only">{view.identity.homeTeam} · {view.identity.awayTeam}</h1>
    <Scorebug identity={view.identity} timing={view.timing} />
    {@render wageringPanel?.()}
  </div>
  {@render socialPanel?.()}
  <details class="match-facts">
    <summary
      ><ChartNoAxesColumn size={19} />{i18n.t("Match information")}</summary
    >
    {#key groupId}<BuddyLauncher {groupId} />{/key}
    <ContextBlocks
      blocks={view.blocks}
      homeTeam={view.identity.homeTeam}
      awayTeam={view.identity.awayTeam}
    />
  </details>
</div>

<style>
  .fixture {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 22px;
    max-width: 680px;
    margin: auto;
    align-items: start;
  }
  .match-info {
    min-width: 0;
  }
  .match-facts {
    border: 1px solid var(--rule);
    border-radius: 14px;
    padding: 0 14px;
    background: var(--slat);
  }
  summary {
    display: flex;
    align-items: center;
    gap: 10px;
    cursor: pointer;
    min-height: 50px;
    font-weight: 600;
  }
  summary::after {
    content: "+";
    margin-left: auto;
  }
  details[open] summary::after {
    content: "−";
  }
  @media (min-width: 900px) {
    .fixture:has(:global(#group-discussion)) {
      max-width: none;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr);
      gap: 22px 36px;
      grid-template-rows: auto 1fr;
    }
    .fixture :global(.conversation) {
      grid-column: 2;
      grid-row: 1/3;
      min-width: 0;
    }
    .match-facts {
      grid-column: 1;
    }
  }
</style>
