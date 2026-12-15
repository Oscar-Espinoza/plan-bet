<script lang="ts">
  import GroupPicks from "./group-picks.svelte";
  import { tick, type Component } from "svelte";
  import type { WagerPanelData } from "#lib/shared/wager-view";
  import { arrive } from "../motion";
  import { useTranslation } from "../language.svelte";

  type BetSlipProps = {
    data: WagerPanelData;
    preferred: string;
    onConfirm: () => void;
    onPlaced: (group: string) => void;
    matchup?: { home: string; away: string };
  };

  let {
    groupId,
    requested,
    selectGroup,
    wagering,

    finished,
    home,
    away,
  }: {
    groupId: string;
    requested: string;
    selectGroup: (id: string) => void;
    wagering: Promise<WagerPanelData>;

    finished: boolean;
    home: string;
    away: string;
  } = $props();

  const i18n = useTranslation();
  const mountedAt = performance.now();
  // Keep the last resolved panel across refreshAll() so the slip does not
  // flash back to the skeleton while the next read is in flight.
  let shown = $state<WagerPanelData | undefined>();
  let BetSlip = $state<Component<BetSlipProps> | null>(null);
  const activeGroup = $derived(
    shown?.matchGroups.find((g) => g.id === groupId),
  );
  const preferred = $derived(
    activeGroup?.id ??
      (shown?.state.kind === "open"
        ? shown.state.groups.find((g) => g.slug === requested)?.id
        : "") ??
      "",
  );
  let editing = $state(false);
  let failed = $state(false);
  let aside = $state<HTMLElement | null>(null);

  $effect(() => {
    const request = wagering;
    let active = true;
    const slipImport = BetSlip
      ? Promise.resolve(BetSlip)
      : import("./bet-slip.svelte").then((m) => m.default);
    void Promise.all([request, slipImport]).then(
      ([value, component]) => {
        if (!active) return;
        const first = shown === undefined;
        BetSlip = component;
        shown = value;
        const choice =
          value.matchGroups.find((g) => g.id === groupId) ??
          value.matchGroups.find((g) => g.slug === requested) ??
          value.matchGroups[0];
        if ((choice?.id ?? "") !== groupId) selectGroup(choice?.id ?? "");
        failed = false;
        if (first) {
          void tick().then(() =>
            arrive(
              aside?.querySelectorAll(
                ".selection-market:not([hidden]), .bet-hint",
              ),
              mountedAt,
              0.6,
            ),
          );
        }
      },
      () => {
        if (active && !shown) failed = true;
      },
    );
    return () => {
      active = false;
    };
  });
</script>

{#if shown && BetSlip}
  {@const Slip = BetSlip}
  {#if shown.wagers.length && !editing && (shown.wagers.some((w) => w.groupId === groupId) || !groupId)}
    {@const pick =
      shown.wagers.find((p) => p.groupId === groupId) ?? shown.wagers[0]}
    {#if pick}
      <button class="my-pick" onclick={() => (editing = true)}>
        <span
          >✓ {i18n.t("Your pick")} ·
          <b
            >{pick.selectionId === "home"
              ? home
              : pick.selectionId === "away"
                ? away
                : i18n.t(pick.selectionLabel)}</b
          ></span
        >
        {#key pick.settlement?.outcome}<small class:paid={!!pick.settlement}
            >{pick.settlement
              ? i18n.t(pick.settlement.outcome)
              : pick.stake + " cr"} ›</small
          >{/key}
      </button>
    {/if}
  {:else if shown.state.kind === "open" || editing}
    {#if editing && shown.wagers.length}<button
        class="close-slip"
        onclick={() => (editing = false)}>{i18n.t("Close")}</button
      >{/if}
    <aside
      bind:this={aside}
      class="mp-action"
      aria-label={i18n.t(finished ? "Your match results" : "Place a bet")}
    >
      <Slip
        data={shown}
        {preferred}
        onPlaced={(id) => {
          if (id) selectGroup(id);
          editing = false;
        }}
        onConfirm={() => (editing = true)}
        matchup={{ home, away }}
      />
    </aside>
  {/if}
  {#if activeGroup}<GroupPicks
      data={shown}
      group={activeGroup}
      {selectGroup}
      {home}
      {away}
    />{/if}
{:else if failed}
  <aside class="mp-action" aria-label={i18n.t("Place a bet")}>
    <section class="panel wager-panel">
      <p class="side-form">{i18n.t("This game is not open for bets.")}</p>
    </section>
  </aside>
{:else}
  <div class="slip-loading" role="status">{i18n.t("Loading…")}</div>
{/if}

<style>
  .slip-loading {
    padding: 18px;
    color: var(--muted);
    background: var(--slat);
    border-radius: 0 0 16px 16px;
  }
  .my-pick {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: 15px;
    background: var(--slat);
    border: 1px solid var(--rule);
    border-radius: 0 0 16px 16px;
    text-align: left;
    gap: 8px;
  }
  .my-pick small {
    color: var(--muted);
    white-space: nowrap;
  }
  .close-slip {
    color: var(--muted);
    min-height: 44px;
    float: right;
    padding-inline: 12px;
  }
  @media (prefers-reduced-motion: no-preference) {
    .paid {
      animation: settle 0.32s var(--ease);
    }
    @keyframes settle {
      from {
        transform: translateY(8px);
        opacity: 0;
      }
    }
  }
</style>
