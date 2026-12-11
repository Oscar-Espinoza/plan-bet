/**
 * Verify scripts write test users, wagers and ledger rows. They must only
 * ever reach a local D1, never matchday-prod. Three ways they could:
 *
 * 1. `--base` pointing at a deployed worker. assertLocalBase refuses any host
 *    that isn't loopback. There is no override: the scripts seed their
 *    sessions into the local SQLite file, so a remote target can't work anyway.
 * 2. A loopback dev server bound to production. `pnpm preview:local` uses
 *    `env.local`, whose D1 and KV are `remote: true` (matchday-prod).
 *    assertServerUsesLocalD1 asks the server to read the session the script
 *    just seeded locally; a server on another database answers 401 and the
 *    run stops before its first write.
 * 3. getPlatformProxy with remote bindings. localPlatformProxy always passes
 *    `remoteBindings: false` and the `preview` environment, so every binding
 *    is Miniflare's local copy, even one marked `remote: true`.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "../../..");
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function assertLocalBase(base: string): string {
  const { hostname } = new URL(base);
  if (!LOOPBACK.has(hostname)) {
    throw new Error(
      `Refusing --base ${base}: verify scripts write test data and only run against a local wrangler dev (localhost).`,
    );
  }
  return base;
}

export async function assertServerUsesLocalD1(
  base: string,
  cookie: string,
): Promise<void> {
  const response = await fetch(`${assertLocalBase(base)}/api/bets`, {
    headers: { Cookie: `better-auth.session_token=${cookie}` },
  });
  if (response.status !== 200) {
    throw new Error(
      `Refusing ${base}: it did not recognise the session seeded in local D1 (GET /api/bets → ${response.status}). ` +
        "The server is reading another database. `pnpm preview:local` is bound to production D1; use `pnpm preview:cf`.",
    );
  }
}

type PlatformProxy = {
  env: Record<string, unknown>;
  dispose: () => Promise<void>;
};

/**
 * Local bindings only. `persistTo` is a `wrangler --persist-to` directory
 * (a throwaway one for the race scenario); omitted, it is this repo's
 * `.wrangler/state`, the same file `pnpm db:migrate:local` writes.
 */
export async function localPlatformProxy(
  persistTo?: string,
): Promise<PlatformProxy> {
  const { getPlatformProxy } = await import("wrangler");
  return getPlatformProxy({
    configPath: resolve(root, "wrangler.jsonc"),
    environment: "preview",
    remoteBindings: false,
    ...(persistTo ? { persist: { path: resolve(persistTo, "v3") } } : {}),
  }) as Promise<PlatformProxy>;
}
