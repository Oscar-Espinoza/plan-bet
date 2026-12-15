<script lang="ts">
  import Sheet from "./sheet.svelte";
  import CalendarDays from "@lucide/svelte/icons/calendar-days";
  import UsersRound from "@lucide/svelte/icons/users-round";
  import CircleUserRound from "@lucide/svelte/icons/circle-user-round";
  import Settings from "@lucide/svelte/icons/settings";
  import BookOpen from "@lucide/svelte/icons/book-open";
  import LanguageSwitch from "./language-switch.svelte";
  let open = $state(false);
  const links = [
    { href: "/", label: "Games", icon: CalendarDays },
    { href: "/groups", label: "My groups", icon: UsersRound },
    { href: "/you", label: "My profile", icon: CircleUserRound },
    { href: "/rules", label: "Rules", icon: BookOpen },
    { href: "/you?tab=settings", label: "Settings", icon: Settings },
  ];
  import { accountChip } from "#lib/state/account-chip.svelte";
  import NavigationLink from "./fast-link/navigation-link.svelte";
  import { DURATION, fade } from "./motion";
  import Button from "./ui/button.svelte";
  import { useTranslation } from "./language.svelte";

  type Props = {
    authConfigured: boolean;
    signedIn: boolean;
    balance?: number;
    won?: number;
    lost?: number;
    openCount?: number;
  };

  let {
    authConfigured,
    signedIn,
    balance = 0,
    won = 0,
    lost = 0,
    openCount = 0,
  }: Props = $props();

  const i18n = useTranslation();
  // A placement writes here before the layout load refreshes. Once the
  // server balance moves, drop the local number and show the ledger again.
  let syncedServer = $state<number | undefined>(undefined);
  $effect(() => {
    const local = accountChip.balance;
    if (!signedIn) {
      if (local !== undefined) accountChip.clear();
      return;
    }
    if (local === undefined) {
      syncedServer = balance;
      return;
    }
    if (balance !== syncedServer) {
      accountChip.clear();
      syncedServer = balance;
    }
  });
  const shownBalance = $derived(
    signedIn ? (accountChip.balance ?? balance) : balance,
  );
  let balanceNode = $state<HTMLSpanElement | null>(null);
  // Plain variable: the first run, hydration, and a server-only change never settle.
  let priorBalance: number | undefined;
  $effect(() => {
    const current = shownBalance;
    const own = accountChip.balance;
    const node = balanceNode;
    const prior = priorBalance;
    priorBalance = current;
    if (prior === undefined || prior === current) return;
    if (own === undefined || !node) return;
    // motion.ts types the defaulted third argument as the swap literal.
    fade(node, 0.6, DURATION.enter as (typeof DURATION)["swap"]);
  });
  const formattedBalance = $derived(i18n.formatNumber(shownBalance));
  const record = $derived(`${won}-${lost}`);
  const openSuffix = $derived(
    openCount > 0 ? ` · ${i18n.t("{p0} open", { p0: openCount })}` : "",
  );
</script>

{#if authConfigured}
  {#if !signedIn}
    <Button href="/sign-in" size="sm" variant="secondary">
      {i18n.t("Sign in")}
    </Button>
  {:else}
    <button
      class="who"
      aria-label={i18n.t("Open menu")}
      onclick={() => (open = true)}
      ><span bind:this={balanceNode}>{formattedBalance}</span><CircleUserRound
        size={29}
      /></button
    >
    {#if open}
      <Sheet title={i18n.t("Menu")} close={() => (open = false)}>
        <p class="fine-print">
          {formattedBalance}
          {i18n.t("credits")} · {record}{openSuffix}
        </p>
        {#each links as link (link.href)}
          {@const Icon = link.icon}
          <NavigationLink
            href={link.href}
            class="settings-row"
            onclick={() => (open = false)}
            ><span class="menu-label"
              ><Icon size={20} />{i18n.t(link.label)}</span
            ></NavigationLink
          >
        {/each}
        <div class="settings-row">{i18n.t("Language")}<LanguageSwitch /></div>
      </Sheet>
    {/if}
  {/if}
{/if}

<style>
  .who,
  .menu-label {
    display: flex;
    gap: 10px;
    align-items: center;
    min-height: 44px;
  }
  .who {
    font: 500 14px var(--font-mono);
  }
</style>
