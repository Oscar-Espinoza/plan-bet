import { env, waitUntil } from "cloudflare:workers";
import { getRequestEvent } from "$app/server";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins";
import { sveltekitCookies } from "better-auth/svelte-kit";
import type { RequestEvent } from "@sveltejs/kit";
import { z } from "zod";
import {
  configuredProviderNames,
  isAuthConfigured,
  isEmailCodeConfigured,
  isTrustedProviderEmail,
} from "./auth-config";
import { claimEmailCodeRequest } from "./data/email-code-quota";
import { getDatabase } from "./db/client";
import * as schema from "./db/schema";
import { sendEmail } from "./email";
import { logEvent } from "./logger";
import { requestLocale } from "#lib/shared/locale";
import { productName } from "#lib/shared/brand";

export { configuredProviderNames, isAuthConfigured, isEmailCodeConfigured };

const DAY_SECONDS = 60 * 60 * 24;
/** About six months. Each day of use pushes the expiry out again. */
const SESSION_SECONDS = 180 * DAY_SECONDS;
const EMAIL_CODE_SECONDS = 10 * 60;
const EMAIL_CODE_ATTEMPTS = 5;
const SEND_CODE_PATH = "/email-otp/send-verification-otp";
const SIGN_IN_CODE_PATH = "/sign-in/email-otp";
const EMAIL_SCHEMA = z.email();

export type AccountResult =
  | {
      ok: true;
      userId: string;
      email: string | null;
      name: string | null;
      image: string | null;
    }
  | { ok: false; reason: "unconfigured" | "unauthenticated" };

function envString(name: string): string | undefined {
  const bindings = env as unknown as Record<string, string | undefined>;
  const fromBinding = bindings[name]?.trim();
  if (fromBinding) return fromBinding;
  return process.env[name]?.trim();
}

function siteBaseUrl(): string {
  const configured = envString("PUBLIC_SITE_URL");
  if (configured && !configured.includes("<")) {
    return configured.replace(/\/+$/, "");
  }
  return "http://localhost:8787";
}

function profileDisplayName(profile: {
  name?: string | null;
  email?: string | null;
  given_name?: string | null;
}): string {
  const direct = profile.name?.trim() || profile.given_name?.trim() || "";
  if (direct) return direct;
  const email = profile.email?.trim();
  if (email?.includes("@")) return email.split("@")[0] ?? "User";
  return "User";
}

function buildSocialProviders() {
  const providers: NonNullable<
    Parameters<typeof betterAuth>[0]["socialProviders"]
  > = {};
  // The old host forwards the original callback path and query to this
  // Worker. Better Auth uses this same URI for authorization and exchange.
  const callbackOrigin = envString("OAUTH_CALLBACK_ORIGIN") || siteBaseUrl();
  const googleId = envString("AUTH_GOOGLE_ID");
  const googleSecret = envString("AUTH_GOOGLE_SECRET");
  if (googleId && googleSecret) {
    providers.google = {
      clientId: googleId,
      redirectURI: callbackOrigin + "/api/auth/callback/google",
      clientSecret: googleSecret,
      mapProfileToUser: (profile) => ({
        name: profileDisplayName(profile),
      }),
    };
  }
  return providers;
}

function isLocalOrigin(): boolean {
  const host = new URL(siteBaseUrl()).hostname;
  return host === "localhost" || host === "127.0.0.1";
}

function codeEmail(otp: string, headers: Headers | undefined) {
  const locale = requestLocale(
    /(?:^|;\s*)locale=(es|en)\b/.exec(headers?.get("cookie") ?? "")?.[1],
    headers?.get("accept-language"),
  );
  if (locale === "es") {
    return {
      subject: `${otp} es tu código de ${productName}`,
      text: `Tu código para ingresar a ${productName} es ${otp}.\n\nVence en 10 minutos. Si no lo pediste, ignora este correo.`,
    };
  }
  return {
    subject: `${otp} is your ${productName} code`,
    text: `Your ${productName} sign-in code is ${otp}.\n\nIt expires in 10 minutes. If you didn't ask for it, ignore this email.`,
  };
}

function runInBackground(promise: Promise<unknown>) {
  const tracked = promise.catch((error: unknown) => {
    logEvent("warn", "auth_background_task_failed", { error });
  });
  try {
    waitUntil(tracked);
  } catch {
    void tracked;
  }
}

/**
 * Only sign-in codes are offered, and each request first claims a row under
 * the per-email and per-IP hourly caps. Both checks run before Better Auth
 * looks the email up, so the answer cannot depend on whether it has an
 * account.
 */
const emailCodeGate = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== SEND_CODE_PATH) return;
  const body = ctx.body as { email?: unknown; type?: unknown } | undefined;
  if (body?.type !== "sign-in") {
    throw new APIError("BAD_REQUEST", { message: "Invalid OTP type" });
  }
  const email = typeof body.email === "string" ? body.email.toLowerCase() : "";
  // Match Better Auth's untrimmed z.email() check so malformed input is left
  // for the endpoint to reject and burns no quota.
  if (!EMAIL_SCHEMA.safeParse(email).success) return;
  const ip = ctx.request?.headers.get("cf-connecting-ip")?.trim() || null;
  if (!ip && !isLocalOrigin()) {
    // Cloudflare always sets it. Without one there is no per-IP cap to apply.
    throw new APIError("BAD_REQUEST", { message: "Missing client address" });
  }
  const allowed = await claimEmailCodeRequest({ email, ip: ip ?? "local" });
  if (!allowed) {
    throw new APIError("TOO_MANY_REQUESTS", {
      code: "TOO_MANY_CODE_REQUESTS",
      message: "Too many codes requested. Try again later.",
    });
  }
});

