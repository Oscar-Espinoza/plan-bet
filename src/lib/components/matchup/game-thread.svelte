<script lang="ts">
  import { onMount, tick } from "svelte";
  import { matchday } from "#lib/state/store.svelte";
  import { refreshAll } from "$app/navigation";
  import Flame from "@lucide/svelte/icons/flame";
  import Help from "@lucide/svelte/icons/circle-help";
  import Lock from "@lucide/svelte/icons/lock-keyhole";
  import Reply from "@lucide/svelte/icons/reply";
  import SmilePlus from "@lucide/svelte/icons/smile-plus";
  import ArrowUp from "@lucide/svelte/icons/arrow-up";
  import Share from "@lucide/svelte/icons/share";
  import X from "@lucide/svelte/icons/x";
  import Check from "@lucide/svelte/icons/circle-check";
  import type {
    CommentThreadView,
    GameCommentView as Comment,
  } from "#lib/shared/comment-view";
  import type { MatchView } from "#lib/shared/game-view";
  import {
    quickKinds,
    stickers,
    symbols,
    type ReactionKind,
  } from "#lib/shared/reactions";
  import { useTranslation } from "../language.svelte";
  import { reducedMotion } from "../motion";
  import Sheet from "../sheet.svelte";
  import TeamLogo from "../team-logo.svelte";
  import { total } from "./comment-counts";
  import Story from "./story.svelte";
  let {
    routeId,
    thread,
    viewerId,
    view,
    active,
  }: {
    routeId: string;
    thread: CommentThreadView;
    viewerId: string;
    view: MatchView;
    active: boolean;
  } = $props();
  const i18n = useTranslation();
  let mounted = false;
  onMount(() => {
    mounted = true;
  });
  function animateArrival(node: HTMLElement) {
    if (mounted && active) node.classList.add("arrived");
  }
  function searchKey(value: string) {
    return value
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .replace(/(.)\1+/gu, "$1");
  }
  const tr = (en: string, es: string) => (i18n.locale === "es" ? es : en);
  const kinds: ReactionKind[] = [...quickKinds, "shame", "slander"];
  const phases = ["before", "after"] as const;
  const time = $derived(
    new Intl.DateTimeFormat(i18n.locale === "es" ? "es-AR" : "en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: i18n.locale === "es" ? "h23" : undefined,
    }),
  );
  const phase = $derived(thread.postingPhase);
  const result = $derived(view.timing.result);
  let reply = $state<Comment>();
  let input = $state<HTMLTextAreaElement>();
  let error = $state("");
  let busy = $state(false);
  let sending = $state(false);
  let modal = $state<"gif" | "emoji" | "help" | "story" | "react">();
  let target = $state<Comment>();
  let search = $state("");
  let drafts = $state<Record<string, { body: string; gif?: number }>>({});
  const key = $derived(phase + ":" + (reply?.id ?? "main"));
  const draft = $derived(drafts[key] ?? { body: "" });
  let local = $state<Comment[]>([]);
  const comments = $derived([
    ...thread.comments,
    ...local.filter((c) => !thread.comments.some((m) => m.id === c.id)),
  ]);
  const byId = $derived(new Map(comments.map((m) => [m.id, m])));
  const mine = $derived(
    comments.filter((m) => m.phase === phase && m.userId === viewerId),
  );
  const own = $derived(mine.find((m) => !m.parentCommentId));
  const answered = $derived(new Set(mine.map((m) => m.replyToCommentId)));
  const history = $derived.by(() => {
    const roots: Comment[] = [];
    const replies: Record<string, Comment[]> = {};
    for (const m of comments) {
      if (m.parentCommentId && byId.get(m.parentCommentId)?.phase === m.phase)
        (replies[m.parentCommentId] ??= []).push(m);
      else roots.push(m);
    }
    return { roots, replies };
  });
  let expanded = $state(false);
  let changed = $state<Record<string, Comment>>({});
  let playing = $state("");
  let prior: string | null | undefined;
  $effect(() => {
    if (prior !== phase) {
      reply = undefined;
      error = "";
      prior = phase;
    }
  });
  $effect(() => {
    if (!active) modal = undefined;
  });
  $effect(() => {
    const payload = thread.comments;
    if (payload) changed = {};
  });
  $effect(() => {
    const field = input;
    const value = draft.body;
    if (field && active) {
      field.style.height = "auto";
      field.style.height =
        (value ? Math.min(124, field.scrollHeight) : 24) + "px";
    }
  });
  $effect(() => {
    const suggestion = matchday.commentDraft;
    if (!active || !suggestion || suggestion.groupId !== thread.groupId) return;
    matchday.clearCommentDraft();
    if (!phase || own || sending) return;
    reply = undefined;
    drafts[phase + ":main"] = { body: suggestion.text };
  });
  function author(c: Comment) {
    return c.authorName || i18n.t("A member");
  }
  function pick(name: string) {
    return /^home$/i.test(name)
      ? view.identity.homeTeam
      : /^away$/i.test(name)
        ? view.identity.awayTeam
        : i18n.t(name);
  }
  function excerpt(c: Comment) {
    return c.body || (c.gif !== null ? stickers[c.gif] : "");
  }
  function update(body: string, gif?: number) {
    drafts[key] = { body, gif };
  }
  function close() {
    modal = undefined;
    search = "";
  }
  function startReply(c?: Comment) {
    reply = c;
    error = "";
    void tick().then(() => input?.focus({ preventScroll: true }));
  }
  async function post() {
    if (
      sending ||
      !phase ||
      (!reply && own) ||
      (!draft.body.trim() && draft.gif === undefined)
    )
      return;
    const slot = key;
    sending = true;
    error = "";
    try {
      const res = await fetch(
        "/api/games/" + encodeURIComponent(routeId) + "/comments",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...draft,
            groupId: thread.groupId,
            phase,
            parentCommentId: reply?.id,
          }),
        },
      );
      const payload = await res.json();
      if (!res.ok) {
        error = i18n.t(
          payload.error?.message ||
            "The comment did not go through. Try again.",
        );
        void refreshAll();
        return;
      }
      const saved: Comment = payload.data.comment;
      local.push(saved);
      delete drafts[slot];
      if (key === slot) reply = undefined;
      void refreshAll();
    } catch {
      error = i18n.t("The comment did not go through. Try again.");
    } finally {
      sending = false;
    }
  }
  function tally(m: Comment, k: ReactionKind) {
    if (k === "shame" || k === "slander")
      return {
        count: k === "shame" ? m.shameVotes : m.slanderVotes,
        mine: m.viewerVoted.includes(k),
      };
    return m.reactions.find((r) => r.kind === k) ?? { count: 0, mine: false };
  }
  function permanent(k: ReactionKind) {
    return k === "shame" || k === "slander";
  }
  function blocked(m: Comment, k: ReactionKind) {
    return (
      permanent(k) &&
      (m.userId === viewerId ||
        thread.viewerSelectionLabel === m.authorSelectionLabel ||
        tally(m, k).mine)
    );
  }
  function label(k: ReactionKind) {
    return k === "shame"
      ? tr("Shame", "Vergüenza")
      : k === "slander"
        ? tr("Slander", "Burla")
        : symbols[k];
  }
  async function react(m: Comment, k: ReactionKind) {
    if (busy || blocked(m, k)) return;
    busy = true;
    close();
    error = "";
    const { mine, count } = tally(m, k);
    const next = { ...m };
    if (k === "shame" || k === "slander") {
      next.viewerVoted = [...m.viewerVoted, k];
      if (k === "shame") next.shameVotes++;
      else next.slanderVotes++;
    } else
      next.reactions = [
        ...m.reactions.filter((r) => r.kind !== k),
        { kind: k, mine: !mine, count: count + (mine ? -1 : 1) },
      ];
    changed[m.id] = next;
    try {
      const res = await fetch("/api/comments/" + m.id + "/votes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          permanent(k) ? { kind: k } : { kind: k, active: !mine },
        ),
      });
      if (!res.ok) throw new Error();
      await refreshAll();
    } catch {
      changed[m.id] = m;
      error = tr(
        "Couldn’t update the reaction.",
        "No se pudo guardar la reacción.",
      );
    } finally {
      busy = false;
    }
  }
