<script lang="ts">
  import { navigating } from "$app/state";
  import { SvelteURLSearchParams } from "svelte/reactivity";
  import AlertTriangle from "@lucide/svelte/icons/alert-triangle";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import BetsHistory from "#lib/components/bets-history.svelte";
  import Breadcrumb from "#lib/components/breadcrumb.svelte";
  import NavigationLink from "#lib/components/fast-link/navigation-link.svelte";
  import LanguageSwitch from "#lib/components/language-switch.svelte";
  import { useTranslation } from "#lib/components/language.svelte";
  import ResetBankroll from "#lib/components/reset-bankroll.svelte";
  import Settings from "@lucide/svelte/icons/settings";
  import Button from "#lib/components/ui/button.svelte";

  import type { PageData } from "./$types";

  let { data }: { data: PageData } = $props();
  const i18n = useTranslation();

  const historyShown = $derived(
    data.status === "ready" ? data.history : undefined,
  );
  const reloading = $derived(navigating.to?.url.pathname === "/you");

  function hitRateLabel(won: number, lost: number) {
    const decided = won + lost;
    return decided > 0
      ? `${Math.round((won / decided) * 100)}%`
      : "Not provided";
  }

  function historyHref(target: number) {
    if (data.status !== "ready") return "/you";
    const params = new SvelteURLSearchParams({ tab: "bets" });
    if (data.filters.sport !== "all") params.set("sport", data.filters.sport);
    if (data.filters.outcome !== "all")
      params.set("outcome", data.filters.outcome);
    if (data.filters.range !== "all") params.set("range", data.filters.range);
    if (data.filters.scope !== "all") params.set("scope", data.filters.scope);
    if (target > 1) params.set("page", String(target));
    return `/you?${params.toString()}`;
  }

  const selects = $derived(
    data.status === "ready"
      ? [
          {
            id: "you-outcome",
            name: "outcome",
            label: "Outcome",
            value: data.filters.outcome,
            options: [
              ["all", "All outcomes"],
              ["open", "Open"],
              ["settled", "Settled"],
              ["won", "Won"],
              ["lost", "Lost"],
              ["void", "Void"],
            ],
          },
          {
            id: "you-range",
            name: "range",
            label: "Time range",
            value: data.filters.range,
            options: [
              ["all", "All time"],
              ["7d", "Last 7 days"],
              ["30d", "Last 30 days"],
              ["90d", "Last 90 days"],
            ],
          },
          {
            id: "you-scope",
            name: "scope",
            label: "Placed with",
            value: data.filters.scope,
            options: [
              ["all", "Solo and group"],
              ["solo", "Solo only"],
              ["group", "Group only"],
            ],
          },
        ]
      : [],
  );
</script>

<svelte:head>
  <title>{data.title}</title>
</svelte:head>

