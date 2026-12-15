<script lang="ts">
  import { productName } from "#lib/shared/brand";

  import { onMount, type Snippet } from "svelte";
  import { page } from "$app/state";
  import { onNavigate } from "$app/navigation";
  import "../app.css";
  import "#lib/styles/matchup.css";
  import AppShell from "#lib/components/app-shell.svelte";
  import AccountControl from "#lib/components/account-control-lazy.svelte";
  import LanguageProvider from "#lib/components/language-provider.svelte";
  import RefreshVisiblePage from "#lib/components/refresh-visible-page.svelte";
  import RequestClock from "#lib/components/request-clock.svelte";
  import Banner from "#lib/components/ui/banner.svelte";
  import type { LayoutData } from "./$types";

  let { data, children }: { data: LayoutData; children: Snippet } = $props();
  // Never publish invite tokens or group queries in a public preview.
  const canonical = $derived(
    data.siteUrl +
      (page.url.pathname.startsWith("/games/") || page.url.pathname === "/rules"
        ? page.url.pathname
        : "/"),
  );
  const image = $derived(`${data.siteUrl}/og.png`);

  onNavigate((navigation) =>
    import("#lib/components/navigation-motion").then((m) =>
      m.navigate(navigation),
    ),
  );

  onMount(() => {
    void import("#lib/components/interaction-hooks").then((m) => m.install());
  });
</script>

<svelte:head>
  <title>{data.title}</title>
  <meta name="description" content={data.description} />
  <meta name="application-name" content={productName} />
  <meta name="author" content={productName} />
  <meta name="keywords" content={productName + ", soccer, baseball"} />
  <link rel="canonical" href={canonical} />
  <meta name="robots" content="index, follow" />
  <meta name="googlebot" content="index, follow" />
  <meta property="og:url" content={canonical} />
  <meta property="og:title" content={productName} />
  <meta property="og:description" content={data.ogDescription} />
  <meta property="og:site_name" content={productName} />
  <meta property="og:type" content="website" />
  <meta property="og:image" content={image} />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content={productName} />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content={productName} />
  <meta name="twitter:description" content={data.twitterDescription} />
  <meta name="twitter:image" content={image} />
  <meta name="twitter:image:alt" content={productName} />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="icon" href="/icon.png" type="image/png" sizes="64x64" />
  <link rel="preconnect" href="https://www.mlbstatic.com" />
</svelte:head>

<LanguageProvider locale={data.locale}>
  <RequestClock zone={data.zone} now={data.requestTime}>
    <AppShell {accountControl}>
      {#if data.maintenance}
        <Banner class="banner-static" tone="warning"
          >{data.maintenanceMessage}</Banner
        >
      {/if}
      <RefreshVisiblePage />
      {@render children()}
    </AppShell>
  </RequestClock>
</LanguageProvider>

{#snippet accountControl()}
  <AccountControl
    authConfigured={data.account.authConfigured}
    signedIn={data.account.signedIn}
    balance={data.account.signedIn ? data.account.balance : 0}
    won={data.account.signedIn ? data.account.won : 0}
    lost={data.account.signedIn ? data.account.lost : 0}
    openCount={data.account.signedIn ? data.account.openCount : 0}
  />
{/snippet}
