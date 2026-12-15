<script lang="ts">
  import type { MatchView } from "#lib/shared/game-view";
  import KickoffTime from "../kickoff-time.svelte";
  import LocalDateTime from "../local-date-time.svelte";
  import TeamLogo from "../team-logo.svelte";
  import { useTranslation } from "../language.svelte";
  let { identity, timing }: Pick<MatchView, "identity" | "timing"> = $props();
  const i18n = useTranslation();
  const score = $derived(
    timing.result
      ? `${timing.result.homeScore} – ${timing.result.awayScore}`
      : "",
  );
</script>

<header class="spotlight compact">
  <p>
    {i18n.t(identity.competition)}
    {#if timing.venue}
      · {timing.venue}{/if}
  </p>
  <div class="clubs">
    {#each ["home", "away"] as side (side)}
      {#if side === "away"}
        <div class="next-up-detail" aria-live="polite">
          {#key score}
            <strong
              >{#if score}{score}{:else if timing.status === "scheduled"}<KickoffTime
                  value={timing.scheduledAt}
                  timeTbd={timing.startTimeTbd}
                />{:else}{i18n.t(
                  timing.status === "live"
                    ? "Live"
                    : timing.status === "finished"
                      ? "Full time"
                      : timing.status === "postponed"
                        ? "Postponed"
                        : "Cancelled",
                )}{/if}</strong
            >
          {/key}
          {#if timing.status === "finished"}{i18n.t(
              timing.result?.completion === "shootout"
                ? "After penalties"
                : timing.result?.completion === "extra"
                  ? "After extra time"
                  : "Final",
            )}{:else}<LocalDateTime
              short
              value={timing.scheduledAt}
              dateOnly={timing.startTimeTbd
                ? (timing.scheduledDate ?? timing.scheduledAt.slice(0, 10))
                : undefined}
            />{/if}
        </div>
      {/if}
      <div class="next-up-team">
        <TeamLogo
          priority
          src={side === "home" ? identity.homeTeamLogo : identity.awayTeamLogo}
        /><b>{side === "home" ? identity.homeTeam : identity.awayTeam}</b>
      </div>
    {/each}
  </div>
</header>

<style>
  .compact {
    border: 1px solid var(--rule);
    border-radius: 16px;
    padding: 14px 6px;
  }
  .compact:has(+ :global(.my-pick)) {
    border-radius: 16px 16px 0 0;
    border-bottom: 0;
  }
  .compact p {
    font: 700 11px var(--font-display);
    text-transform: uppercase;
    letter-spacing: 0.09em;
  }
  .compact .clubs {
    margin-top: 13px;
  }
  .compact .next-up-team :global(.team-logo) {
    width: clamp(44px, 12vw, 65px);
    height: clamp(44px, 12vw, 65px);
  }
  .compact b {
    font-size: clamp(14px, 3vw, 17px);
  }
  @media (prefers-reduced-motion: no-preference) {
    strong {
      animation: score 0.3s var(--ease);
    }
    @keyframes score {
      from {
        transform: translateY(-7px);
        opacity: 0;
      }
    }
  }
</style>