{#if data.status === "unconfigured"}
  <header class="page-heading">
    <Breadcrumb items={[{ label: i18n.t("You") }]} />
    <div>
      <p class="eyebrow">{i18n.t("Free-to-play record")}</p>
      <h1 class="display-title">{i18n.t("Where you stand")}</h1>
      <p class="page-description">
        {i18n.t(
          "Balance, record, open wagers, and history — one surface for where you stand.",
        )}
      </p>
    </div>
  </header>
  <section class="panel" aria-labelledby="you-unavailable-heading">
    <div class="panel-header">
      <h2 class="panel-title" id="you-unavailable-heading">
        {i18n.t("Sign-in unavailable")}
      </h2>
    </div>
    <div class="empty-state">
      <div>
        <span class="empty-icon">
          <AlertTriangle aria-hidden="true" />
        </span>
        <h3 class="empty-title">{i18n.t("Sign-in is not configured")}</h3>
        <p class="empty-copy">
          {i18n.t(
            "This environment has no auth provider configured, so there is no wager record to show.",
          )}
        </p>
      </div>
    </div>
  </section>
{:else}
  <div class="profile">
    <header>
      <h1 class="display-title">{i18n.t("My profile")}</h1>
      <NavigationLink
        href={data.tab === "settings" ? "/you" : "/you?tab=settings"}
        aria-label={i18n.t(data.tab === "settings" ? "Close" : "Settings")}
        ><Settings size={22} /></NavigationLink
      >
    </header>
    {#if data.tab === "settings"}{@render settingsPanel()}{:else}
      {@const summary = data.summary}
      <section class="identity">
        <h2>
          <span
            >{(data.name ?? data.email ?? "?").slice(0, 2).toUpperCase()}</span
          >{data.name ?? data.email}
        </h2>
        <small>{i18n.t("Fictional credits")}</small>
        {#key summary.balance}<strong
            >{i18n.formatNumber(summary.balance)}</strong
          >{/key}
        <div class="numbers">
          <div>
            {i18n.t("Wins")}<b>{summary.won} / {summary.won + summary.lost}</b>
          </div>
          <div>
            {i18n.t("Accuracy")}<b
              >{i18n.t(hitRateLabel(summary.won, summary.lost))}</b
            >
          </div>
          <div>
            {i18n.t("Net")}<b
              >{summary.net > 0 ? "+" : ""}{i18n.formatNumber(summary.net)}</b
            >
          </div>
        </div>
      </section>
      <h2>{i18n.t("My picks")}</h2>
      <nav class="slate-filters" aria-label={i18n.t("Picks")}>
        {#each [["all", "All"], ["open", "Open"], ["settled", "Settled"]] as [id, title] (id)}
          <NavigationLink
            class={"slate-chip " +
              (data.filters.outcome === id ? "slate-chip-active" : "")}
            aria-current={data.filters.outcome === id ? "page" : undefined}
            scroll={false}
            href={"/you?tab=bets&outcome=" + id}>{i18n.t(title)}</NavigationLink
          >
        {/each}
      </nav>
      {#key data.filters.outcome}<div class="results">
          {@render betsPanel()}
        </div>{/key}
    {/if}
  </div>
{/if}
{#snippet betsPanel()}
  {#if data.status === "ready"}
    <section class="panel" aria-labelledby="you-history-heading">
      <details>
        <summary id="you-history-heading">
          {i18n.t("Filter wager history")}</summary
        >
        <form
          method="get"
          aria-label={i18n.t("Filter wager history")}
          class="filter-bar"
        >
          <input type="hidden" name="tab" value="bets" />
          <fieldset>
            <legend class="field-label">{i18n.t("Sport")}</legend
            >{#each [["all", "All"], ["soccer", "Soccer"], ["baseball", "Baseball"]] as [value, title] (value)}
              <label
                ><input
                  type="radio"
                  name="sport"
                  {value}
                  checked={data.filters.sport === value}
                />{i18n.t(title)}</label
              >
            {/each}
          </fieldset>
          {#each selects as select (select.id)}
            <div>
              <label for={select.id} class="field-label"
                >{i18n.t(select.label)}</label
              >
              <select
                id={select.id}
                name={select.name}
                class="control-select"
                value={select.value}
              >
                {#each select.options as [value, label] (value)}
                  <option {value}>{i18n.t(label)}</option>
                {/each}
              </select>
            </div>
          {/each}
          <Button type="submit" size="sm">{i18n.t("Apply filters")}</Button>
        </form>
      </details>
      {#if historyShown}
        {@const history = historyShown}
        {@const filtersActive =
          data.filters.sport !== "all" ||
          data.filters.outcome !== "all" ||
          data.filters.range !== "all" ||
          data.filters.scope !== "all"}
        <div class="stale-area" aria-busy={reloading || undefined}>
          <BetsHistory
            items={history.items}
            emptyState={filtersActive
              ? {
                  title: "No wagers match these filters",
                  copy: "Try a different sport, outcome, or time range.",
                }
              : {
                  title: "No wagers yet",
                  copy: "Place a free-to-play wager from a game page to see your history here.",
                }}
          />
          {#if data.page > 1 || history.hasMore}<div
              class="panel-body flex items-center justify-between"
            >
              {#if data.page > 1}
                <Button
                  href={historyHref(data.page - 1)}
                  variant="secondary"
                  size="sm"
                >
                  {i18n.t("Prev")}
                </Button>
              {:else}
                <Button variant="secondary" size="sm" disabled
                  >{i18n.t("Prev")}</Button
                >
              {/if}
              {#if history.hasMore}
                <Button
                  href={historyHref(data.page + 1)}
                  variant="secondary"
                  size="sm"
                >
                  {i18n.t("Next")}
                </Button>
              {:else}
                <Button variant="secondary" size="sm" disabled
                  >{i18n.t("Next")}</Button
                >
              {/if}
            </div>{/if}
        </div>
      {:else}
        <div
          class="panel loading-panel"
          role="status"
          aria-label={i18n.t("Loading…")}
        ></div>
      {/if}
    </section>
  {/if}
{/snippet}

{#snippet settingsPanel()}
  {#if data.status === "ready"}
    <section class="panel" aria-labelledby="you-settings-heading">
      <div class="panel-header">
        <h2 class="panel-title" id="you-settings-heading">
          {i18n.t("Settings")}
        </h2>
      </div>
      <div class="settings-list">
        <NavigationLink class="settings-row" href="/rules">
          <span>{i18n.t("Rules")}</span>
          <ChevronRight aria-hidden="true" size={18} />
        </NavigationLink>

        <div class="settings-row">
          <span>{i18n.t("Language")}</span>
          <LanguageSwitch />
        </div>
        <div class="settings-row">
          <span>
            {i18n.t("Reset your bankroll back to the starting balance.")}
            {#await data.resetCount then resets}
              {#if resets > 0}
                <span class="fine-print">
                  {i18n.t("Times reset:")}
                  {i18n.formatNumber(resets)}
                  {i18n.t("— a reset makes this record less meaningful.")}
                </span>
              {/if}
            {/await}
          </span>
          <ResetBankroll />
        </div>
        <form class="settings-row" method="POST" action="/sign-out">
          <span>{data.email ?? i18n.t("Signed in")}</span>
          <Button type="submit" variant="secondary" size="sm"
            >{i18n.t("Sign out")}</Button
          >
        </form>
      </div>
    </section>
  {/if}
{/snippet}

<style>
  .profile {
    max-width: 680px;
    margin: auto;
  }
  .profile header,
  .identity h2 {
    display: flex;
    align-items: center;
    gap: 14px;
    margin-bottom: 18px;
    overflow-wrap: anywhere;
  }
  .profile header {
    justify-content: space-between;
  }
  .identity {
    border-radius: 18px;
    background: var(--slat);
    border: 1px solid var(--rule);
    padding: 18px;
    margin-bottom: 24px;
  }
  h2 {
    font: 730 22px var(--font-display);
    letter-spacing: -0.035em;
  }
  .identity h2 span {
    border-radius: 50%;
    width: 54px;
    height: 54px;
    display: grid;
    place-items: center;
    background: var(--rule-strong);
    flex: none;
    font-size: 18px;
  }
  .identity strong {
    display: block;
    font: 500 38px var(--font-mono);
    margin: 4px 0 18px;
  }
  .numbers {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    padding-top: 15px;
    border-top: 1px solid var(--rule);
    text-align: center;
  }
  .numbers > div + div {
    border-left: 1px solid var(--rule);
  }
  .numbers,
  small,
  summary {
    color: var(--muted);
    font-size: 13px;
  }
  .numbers b {
    display: block;
    color: var(--chalk);
    font: 500 16px var(--font-mono);
    margin-top: 6px;
  }
  summary {
    padding: 12px 16px;
    cursor: pointer;
  }
  fieldset label {
    font-size: 13px;
    margin-right: 8px;
  }
  @media (prefers-reduced-motion: no-preference) {
    .results,
    .identity strong {
      animation: change 0.22s var(--ease);
    }
    @keyframes change {
      from {
        opacity: 0.35;
        transform: translateY(6px);
      }
    }
  }
</style>
