<script lang="ts">
  import { onDestroy } from "svelte";
  import type { boardMotion as BoardMotion } from "./board-motion";
  import CalendarDays from "@lucide/svelte/icons/calendar-days";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import Radio from "@lucide/svelte/icons/radio";
  import LocalLink from "#lib/components/fast-link/local-link.svelte";
  import MatchLink from "#lib/components/fast-link/match-link.svelte";
  import DemoStamp from "#lib/components/demo-stamp.svelte";
  import KickoffTime from "#lib/components/kickoff-time.svelte";
  import LocalDateTime from "#lib/components/local-date-time.svelte";
  import RelativeKickoff from "#lib/components/relative-kickoff.svelte";
  import { useTranslation } from "#lib/components/language.svelte";
  import StatusTag from "#lib/components/ui/status-tag.svelte";
  import TeamLogo from "#lib/components/team-logo.svelte";
  import TimezoneLegend from "#lib/components/timezone-legend.svelte";
  import { viewerClock } from "#lib/components/clock.svelte";
  import type { BoardData, SportFilter } from "#lib/shared/board";
  import { intlLocale, type Locale } from "#lib/shared/locale";
  import type { GameSummary } from "#lib/server/domain/contracts";
  import { gameTeamLogo } from "#lib/shared/team-logos";
  import { sportPreferenceCookie } from "#lib/shared/sport-preference";
  import { cn } from "#lib/shared/utils";

  let { data, sport: initialSport }: { data: BoardData; sport: SportFilter } =
    $props();

  const i18n = useTranslation();
  const clock = viewerClock();

  const FILTERS: { value: SportFilter; label: string; href: string }[] = [
    { value: "all", label: "All", href: "/" },
    { value: "soccer", label: "Soccer", href: "/?sport=soccer" },
    { value: "baseball", label: "Baseball", href: "/?sport=baseball" },
  ];

  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- module-level formatter cache
  const dayKeyFormatters = new Map<string, Intl.DateTimeFormat>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- module-level formatter cache
  const dayLabelFormatters = new Map<string, Intl.DateTimeFormat>();

  function dayKey(date: Date, tz?: string) {
    const cacheKey = tz ?? "";
    let fmt = dayKeyFormatters.get(cacheKey);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
      dayKeyFormatters.set(cacheKey, fmt);
    }
    return fmt.format(date);
  }

  function dayLabel(
    date: Date,
    key: string,
    tz: string | undefined,
    todayKey: string,
    tomorrowKey: string,
    locale: Locale,
  ) {
    if (key === todayKey) return "Today";
    if (key === tomorrowKey) return "Tomorrow";
    const language = intlLocale(locale);
    const cacheKey = `${language}:${tz ?? ""}`;
    let fmt = dayLabelFormatters.get(cacheKey);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat(language, {
        timeZone: tz,
        weekday: "long",
        month: "short",
        day: "numeric",
      });
      dayLabelFormatters.set(cacheKey, fmt);
    }
    const label = fmt.format(date);
    return label.charAt(0).toLocaleUpperCase(language) + label.slice(1);
  }

  // The server already resolves URL > cookie > all. Capture it once: subsequent
  // same-route navigations must not reset the user's local selection.
  let sport = $state(initialSport);
  let selectedSport = $state(sport);
  let board: HTMLDivElement;
  let swap: ReturnType<typeof BoardMotion> | undefined;
  let selection = 0;
  onDestroy(() => {
    selection++;
    swap?.cancel();
  });

  async function selectSport(value: SportFilter, event: MouseEvent) {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    document.cookie = sportPreferenceCookie(value);
    if (value === selectedSport) return;
    selectedSport = value;
    const current = ++selection;
    if (event.detail === 0) {
      swap?.cancel();
      sport = value;
      return;
    }
    // Keep the swap controller out of the home page's first-load bundle.
    let module: { boardMotion: typeof BoardMotion };
    try {
      module = await import("./board-motion");
    } catch {
      if (current === selection) sport = value;
      return;
    }
    if (current !== selection) return;
    swap ??= module.boardMotion(() => board);
    void swap.run(() => {
      sport = value;
    });
  }

  const games = $derived(
    Object.values(data)
      .flatMap((schedule) => schedule.games)
      .filter(
        (game) =>
          !(
            game.homeTeamSlug &&
            game.awayTeamSlug &&
            game.teamSlug !== game.homeTeamSlug
          ) &&
          (sport === "all" || game.sport === sport),
      )
      .map((game) => ({ game, at: Date.parse(game.scheduledAt) }))
      .sort((a, b) => a.at - b.at)
      .map(({ game }) => game),
  );

  const liveGames = $derived(games.filter((game) => game.status === "live"));
  const scheduledGames = $derived(
    games.filter((game) => game.status !== "live"),
  );

  const dayBuckets = $derived.by(() => {
    const tz = clock.timeZone;
    const now = new Date(clock.now());
    const todayKey = dayKey(now, tz);
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local non-reactive date math
    const tomorrow = new Date(`${todayKey}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const tomorrowKey = dayKey(tomorrow, "UTC");
    const locale = i18n.locale;

    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local grouping map
    const byKey = new Map<
      string,
      { key: string; label: string; games: GameSummary[] }
    >();
    for (const game of scheduledGames) {
      const dateOnly = game.startTimeTbd;
      const value = dateOnly
        ? `${game.scheduledDate ?? game.scheduledAt.slice(0, 10)}T00:00:00Z`
        : game.scheduledAt;
      const zone = dateOnly ? "UTC" : tz;
      const date = new Date(value);
      const key = dayKey(date, zone);
      const group = byKey.get(key);
      if (group) {
        group.games.push(game);
      } else {
        byKey.set(key, {
          key,
          label: dayLabel(date, key, zone, todayKey, tomorrowKey, locale),
          games: [game],
        });
      }
    }
    return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
  });

  const nextUp = $derived(scheduledGames[0] ?? liveGames[0]);

  const freshness = $derived.by(() => {
    const stamps = [
      sport !== "baseball" && data["real-madrid"].freshness,
      sport !== "soccer" && data["new-york-yankees"].freshness,
    ].filter((stamp) => stamp !== false);
    return stamps.filter(
      (stamp, index) =>
        stamps.findIndex((other) => other.mode === stamp.mode) === index,
    );
  });

  const viewportPrefetchGames = $derived(
    [...liveGames, ...scheduledGames].slice(0, 4),
  );
</script>

<div class="board" bind:this={board}>
  {#if nextUp}
    <h1 class="sr-only">{i18n.t("Upcoming games")}</h1>
    <section
      class="next-up"
      aria-labelledby="next-match-heading"
      inert={selectedSport !== sport}
    >
      <div class="next-up-header">
        <h2 class="next-up-eyebrow" id="next-match-heading">
          {i18n.t("Next match")}
        </h2>
        {#if !nextUp.startTimeTbd}
          <RelativeKickoff value={nextUp.scheduledAt} />
        {/if}
      </div>
      <h3 class="next-up-teams">
        <span class="next-up-team">
          <TeamLogo priority src={gameTeamLogo(nextUp, "home")} />
          <span>{nextUp.homeTeam}</span>
        </span>
        <span class="next-up-versus">
          <span class="sr-only">{i18n.t("versus")}</span>
          <span aria-hidden="true">VS</span>
        </span>
        <span class="next-up-team next-up-away">
          <TeamLogo priority src={gameTeamLogo(nextUp, "away")} />
          <span>{nextUp.awayTeam}</span>
        </span>
      </h3>
      <div class="next-up-detail">
        <span>{i18n.t(nextUp.competition)}</span>
        <LocalDateTime
          value={nextUp.scheduledAt}
          dateOnly={nextUp.startTimeTbd
            ? (nextUp.scheduledDate ?? nextUp.scheduledAt.slice(0, 10))
            : undefined}
        />
      </div>
      <MatchLink eager class="button next-up-cta" href={`/games/${nextUp.id}`}>
        {i18n.t("View Match & Place Bet")}
        <ChevronRight aria-hidden="true" size={20} />
      </MatchLink>
    </section>
    <div class="slate-freshness slate-freshness-standalone">
      {#each freshness as stamp (stamp.mode)}
        <DemoStamp compact freshness={stamp} />
      {/each}
    </div>
  {:else}
    <header class="slate-hero">
      <div>
        <p class="eyebrow">{i18n.t("Slate")}</p>
        <h1 class="display-title">{i18n.t("Upcoming games")}</h1>
        <p class="page-description">
          {i18n.t(
            "Every tracked fixture across soccer and baseball, nearest kickoff first.",
          )}
        </p>
      </div>
      <div class="slate-freshness">
        {#each freshness as stamp (stamp.mode)}
          <DemoStamp compact freshness={stamp} />
        {/each}
      </div>
    </header>
  {/if}

  <nav class="slate-filters" aria-label={i18n.t("Filter by sport")}>
    {#each FILTERS as filter (filter.value)}
      <LocalLink
        href={filter.href}
        replaceHistory
        class={cn(
          "slate-chip",
          selectedSport === filter.value && "slate-chip-active",
        )}
        aria-current={selectedSport === filter.value ? "page" : undefined}
        onclick={(event) => selectSport(filter.value, event)}
      >
        <span>{i18n.t(filter.label)}</span>
      </LocalLink>
    {/each}
    <TimezoneLegend />
  </nav>

  {#if liveGames.length > 0}
    <section
      class="live-section"
      aria-labelledby="live-now-heading"
      inert={selectedSport !== sport}
    >
      <div class="section-heading">
        <h2 id="live-now-heading">
          <Radio aria-hidden="true" />
          {i18n.t("Live Now")}
        </h2>
        <StatusTag>
          {liveGames.length}
          {liveGames.length === 1 ? i18n.t("Game") : i18n.t("Games")}
        </StatusTag>
      </div>
      <div class="game-list live-game-list">
        {#each liveGames as game (game.id)}
          <MatchLink
            class="game-row game-row-live"
            href={`/games/${game.id}`}
            visiblePrefetch={viewportPrefetchGames.includes(game)}
          >
            <div class="game-time">{i18n.t("LIVE")}</div>
            <div class="game-opponent game-matchup-stacked">
              <span class="game-team">
                <TeamLogo src={gameTeamLogo(game, "home")} />
                <span>{game.homeTeam}</span>
              </span>
              <span class="game-team">
                <TeamLogo src={gameTeamLogo(game, "away")} />
                <span>{game.awayTeam}</span>
              </span>
            </div>
            <ChevronRight class="game-chevron" aria-hidden="true" size={18} />
          </MatchLink>
        {/each}
      </div>
    </section>
  {/if}

  {#if dayBuckets.length}
    <div class="slate-groups" inert={selectedSport !== sport}>
      {#each dayBuckets as group (group.key)}
        <section class="panel" aria-labelledby={`day-${group.key}`}>
          <div class="panel-header">
            <h2 class="panel-title" id={`day-${group.key}`}>
              <CalendarDays aria-hidden="true" />
              <span>{i18n.t(group.label)}</span>
            </h2>
            <StatusTag>
              {group.games.length}
              {group.games.length === 1 ? i18n.t("game") : i18n.t("games")}
            </StatusTag>
          </div>
          <div class="game-list">
            {#each group.games as game (game.id)}
              <MatchLink
                class={cn(
                  "game-row",
                  game.id === nextUp?.id && "game-row-next",
                )}
                href={`/games/${game.id}`}
                visiblePrefetch={viewportPrefetchGames.includes(game)}
              >
                <div class="game-time">
                  <KickoffTime
                    value={game.scheduledAt}
                    timeTbd={game.startTimeTbd}
                  />
                </div>
                <div class="game-opponent game-matchup-stacked">
                  <span class="game-team">
                    <TeamLogo src={gameTeamLogo(game, "home")} />
                    <span>{game.homeTeam}</span>
                  </span>
                  <span class="game-team">
                    <TeamLogo src={gameTeamLogo(game, "away")} />
                    <span>{game.awayTeam}</span>
                  </span>
                  {#if game.result}
                    <span class="game-final">
                      {i18n.t("Final")}
                      {game.result.homeScore}&ndash;{game.result.awayScore}
                    </span>
                  {/if}
                </div>
                <ChevronRight
                  class="game-chevron"
                  aria-hidden="true"
                  size={18}
                />
              </MatchLink>
            {/each}
          </div>
        </section>
      {/each}
    </div>
  {:else}
    <div class="panel slate-empty">
      <div class="mini-empty">
        <p>
          {i18n.t("No upcoming games were provided for this filter.")}
          {#if sport !== "all"}
            <LocalLink
              href="/"
              replaceHistory
              onclick={(event) => selectSport("all", event)}
              >{i18n.t("Show all sports")}</LocalLink
            >
          {/if}
        </p>
      </div>
    </div>
  {/if}
</div>