function emailCodePlugin() {
  return emailOTP({
    otpLength: 6,
    expiresIn: EMAIL_CODE_SECONDS,
    allowedAttempts: EMAIL_CODE_ATTEMPTS,
    // Encrypted with the auth secret rather than an unsalted hash, which a
    // copy of the table could reverse in a second. It also lets a resend
    // repeat the live code and keep its spent attempts instead of resetting
    // them.
    storeOTP: "encrypted",
    resendStrategy: "reuse",
    disableSignUp: false,
    // Runs through advanced.backgroundTasks, so the response does not wait
    // on Resend and takes the same time for every address.
    async sendVerificationOTP({ email, otp, type }, ctx) {
      if (type !== "sign-in") return;
      const message = codeEmail(otp, ctx?.request?.headers);
      const result = await sendEmail({ to: email, ...message });
      if (!result.sent) {
        logEvent("warn", "email_code_not_sent", { reason: result.reason });
      }
    },
  });
}

function createAuth() {
  const secret = envString("BETTER_AUTH_SECRET");
  if (!secret) throw new Error("BETTER_AUTH_SECRET is not configured");

  return betterAuth({
    secret,
    baseURL: siteBaseUrl(),
    trustedOrigins: [siteBaseUrl()],
    database: drizzleAdapter(getDatabase(), {
      provider: "sqlite",
      schema,
    }),
    session: {
      expiresIn: SESSION_SECONDS,
      updateAge: DAY_SECONDS,
      cookieCache: {
        enabled: true,
        maxAge: 300,
        strategy: "compact",
        // Changing the database must also invalidate cached local sessions.
        version: envString("BETTER_AUTH_COOKIE_CACHE_VERSION") ?? "1",
      },
    },
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: ["google"],
      },
    },
    socialProviders: buildSocialProviders(),
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      backgroundTasks: { handler: runInBackground },
    },
    // The plugin's own 3-per-minute rules live in per-isolate memory, so they
    // neither hold across Workers nor leave room for a few mistyped codes.
    // The D1 quota in emailCodeGate and the per-code attempt limit are the
    // real limits; these stay as a loose first filter.
    rateLimit: {
      enabled: true,
      customRules: {
        [SEND_CODE_PATH]: { window: 60, max: 6 },
        [SIGN_IN_CODE_PATH]: { window: 60, max: 12 },
      },
    },
    // The email-otp plugin also serves password reset, email change and
    // verification flows this app has no use for. Only the sign-in pair stays.
    disabledPaths: [
      "/email-otp/check-verification-otp",
      "/email-otp/verify-email",
      "/email-otp/request-password-reset",
      "/email-otp/reset-password",
      "/forget-password/email-otp",
      "/email-otp/request-email-change",
      "/email-otp/change-email",
    ],
    hooks: { before: emailCodeGate },
    databaseHooks: {
      user: {
        create: {
          // A code sign-in creates the user from the address alone. Ignore
          // any name or image the client sent with it.
          before: async (user, ctx) => {
            if (ctx?.path !== SIGN_IN_CODE_PATH) return;
            return {
              data: {
                ...user,
                name: profileDisplayName({ email: user.email }),
                image: null,
              },
            };
          },
        },
      },
    },
    user: {
      /**
       * Runs before OAuth user/account provisioning (Better Auth
       * `user.validateUserInfo`; see /docs/concepts/users-accounts).
       */
      validateUserInfo: async (data) => {
        const providerId = data.source.oauth?.providerId;
        if (providerId === "google") {
          const profile = data.source.oauth?.profile as
            { email_verified?: unknown } | undefined;
          if (!isTrustedProviderEmail("google", profile)) {
            return { error: "AccessDenied" };
          }
        }
      },
    },
    plugins: [
      ...(isEmailCodeConfigured() ? [emailCodePlugin()] : []),
      sveltekitCookies(getRequestEvent),
    ],
  });
}

let authInstance: ReturnType<typeof createAuth> | undefined;

export function getAuth() {
  if (!isAuthConfigured()) throw new Error("Auth is not configured");
  authInstance ??= createAuth();
  return authInstance;
}

/** Reads `locals.user` only; never calls Better Auth when unconfigured. */
export function requireAccount(event: RequestEvent): AccountResult {
  if (!isAuthConfigured()) return { ok: false, reason: "unconfigured" };
  const user = event.locals.user;
  if (!user?.id) return { ok: false, reason: "unauthenticated" };
  return {
    ok: true,
    userId: user.id,
    email: user.email ?? null,
    name: user.name ?? null,
    image: user.image ?? null,
  };
}