</script>

{#snippet message(item: Comment, nested = false)}
  {@const m = changed[item.id] ?? item}
  {@const hot = total(m) >= 8 || (history.replies[m.id]?.length ?? 0) >= 2}
  {@const to = m.replyToCommentId ? byId.get(m.replyToCommentId) : undefined}
  {@const hue =
    (m.userId.charCodeAt(0) * 13 + m.userId.charCodeAt(1) * 7) % 360}
  <article
    use:animateArrival
    class:hot={hot && !nested}
    class:nested
    class:mine={m.userId === viewerId}
    id={"message-" + m.id}
    style:--hue={hue}
  >
    <div class="avatar" aria-hidden="true">
      {author(m).slice(0, 2).toUpperCase()}
    </div>
    <div class="voice">
      {#if to && to.phase !== m.phase}<div class="quote">
          ↳ {author(to)} · {excerpt(to)}
        </div>{/if}
      <div class="by">
        <b>{author(m)}</b>{#if !nested}<span
            >{pick(m.authorSelectionLabel)}</span
          >{/if}<time datetime={m.createdAt}
          >{time.format(new Date(m.createdAt))}</time
        >{#if hot && total(m)}<strong><Flame size={14} />{total(m)}</strong
          >{/if}
      </div>
      <div class="words">
        {#if m.gif !== null}
          <button
            class="sticker"
            class:alone={!m.body}
            onclick={() => {
              playing = "";
              void tick().then(() => (playing = m.id));
            }}
          >
            <picture
              ><source
                media="(prefers-reduced-motion: reduce)"
                srcset={"/gifs/" + m.gif + ".webp"}
              /><img
                width="108"
                height="76"
                loading="lazy"
                src={"/gifs/" +
                  m.gif +
                  (playing === m.id && !reducedMotion() ? ".gif" : ".webp")}
                alt={stickers[m.gif]}
              /></picture
            >
          </button>
        {/if}
        {#if to && to.parentCommentId && to.phase === m.phase}<span
            >@{author(to)}
          </span>{/if}{m.body}
      </div>
      <div class="pile">
        {#each kinds
          .filter((k) => tally(m, k).count > 0)
          .sort((a, b) => tally(m, b).count - tally(m, a).count) as k (k)}
          {@const r = tally(m, k)}
          <button
            class="rx"
            aria-label={label(k) + " · " + r.count}
            aria-pressed={r.mine}
            disabled={blocked(m, k)}
            onclick={() => react(m, k)}
          >
            {#key r.count}<span use:animateArrival>{symbols[k]}</span
              >{/key}{r.count}
          </button>
        {/each}
        <button
          aria-label={tr("Add reaction", "Agregar reacción")}
          onclick={() => {
            target = m;
            modal = "react";
          }}><SmilePlus size={18} /></button
        >
        {#if phase && m.userId !== viewerId}
          <button
            class:chosen={reply?.id === m.id}
            disabled={sending || answered.has(m.id)}
            onclick={() => startReply(reply?.id === m.id ? undefined : m)}
            ><Reply size={14} />{answered.has(m.id)
              ? tr("Replied", "Respondiste")
              : reply?.id === m.id
                ? i18n.t("Cancel")
                : tr("Reply", "Responder")}</button
          >
        {/if}
      </div>
    </div>
  </article>
{/snippet}
<section class="stream" id={active ? "group-discussion" : undefined}>
  <header>
    <div>
      <h2>{tr("Comments", "Comentarios")} <small>{comments.length}</small></h2>
      <span><Lock size={13} />{thread.groupName}</span>
    </div>
    {#if phase === "after" && result && comments.length}
      <button onclick={() => (modal = "story")}
        ><Share size={16} />{tr("Share", "Compartir")}</button
      >
    {/if}
    <button
      aria-label={tr("Comment rules", "Reglas de comentarios")}
      onclick={() => (modal = "help")}><Help size={18} /></button
    >
  </header>
  {#each phases as moment (moment)}
    {#if moment === "before" || phase === "after"}
      {@const before = moment === "before"}
      {@const list = history.roots.filter((c) => c.phase === moment)}
      {@const folded = before && phase === "after" && !expanded}
      <div use:animateArrival class:unlock={!before}>
        {#if !before && result}
          <div class="whistle">
            <TeamLogo src={view.identity.homeTeamLogo} />{result.homeScore} – {result.awayScore}<TeamLogo
              src={view.identity.awayTeamLogo}
            />
          </div>
        {/if}
        <div class="moment">
          {before ? tr("Before", "Antes") : tr("After", "Después")}<i></i>{view
            .identity.competition}
        </div>
        {#each folded ? list.slice(0, 1) : list as root (root.id)}
          <div class="branch">
            {@render message(root)}
            {#if !folded}
              {#each history.replies[root.id] ?? [] as child (child.id)}
                {@render message(child, true)}
              {/each}
            {/if}
          </div>
        {:else}
          <p class="empty">
            {before
              ? phase === "before"
                ? tr("Who’s calling it first?", "¿Quién se anima primero?")
                : tr("No comments before kickoff.", "Nadie comentó antes.")
              : tr("How did that go?", "¿Y ahora qué decís?")}
          </p>
        {/each}
        {#if before && phase === "after" && comments.filter((c) => c.phase === "before").length > 1}
          <button class="older" onclick={() => (expanded = !expanded)}
            >{expanded
              ? tr("Show less", "Ver menos")
              : tr("Show all before kickoff", "Ver todos los de antes")} · {comments.filter(
              (c) => c.phase === "before",
            ).length}</button
          >
        {/if}
      </div>
    {/if}
  {/each}
  <div class="dock">
    {#if error}<p role="alert">{error}</p>{/if}
    {#if !phase}<p>
        {tr(
          "Comments reopen at full time.",
          "Los comentarios vuelven al final del partido.",
        )}
      </p>
    {:else if own && !reply}<button
        class="posted"
        onclick={() => {
          document.getElementById("message-" + own?.id)?.scrollIntoView({
            block: "center",
            behavior: reducedMotion() ? "instant" : "smooth",
          });
        }}
      >
        <Check size={16} />{tr(
          "Already posted · reply to someone",
          "Ya comentaste · respondé a alguien",
        )}
      </button>
    {:else}
      {#if reply}<div class="answer">
          <Reply size={18} />
          <div>
            <b>{tr("Replying to", "Respondiendo a")} {author(reply)}</b><small
              >{excerpt(reply)}</small
            >
          </div>
          <button
            disabled={sending}
            onclick={() => startReply()}
            aria-label={i18n.t("Cancel reply")}><X size={20} /></button
          >
        </div>{/if}
      {#if draft.gif !== undefined}<button
          disabled={sending}
          aria-label={tr("Remove GIF", "Quitar GIF")}
          onclick={() => update(draft.body)}
          ><img
            src={"/gifs/" + draft.gif + ".webp"}
            width="70"
            height="49"
            alt={stickers[draft.gif]}
          /><X size={16} /></button
        >{/if}
      {@const hint = reply
        ? tr("Reply to ", "Respondé a ") + author(reply) + "…"
        : phase === "before"
          ? tr("Leave your comment…", "Dejá tu comentario…")
          : tr("What do you say now?", "¿Qué decís ahora?")}
      <form
        onsubmit={(e) => {
          e.preventDefault();
          void post();
        }}
      >
        <button type="button" disabled={sending} onclick={() => (modal = "gif")}
          ><b>GIF</b></button
        >

        <textarea
          rows="1"
          bind:this={input}
          value={draft.body}
          disabled={sending}
          placeholder={hint}
          aria-label={hint}
          maxlength="280"
          oninput={(e) => update(e.currentTarget.value, draft.gif)}
          onkeydown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.isComposing &&
              matchMedia("(pointer:fine)").matches
            ) {
              e.preventDefault();
              void post();
            }
          }}></textarea>
        <button
          type="button"
          disabled={sending}
          aria-label={tr("Add emoji", "Agregar emoji")}
          onclick={() => (modal = "emoji")}><SmilePlus size={20} /></button
        >
        <button
          type="submit"
          aria-label={tr("Send", "Enviar")}
          disabled={sending || (!draft.body.trim() && draft.gif === undefined)}
          ><ArrowUp size={20} /></button
        >
      </form>
    {/if}
  </div>
</section>
{#if active && modal === "story"}
  <Story {comments} {view} {viewerId} {close} />
{:else if active && modal}
  <Sheet
    title={modal === "gif"
      ? tr("Pick a GIF", "Elegí un GIF")
      : modal === "react"
        ? tr("Reactions", "Reacciones")
        : modal === "help"
          ? tr("Comments", "Comentarios")
          : "Emoji"}
    {close}
  >
    {#if modal === "help"}
      <p>
        {tr(
          "Private to this group. Post once before kickoff and once after full time. In each phase you can also reply once to every message from someone else.",
          "Solo para este grupo. Dejá un comentario antes del partido y otro después. En cada etapa también podés responder una vez a cada mensaje de otra persona.",
        )}
      </p>
    {:else if modal === "gif"}
      <input
        type="search"
        bind:value={search}
        placeholder={tr("Search GIFs", "Buscar un GIF…")}
        aria-label={tr("Search GIFs", "Buscar un GIF")}
      />
      <div class="gallery">
        {#each stickers as title, id (id)}
          {#if searchKey(title).includes(searchKey(search))}<button
              onclick={() => {
                update(draft.body, id);
                close();
              }}
              ><picture
                ><source
                  media="(prefers-reduced-motion: reduce)"
                  srcset={"/gifs/" + id + ".webp"}
                /><img
                  width="130"
                  height="91"
                  loading="lazy"
                  alt={title}
                  src={"/gifs/" + id + ".gif"}
                /></picture
              ></button
            >{/if}
        {/each}
      </div>
    {:else if modal === "emoji"}
      <div class="palette">
        {#each ["😂", "🤡", "⚾", "⚽", "🤝", "🔥", "👀", "🫣", "💀", "🧂", "🥶", "🤣"] as emoji (emoji)}<button
            disabled={draft.body.length + emoji.length > 280}
            onclick={() => {
              update(draft.body + emoji, draft.gif);
              close();
              input?.focus({ preventScroll: true });
            }}>{emoji}</button
          >{/each}
      </div>
    {:else if target}
      {@const selected = target}
      <p class="quote">{author(selected)} · {excerpt(selected)}</p>
      <div class="palette">
        {#each kinds as k (k)}
          <button
            class:long={permanent(k)}
            disabled={blocked(selected, k)}
            aria-pressed={tally(selected, k).mine}
            onclick={() => react(selected, k)}
            >{symbols[k]}{#if permanent(k)}<small>{label(k)}</small
              >{/if}</button
          >
        {/each}
      </div>
      <p class="note">
        {tr(
          "Shame and Slander are permanent votes for opposing picks only.",
          "Vergüenza y Burla son votos permanentes. Solo para quienes eligieron distinto.",
        )}
      </p>
    {/if}
  </Sheet>
{/if}

<style>
  .stream {
    min-width: 0;
    overflow-wrap: anywhere;
    color: var(--chalk);
    font: 400 16px/1.33 var(--font-body);
  }
  header,
  header span,
  button,
  .by,
  .by strong,
  .pile,
  .moment,
  .answer,
  form,
  .dock p,
  .whistle {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  header {
    justify-content: space-between;
    margin-bottom: 20px;
  }
  header > div {
    flex: 1;
    min-width: 0;
  }
  header span,
  .by time,
  .by span,
  small,
  .note,
  .empty {
    color: var(--muted);
    font-size: 12px;
  }
  h2 {
    font: 750 24px/1.2 var(--font-display);
    letter-spacing: -0.04em;
    margin-bottom: 4px;
  }
  h2 small {
    font-size: 15px;
  }
  button {
    cursor: pointer;
    justify-content: center;
    min-height: 36px;
    min-width: 36px;
    color: var(--muted);
    font-size: 13px;
    font-weight: 600;
  }
  button:disabled {
    cursor: default;
  }
  button:not(:disabled):hover,
  .chosen,
  .mine .by b {
    color: var(--club);
  }
  .moment {
    color: var(--muted);
    font: 700 11px var(--font-display);
    letter-spacing: 0.11em;
    text-transform: uppercase;
    margin: 12px 0 16px;
    gap: 12px;
  }
  .moment i,
  .whistle::before,
  .whistle::after {
    height: 1px;
    flex: 1;
    background: var(--rule);
    content: "";
  }
  .branch {
    margin-bottom: 20px;
  }
  article {
    display: grid;
    grid-template-columns: 38px minmax(0, 1fr);
    position: relative;
    gap: 10px;
  }
  .avatar {
    display: grid;
    place-items: center;
    background: hsl(var(--hue) 38% 25%);
    color: hsl(var(--hue) 75% 87%);
    border: 1px solid hsl(var(--hue) 38% 46%);
    border-radius: 50%;
    width: 38px;
    height: 38px;
    font-weight: 700;
    font-size: 13px;
  }
  .by {
    flex-wrap: wrap;
    line-height: 1.35;
  }
  .by b {
    font: 700 16px var(--font-display);
    color: hsl(var(--hue) 80% 80%);
  }
  .by strong {
    color: #ffbc85;
    font: 650 12px var(--font-body);
    gap: 2px;
  }
  .words {
    margin: 4px 0;
    white-space: pre-line;
  }
  .words span {
    color: #aacff5;
  }
  .hot .words {
    font: 700 clamp(19px, 5vw, 23px)/1.14 var(--font-display);
    letter-spacing: -0.035em;
  }
  .pile {
    flex-wrap: wrap;
    gap: 3px 6px;
  }
  .rx {
    min-height: 29px;
    padding: 2px 7px 2px 3px;
    border: 1px solid #35495c;
    background: #1a2c3c;
    border-radius: 30px;
    font: 600 12px var(--font-body);
    color: var(--chalk);
  }
  .rx span {
    font-size: 17px;
  }
  .rx[aria-pressed="true"],
  .palette button[aria-pressed="true"] {
    border-color: var(--club);
    background: #303f31;
  }
  .nested {
    grid-template-columns: 26px minmax(0, 1fr);
    margin: 9px 0 0 46px;
    gap: 8px;
  }
  .nested::before {
    position: absolute;
    left: -28px;
    top: -10px;
    width: 25px;
    height: 24px;
    border: solid #354a60;
    border-width: 0 0 1px 1px;
    border-radius: 0 0 0 15px;
    content: "";
  }
  article:has(+ .nested)::after {
    content: "";
    position: absolute;
    left: 18px;
    top: 41px;
    bottom: -1px;
    border-left: 1px solid #354a60;
  }
  .nested:has(+ .nested)::after {
    left: -28px;
    top: 2px;
  }
  .nested .avatar {
    width: 26px;
    height: 26px;
    font-size: 10px;
  }
  .nested .by b {
    font-size: 14px;
  }
  .sticker {
    float: right;
    transform: rotate(-5deg);
    width: min(43%, 108px);
    margin: 2px 4px 5px 9px;
  }
  img {
    border-radius: 10px;
  }
  .sticker.alone {
    float: none;
    margin: 5px 2px;
  }
  .sticker img {
    border: 2px solid var(--chalk);
  }
  .quote,
  .answer small {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--muted);
    font-size: 13px;
  }
  .quote {
    padding: 4px 0;
  }
  .older {
    margin: -9px 0 16px 46px;
  }
  .empty {
    margin: 20px 0;
    font-size: 15px;
  }
  .whistle {
    font: 500 22px var(--font-mono);
    gap: 12px;
    margin-top: 18px;
  }
  .whistle :global(.team-logo) {
    width: 28px;
    height: 28px;
  }
  .dock {
    position: sticky;
    bottom: 0;
    background: var(--ink);
    padding: 10px 0;
    border-top: 1px solid var(--rule);
    z-index: 3;
  }
  .dock p,
  .dock .posted {
    width: 100%;
    font-size: 14px;
    color: var(--muted);
    min-height: 42px;
    justify-content: center;
  }
  .dock [role="alert"] {
    color: #ffb9c0;
  }
  .answer {
    padding: 0 5px 9px;
    color: var(--muted);
    font-size: 13px;
  }
  .answer div {
    flex: 1;
    min-width: 0;
  }
  form {
    border: 1px solid var(--rule-strong);
    background: var(--slat-raised);
    border-radius: 26px;
    padding: 6px;
    align-items: flex-end;
    gap: 3px;
  }
  form:focus-within {
    border-color: #8ba4be;
  }
  form button b {
    font-size: 11px;
    padding: 0 3px;
    border: 1px solid currentColor;
    border-radius: 5px;
  }
  textarea {
    min-width: 0;
    flex: 1;
    outline: none;
    resize: none;
    background: none;
    line-height: 24px;
    padding: 0;
    margin: 6px 1px;
    max-height: 124px;
    color: var(--chalk);
    font-size: 16px;
  }
  form button[type="submit"] {
    background: var(--club);
    color: var(--ink);
    border-radius: 50%;
  }
  form button[type="submit"]:disabled {
    background: var(--rule-strong);
    color: var(--muted);
  }
  .gallery,
  .palette {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
    margin: 12px 0;
  }
  .palette {
    grid-template-columns: repeat(6, 1fr);
  }
  .palette button {
    font-size: 22px;
    border: 1px solid var(--rule);
    border-radius: 14px;
    min-height: 48px;
  }
  .palette button.long {
    grid-column: span 3;
  }
  .palette button:disabled {
    opacity: 0.55;
  }
  input {
    width: 100%;
    border: 1px solid var(--rule-strong);
    padding: 10px 14px;
    border-radius: 12px;
    font-size: 16px;
  }
  @media (prefers-reduced-motion: no-preference) {
    .rx span:global(.arrived) {
      animation: pop 0.24s var(--ease);
    }
    .nested:global(.arrived),
    .answer {
      animation: reply 0.22s var(--ease);
    }
    .unlock:global(.arrived) {
      animation: unlock 0.34s var(--ease);
    }
    @keyframes pop {
      0% {
        transform: scale(0.65);
      }
      60% {
        transform: scale(1.24);
      }
    }
    @keyframes reply {
      from {
        transform: translateX(-9px);
        opacity: 0;
      }
    }
    @keyframes unlock {
      from {
        transform: translateY(10px);
        opacity: 0.1;
      }
    }
  }
</style>
