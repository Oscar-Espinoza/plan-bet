<script lang="ts">
  import UsersRound from "@lucide/svelte/icons/users-round";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ArrowUpRight from "@lucide/svelte/icons/arrow-up-right";
  import type { WagerPanelData, SlipWager } from "#lib/shared/wager-view";
  import { useTranslation } from "../language.svelte";
  import NavigationLink from "../fast-link/navigation-link.svelte";
  import Sheet from "../sheet.svelte";
  let {
    data,
    group,
    selectGroup,
    home,
    away,
  }: {
    data: WagerPanelData;
    group: WagerPanelData["matchGroups"][number];
    selectGroup: (id: string) => void;
    home: string;
    away: string;
  } = $props();
  const i18n = useTranslation();
  let more = $state(false);
  const picks = $derived(
    [
      ...data.wagers.map((wager) => ({ wager, userName: i18n.t("You") })),
      ...data.groupPicks,
    ].filter((p) => p.wager.groupId === group.id),
  );
  function label(w: Pick<SlipWager, "selectionId" | "selectionLabel">) {
    return w.selectionId === "home"
      ? home
      : w.selectionId === "away"
        ? away
        : i18n.t(w.selectionLabel);
  }
  const sides = $derived([...new Set(picks.map((p) => label(p.wager)))]);
</script>

<section class="picks">
  <div class="line">
    <label
      ><UsersRound size={18} /><select
        aria-label={i18n.t("Group")}
        value={group.id}
        onchange={(e) => selectGroup(e.currentTarget.value)}
      >
        {#each data.matchGroups as entry (entry.id)}<option value={entry.id}
            >{entry.name}</option
          >{/each}
      </select><ChevronDown size={16} /></label
    >
    <NavigationLink href="/groups/{group.slug}"
      ><span>{i18n.t("View group")} <ArrowUpRight size={15} /></span
      ></NavigationLink
    >
  </div>
  <div class="line">
    <h2>{i18n.t("Picks")}</h2>
    <button onclick={() => (more = true)}
      >{i18n.locale === "es" ? "Ver todos" : "See all"} ›</button
    >
  </div>
  {#key group.id}
    <div class="pool">
      {#each sides as side (side)}
        {@const members = picks.filter((p) => label(p.wager) === side)}
        <div>
          <b>{side} <small>{members.length}</small></b>
          <div class="faces">
            {#each members.slice(0, 4) as member (member.wager.id)}<span
                title={member.userName ?? ""}
                >{member.userName?.[0] ?? "?"}</span
              >{/each}
          </div>
        </div>
      {/each}
    </div>
  {/key}
  {#if !data.wagers.some((w) => w.groupId === group.id)}
    <p>{i18n.t("Make a pick in this group to join the comments.")}</p>
  {/if}
</section>
{#if more}<Sheet title={group.name} close={() => (more = false)}
    >{#each picks as p (p.wager.id)}<div class="line">
        <b>{p.userName ?? i18n.t("A member")}</b><span
          >{label(p.wager)} · {p.wager.stake} cr</span
        >
      </div>{/each}</Sheet
  >{/if}

<style>
  .picks {
    margin-top: 14px;
  }
  .line,
  .line span,
  label,
  .faces {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .line {
    justify-content: space-between;
    min-height: 46px;
    color: var(--muted);
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  label {
    position: relative;
    min-width: 0;
    max-width: 62%;
    border: 1px solid var(--rule-strong);
    background: var(--slat);
    border-radius: 12px;
    padding-inline: 12px;
  }
  label :global(svg) {
    position: absolute;
    pointer-events: none;
  }
  label :global(svg:last-child) {
    right: 10px;
  }
  select {
    min-height: 44px;
    min-width: 0;
    max-width: 100%;
    text-overflow: ellipsis;
    appearance: none;
    color: var(--chalk);
    font-weight: 650;
    padding: 0 22px 0 26px;
    background: var(--slat);
  }
  h2 {
    font: 700 18px var(--font-display);
    color: var(--chalk);
  }
  .pool {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(94px, 50%), 1fr));
    gap: 10px 0;
    border: 1px solid var(--rule);
    border-radius: 16px;
    padding: 12px 0;
    background: var(--slat);
    text-align: center;
    overflow-wrap: anywhere;
    font-size: 14px;
  }
  .pool > div + div {
    border-left: 1px solid var(--rule);
  }
  small,
  p {
    color: var(--muted);
    font-size: 13px;
  }
  p {
    margin: 12px 0;
  }
  .faces {
    justify-content: center;
    gap: 0;
    padding-top: 7px;
  }
  .faces span {
    display: grid;
    place-items: center;
    background: #324e67;
    width: 27px;
    height: 27px;
    border: 1px solid var(--ink);
    border-radius: 50%;
    font-weight: 600;
    font-size: 12px;
  }
  .faces span + span {
    margin-left: -7px;
  }
  .faces span:nth-child(even) {
    background: #684e56;
  }
  @media (prefers-reduced-motion: no-preference) {
    .pool {
      animation: switch 0.2s var(--ease);
    }
    @keyframes switch {
      from {
        transform: translateY(5px);
        opacity: 0.4;
      }
    }
  }
</style>
