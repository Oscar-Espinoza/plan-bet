<script lang="ts">
  import { onMount, type Snippet } from "svelte";
  import X from "@lucide/svelte/icons/x";
  import { useTranslation } from "./language.svelte";
  let {
    title,
    close,
    children,
  }: { title: string; close: () => void; children: Snippet } = $props();
  let dialog: HTMLDialogElement;
  const i18n = useTranslation();
  onMount(() => {
    dialog.showModal();
    dialog.querySelector("h2")?.focus({ preventScroll: true });
    return () => dialog.close();
  });
</script>

<dialog
  bind:this={dialog}
  aria-label={title}
  oncancel={close}
  onpointerdown={(e) => {
    if (e.target === dialog) close();
  }}
>
  <div class="inside">
    <header>
      <h2 tabindex="-1">{title}</h2>
      <button type="button" aria-label={i18n.t("Close")} onclick={close}
        ><X size={21} /></button
      >
    </header>
    {@render children()}
  </div>
</dialog>

<style>
  dialog {
    background: var(--slat);
    color: var(--chalk);
    padding: 0;
    border: 1px solid var(--rule-strong);
    width: min(100%, 460px);
    max-width: 100%;
    max-height: 94dvh;
    margin: auto auto 0;
    border-radius: 24px 24px 0 0;
    overscroll-behavior: contain;
    animation: sheet 0.24s var(--ease);
  }
  dialog::backdrop {
    background: #02070cbd;
  }
  .inside {
    padding: 10px 16px max(16px, env(safe-area-inset-bottom));
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 6px;
  }
  h2 {
    outline: none;
    font: 750 22px var(--font-display);
    letter-spacing: -0.035em;
  }
  button {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-right: -4px;
    color: var(--muted);
  }
  @media (min-width: 650px) {
    dialog {
      margin: auto;
      border-radius: 22px;
    }
  }
  @keyframes sheet {
    from {
      transform: translateY(16%);
      opacity: 0.2;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    dialog {
      animation: none;
    }
  }
</style>
