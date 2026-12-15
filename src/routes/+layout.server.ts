import { productName } from "#lib/shared/brand";
import { env } from "cloudflare:workers";
import { appBaseUrl } from "#lib/server/email";
import { isAuthConfigured, requireAccount } from "#lib/server/auth";
import { loadAccountChipMetrics } from "#lib/server/data/credits";
import { getTranslation } from "#lib/server/locale";
import { MAINTENANCE_MESSAGE } from "#lib/server/maintenance";

import type { LayoutServerLoad } from "./$types";

const DESCRIPTION =
  "Make picks with friends, then compare comments before and after the game. Fictional credits only.";
const OG_DESCRIPTION =
  "Real fixtures. Your call. Practice on fictional credits with source-backed context.";
const TWITTER_DESCRIPTION =
  "Soccer and baseball picks with friends. Fictional credits only.";

function siteUrl(): string {
  try {
    const configured = env.PUBLIC_SITE_URL?.trim();
    if (configured && !configured.includes("<"))
      return configured.replace(/\/+$/, "");
  } catch {
    // cloudflare:workers env is only present inside the worker.
  }
  const base = appBaseUrl();
  return base.includes("<") ? "http://localhost:8787" : base;
}

export const load: LayoutServerLoad = async (event) => {
  const { t } = getTranslation({
    cookieLocale: event.locals.locale,
    acceptLanguage: event.request.headers.get("accept-language"),
  });

  const authConfigured = isAuthConfigured();
  const account = requireAccount(event);
  let accountChip:
    | {
        signedIn: true;
        balance: number;
        won: number;
        lost: number;
        openCount: number;
      }
    | { signedIn: false } = { signedIn: false };

  if (account.ok) {
    const metrics = await loadAccountChipMetrics(account.userId);
    accountChip = { signedIn: true, ...metrics };
  }

  return {
    cacheIdentity: `${account.ok ? account.userId : "anonymous"}:${event.locals.locale}:${event.locals.zone}`,
    locale: event.locals.locale,
    zone: event.locals.zone,
    requestTime: event.locals.requestTime,
    siteUrl: siteUrl(),

    title: t("{p0} — Practice your calls", { p0: productName }),
    description: t(DESCRIPTION),
    ogDescription: t(OG_DESCRIPTION),
    twitterDescription: t(TWITTER_DESCRIPTION),
    maintenance: event.locals.maintenance,
    maintenanceMessage: t(MAINTENANCE_MESSAGE, { p0: productName }),
    account: {
      authConfigured,
      ...accountChip,
    },
  };
};
