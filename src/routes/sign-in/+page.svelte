<script lang="ts">
  import { productName } from "#lib/shared/brand";

  import { tick } from "svelte";
  import { createAuthClient } from "better-auth/svelte";
  import { emailOTPClient } from "better-auth/client/plugins";
  import Breadcrumb from "#lib/components/breadcrumb.svelte";
  import Banner from "#lib/components/ui/banner.svelte";
  import Button from "#lib/components/ui/button.svelte";
  import StatusTag from "#lib/components/ui/status-tag.svelte";
  import SubmitButton from "#lib/components/ui/submit-button.svelte";
  import { useTranslation } from "#lib/components/language.svelte";
  import type { PageData } from "./$types";

  let { data }: { data: PageData } = $props();

  const i18n = useTranslation();
  const authClient = createAuthClient({ plugins: [emailOTPClient()] });

  const ERROR_MESSAGE: Record<string, string> = {
    account_not_linked:
      "Google could not be linked to your existing account. Sign in with an email code to the same address instead.",
    OAuthAccountNotLinked:
      "Google could not be linked to your existing account. Sign in with an email code to the same address instead.",
    AccessDenied: "Sign-in was cancelled or refused by the provider.",
    access_denied: "Sign-in was cancelled or refused by the provider.",
    Configuration: "Sign-in is misconfigured in this environment.",
  };
  const FALLBACK_ERROR_MESSAGE = "Sign-in did not complete. Try again.";

  const CODE_ERROR: Record<string, string> = {
    INVALID_OTP: "That code is not right. Check it and try again.",
    OTP_EXPIRED: "That code has expired. Send a new one.",
    TOO_MANY_ATTEMPTS: "Too many wrong tries. Send a new code.",
    TOO_MANY_CODE_REQUESTS:
      "Too many codes requested for now. Try again in an hour.",
    INVALID_EMAIL: "Enter a valid email address.",
  };
  const CODE_FALLBACK = "Something went wrong. Try again.";

  let step = $state<"email" | "code">("email");
  let email = $state("");
  let code = $state("");
  let pending = $state(false);
  let error = $state("");
  let notice = $state("");
  let attempt = $state(0);
  let codeInput = $state<HTMLInputElement | null>(null);
  let emailInput = $state<HTMLInputElement | null>(null);

  const hasGoogle = $derived(data.providers.includes("google"));
  const available = $derived(hasGoogle || data.emailCode);

  function errorText(failure: { code?: string; status?: number } | null) {
    if (!failure) return CODE_FALLBACK;
    if (failure.code && CODE_ERROR[failure.code])
      return CODE_ERROR[failure.code];
    if (failure.status === 429) return CODE_ERROR.TOO_MANY_CODE_REQUESTS;
    return CODE_FALLBACK;
  }

  function show(next: { error?: string; notice?: string }) {
    error = next.error ?? "";
    notice = next.notice ?? "";
    attempt += 1;
  }

  async function signInWithGoogle() {
    await authClient.signIn.social({
      provider: "google",
      callbackURL: data.callbackUrl,
      errorCallbackURL: `/sign-in?callbackUrl=${encodeURIComponent(data.callbackUrl)}`,
    });
  }

  async function sendCode(event?: SubmitEvent) {
    event?.preventDefault();
    if (pending) return;
    const address = email.trim();
    if (!address) {
      show({ error: "Enter a valid email address." });
      emailInput?.focus();
      return;
    }
    pending = true;
    const { error: failure } = await authClient.emailOtp.sendVerificationOtp({
      email: address,
      type: "sign-in",
    });
    pending = false;
    if (failure) {
      show({ error: errorText(failure) });
      return;
    }
    const resent = step === "code";
    step = "code";
    code = "";
    show({ notice: resent ? "A new code is on its way." : "" });
    await tick();
    codeInput?.focus();
  }

  async function verifyCode(event: SubmitEvent) {
    event.preventDefault();
    if (pending) return;
    const otp = code.replace(/\D/g, "");
    if (otp.length !== 6) {
      show({ error: "Enter the 6-digit code from the email." });
      return;
    }
    pending = true;
    const { error: failure } = await authClient.signIn.emailOtp({
      email: email.trim(),
      otp,
    });
    if (failure) {
      pending = false;
      show({ error: errorText(failure) });
      return;
    }
    // A full load so every server-rendered surface sees the new session.
    window.location.assign(data.callbackUrl);
  }

  async function changeEmail() {
    step = "email";
    code = "";
    show({});
    await tick();
    emailInput?.focus();
  }
</script>

<svelte:head>
  <title>{data.title} · {productName}</title>
</svelte:head>

<header class="page-heading">
  <Breadcrumb items={[{ label: i18n.t("Sign in") }]} />
  <div>
    <p class="eyebrow">{i18n.t("Account")}</p>
    <h1 class="display-title">{i18n.t("Sign in")}</h1>
    <p class="page-description">
      {i18n.t(
        "Signing in gives you a free-to-play credit ledger for the wager simulator. The rest of the workspace works without one.",
      )}
    </p>
  </div>
</header>

