<script lang="ts">
  import type { Snippet } from "svelte";
  import { type Locale } from "#lib/shared/locale";
  import { provideLocale } from "./language.svelte";

  let {
    locale,

    children,
  }: {
    locale: Locale;

    children: Snippet;
  } = $props();

  provideLocale({
    get locale() {
      return locale;
    },
  });
</script>

{@render children()}
