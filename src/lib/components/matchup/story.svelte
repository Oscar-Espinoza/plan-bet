<script lang="ts">
  import Lock from "@lucide/svelte/icons/lock-keyhole";
  import Share from "@lucide/svelte/icons/share";
  import Download from "@lucide/svelte/icons/download";
  import type { GameCommentView as Comment } from "#lib/shared/comment-view";
  import type { MatchView } from "#lib/shared/game-view";
  import { stickers } from "#lib/shared/reactions";
  import { useTranslation } from "../language.svelte";
  import Sheet from "../sheet.svelte";
  import { makeStory } from "./story-card";
  import { total } from "./comment-counts";
  let {
    comments,
    viewerId,
    view,
    close,
  }: {
    comments: Comment[];
    viewerId: string;
    view: MatchView;
    close: () => void;
  } = $props();
  const i18n = useTranslation();
  const es = $derived(i18n.locale === "es");
  const pair = $derived(
    comments.filter((c) => c.userId === viewerId && !c.parentCommentId),
  );
  const top = $derived(
    comments.reduce((a, b) => (total(b) > total(a) ? b : a)),
  );
  let mode = $state<number>();
  const choice = $derived(mode ?? (pair.length === 2 ? 0 : 1));
  let selected = $state("");
  const items = $derived(
    choice === 0
      ? pair
      : [choice === 1 ? top : (comments.find((c) => c.id === selected) ?? top)],
  );
  let image = $state<{ file: File; url: string; native: boolean }>();
  let failed = $state(false);
  $effect(() => {
    let cancelled = false,
      url = "";
    image = undefined;
    failed = false;
    const names = comments.flatMap((c) =>
      c.authorName ? [c.authorName, ...c.authorName.split(/\s+/)] : [],
    );
    void makeStory(view, items, names, es)
      .then((file) => {
        if (cancelled) return;
        url = URL.createObjectURL(file);
        image = {
          file,
          url,
          native:
            !!navigator.share && !!navigator.canShare?.({ files: [file] }),
        };
      })
      .catch(() => {
        if (!cancelled) failed = true;
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  });
  async function share() {
    if (!image) return;
    try {
      await navigator.share({ files: [image.file] });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError") && image)
        image.native = false;
    }
  }
</script>

<Sheet title={es ? "Compartir" : "Share"} {close}>
  <div class="preview">
    {#if image}<img
        src={image.url}
        alt={es ? "Historia" : "Story"}
        width="1080"
        height="1920"
      />
    {:else if failed}{es
        ? "No se pudo crear la imagen"
        : "Couldn’t create image"}{:else}…{/if}
  </div>
  <div class="options">
    {#each es ? ["Mis comentarios", "Más reacciones", "Elegir uno"] : ["My comments", "Most reactions", "Choose one"] as title, i (i)}
      <button
        disabled={i === 0 && pair.length !== 2}
        aria-pressed={choice === i}
        onclick={() => (mode = i)}>{title}</button
      >
    {/each}
  </div>
  {#if choice === 2}
    <select
      aria-label={es ? "Comentario" : "Comment"}
      value={selected || top.id}
      onchange={(e) => (selected = e.currentTarget.value)}
    >
      {#each comments as m (m.id)}<option value={m.id}
          >{m.authorName} · {m.body ||
            (m.gif !== null ? stickers[m.gif] : "")}</option
        >{/each}
    </select>
  {/if}
  <p>
    <Lock size={18} /><span
      >{es
        ? "Este grupo es privado. La imagen puede salir del grupo. Ocultamos nombres y fotos. Revisá el texto antes de compartir."
        : "This group is private. The image can leave the group. Names and photos are hidden. Check the text before sharing."}</span
    >
  </p>
  {#if image?.native}<button class="action" onclick={share}
      ><Share size={17} />{es ? "Compartir" : "Share"}</button
    >{/if}
  {#if image}
    <!-- eslint-disable svelte/no-navigation-without-resolve -- local blob download -->
    <a href={image.url} download="story.png" class:action={!image.native}
      ><Download size={17} />{es ? "Descargar imagen" : "Download image"}</a
    >{/if}
  <!-- eslint-enable svelte/no-navigation-without-resolve -->
  <small
    >{es
      ? "Subila desde tu galería a Instagram Stories o TikTok."
      : "Upload from your gallery to Instagram Stories or TikTok."}</small
  >
</Sheet>

<style>
  .preview {
    margin: auto;
    aspect-ratio: 9/16;
    height: min(43dvh, 440px);
    max-width: 100%;
    border-radius: 16px;
    overflow: clip;
    border: 1px solid var(--rule-strong);
  }
  .options {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 5px;
    margin: 12px 0;
  }
  button,
  select {
    background: var(--slat);
    font-weight: 600;
    border: 1px solid var(--rule-strong);
    border-radius: 12px;
    min-height: 46px;
    font-size: 13px;
    color: var(--chalk);
  }
  button:disabled {
    opacity: 0.5;
  }
  button[aria-pressed="true"] {
    border-color: var(--club);
    color: var(--club);
  }
  select {
    width: 100%;
    padding-inline: 10px;
    text-overflow: ellipsis;
  }
  p,
  a,
  .action {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 13px;
    color: var(--muted);
    margin: 12px 0;
  }
  p :global(svg) {
    flex: none;
  }
  a,
  .action {
    justify-content: center;
    width: 100%;
    font-weight: 650;
  }
  .action {
    background: var(--club);
    color: var(--ink);
    border-radius: 12px;
    min-height: 46px;
    font-size: 16px;
  }
  small {
    text-align: center;
    display: block;
    color: var(--muted);
    font-size: 12px;
  }
</style>