{#if data.error}
  <section class="panel" role="alert">
    <div class="panel-body flex items-start gap-3">
      <StatusTag tone="warning">{i18n.t("Sign-in failed")}</StatusTag>
      <p class="muted">
        {i18n.t(ERROR_MESSAGE[data.error] ?? FALLBACK_ERROR_MESSAGE)}
      </p>
    </div>
  </section>
{/if}

<section class="panel sign-in-panel" aria-labelledby="sign-in-heading">
  <div class="panel-header">
    <h2 class="panel-title" id="sign-in-heading">
      {available ? i18n.t("Choose a provider") : i18n.t("Sign-in unavailable")}
    </h2>
  </div>
  {#if available}
    <div class="panel-body sign-in-body">
      {#if hasGoogle && step === "email"}
        <form
          onsubmit={(event) => {
            event.preventDefault();
            void signInWithGoogle();
          }}
        >
          <SubmitButton
            class="w-full"
            variant={data.emailCode ? "secondary" : "primary"}
            pendingLabel={i18n.t("Redirecting…")}
          >
            <span class="google-label">
              <svg
                class="google-mark"
                viewBox="0 0 48 48"
                width="18"
                height="18"
                aria-hidden="true"
                focusable="false"
              >
                <path
                  fill="#EA4335"
                  d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                />
                <path
                  fill="#4285F4"
                  d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                />
                <path
                  fill="#FBBC05"
                  d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                />
                <path
                  fill="#34A853"
                  d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                />
              </svg>
              {i18n.t("Continue with Google")}
            </span>
          </SubmitButton>
        </form>
      {/if}

      {#if hasGoogle && data.emailCode && step === "email"}
        <p class="sign-in-or" aria-hidden="true">
          <span>{i18n.t("or")}</span>
        </p>
      {/if}

      {#if data.emailCode}
        {#if step === "email"}
          <form class="sign-in-form" onsubmit={sendCode} novalidate>
            <label for="sign-in-email" class="field-label">
              {i18n.t("Email")}
            </label>
            <input
              id="sign-in-email"
              class="field"
              type="email"
              autocomplete="email"
              inputmode="email"
              enterkeyhint="send"
              spellcheck="false"
              placeholder={i18n.t("you@example.com")}
              bind:this={emailInput}
              bind:value={email}
              required
            />
            <Button
              type="submit"
              class="w-full"
              disabled={pending}
              aria-busy={pending}
            >
              {pending ? i18n.t("Sending…") : i18n.t("Email me a code")}
            </Button>
          </form>
        {:else}
          <form class="sign-in-form" onsubmit={verifyCode} novalidate>
            <p class="muted sign-in-sent">
              {i18n.t(
                "We sent a 6-digit code to {p0}. It expires in 10 minutes.",
                {
                  p0: email.trim(),
                },
              )}
            </p>
            <label for="sign-in-code" class="field-label">
              {i18n.t("Code")}
            </label>
            <input
              id="sign-in-code"
              class="field sign-in-code"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              enterkeyhint="go"
              pattern="[0-9]*"
              placeholder="000000"
              bind:this={codeInput}
              value={code}
              oninput={(event) => {
                const digits = event.currentTarget.value
                  .replace(/\D/g, "")
                  .slice(0, 6);
                code = digits;
                event.currentTarget.value = digits;
              }}
              required
            />
            <Button
              type="submit"
              class="w-full"
              disabled={pending}
              aria-busy={pending}
            >
              {pending ? i18n.t("Signing in…") : i18n.t("Sign in")}
            </Button>
            <div class="sign-in-actions">
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onclick={() => void sendCode()}
              >
                {i18n.t("Send a new code")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onclick={() => void changeEmail()}
              >
                {i18n.t("Use a different email")}
              </Button>
            </div>
          </form>
        {/if}
        {#if error}
          {#key attempt}
            <Banner class="enter" tone="negative" role="alert"
              >{i18n.t(error)}</Banner
            >
          {/key}
        {:else if notice}
          {#key attempt}
            <Banner class="enter" tone="positive">{i18n.t(notice)}</Banner>
          {/key}
        {/if}
      {/if}
    </div>
  {:else}
    <div class="panel-body">
      <p class="muted">
        {i18n.t(
          "No sign-in provider is configured in this environment. The games board works without an account — sign-in only unlocks the free-to-play credit ledger.",
        )}
      </p>
    </div>
  {/if}
</section>

<style>
  .sign-in-panel {
    max-width: 30rem;
  }

  .sign-in-body {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .google-label {
    display: inline-flex;
    align-items: center;
    gap: 0.6rem;
  }

  .google-mark {
    flex: none;
  }

  .sign-in-or {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin: 0.25rem 0;
    color: var(--muted);
    font-size: var(--text-xs);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .sign-in-or::before,
  .sign-in-or::after {
    content: "";
    flex: 1;
    border-top: 1px solid var(--rule-strong);
  }

  .sign-in-form .field {
    margin-bottom: 0.75rem;
  }

  .sign-in-sent {
    margin-bottom: 0.75rem;
    overflow-wrap: anywhere;
  }

  .sign-in-code {
    font-family: var(--font-mono);
    font-size: 1.25rem;
    letter-spacing: 0.3em;
  }

  .sign-in-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 0.5rem;
    margin-top: 0.5rem;
  }
</style>
