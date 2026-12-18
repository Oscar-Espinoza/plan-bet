import { env } from "cloudflare:workers";
import { isDatabaseConfigured } from "./db/client";

function envSecret(name: string): string | undefined {
  const bindings = env as unknown as Record<string, string | undefined>;
  const fromBinding = bindings[name]?.trim();
  if (fromBinding) return fromBinding;
  return process.env[name]?.trim();
}

function hasSessionStore(): boolean {
  return Boolean(envSecret("BETTER_AUTH_SECRET")) && isDatabaseConfigured();
}

/**
 * Empty unless sign-in as a whole is configured: provider credentials alone
 * cannot sign anyone in without BETTER_AUTH_SECRET and a database to hold the
 * session.
 */
export function configuredProviderNames(): Array<"google"> {
  if (!hasSessionStore()) return [];
  if (envSecret("AUTH_GOOGLE_ID") && envSecret("AUTH_GOOGLE_SECRET")) {
    return ["google"];
  }
  return [];
}

/**
 * Email-code sign-in needs a way to deliver the code. Without RESEND_API_KEY
 * and EMAIL_FROM the option is not offered at all.
 */
export function isEmailCodeConfigured(): boolean {
  return (
    hasSessionStore() &&
    Boolean(envSecret("RESEND_API_KEY") && envSecret("EMAIL_FROM"))
  );
}

/** Secret, the D1 binding, and at least one way to sign in. */
export function isAuthConfigured(): boolean {
  return configuredProviderNames().length > 0 || isEmailCodeConfigured();
}

/**
 * Google links to an existing user on a shared email, which is only as safe
 * as Google's claim that the user owns that address. Google states it in the
 * ID token, so require the claim rather than assume it.
 */
export function isTrustedProviderEmail(
  provider: string,
  profile: { email_verified?: unknown } | null | undefined,
): boolean {
  if (provider !== "google") return true;
  return profile?.email_verified === true;
}
