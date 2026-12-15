# Domain release and rollback

Oscar approved shipping the redesign and the domain together. The canonical production host is `telodije.tendo.ar`. Preview uses its own workers.dev origin and separate D1 and KV bindings.

## Before the release

- Record the deployed web and jobs version IDs, current OAuth settings, routes and a D1 recovery bookmark. Keep the existing database, signing keys and provider client IDs. Take a protected D1 export. Never run the historical Vercel migration script for this release. It replaces D1 data.
- In Cloudflare, check for conflicting DNS records or redirects. After approval, attach `telodije.tendo.ar` to the existing web Worker, keep `matchday.tendo.ar` attached and wait for active TLS on the new host **before enabling the 301**. The checked-in production config declares both domains. Add a more specific route for `telodije.tendo.ar/*` with no script, just like the exception for `matchday.tendo.ar/*`, so the wildcard `tendo-edge` Worker does not intercept it.
- In [Google OAuth](https://www.better-auth.com/docs/authentication/google), add the origin `https://telodije.tendo.ar` and redirect URI `https://telodije.tendo.ar/api/auth/callback/google`. Keep the old entries for rollback. Check consent-screen branding and home, privacy and support URLs.
- In the [GitHub OAuth App](https://www.better-auth.com/docs/authentication/github), update the homepage to `https://telodije.tendo.ar` and switch the callback to `https://telodije.tendo.ar/api/auth/callback/github` while retaining the existing registration. Save the old callback for rollback. Check the displayed name in both consoles. Use dedicated preview apps for preview sign-in.
- Until both providers accept the new redirect URIs, keep the production-only `OAUTH_CALLBACK_ORIGIN` at `https://matchday.tendo.ar`. The provider redirects to that registered URI. The old host forwards the callback query to the new host with a no-store 301. The session and state cookies stay on the new host. After registering both new callbacks, remove that variable, redeploy and verify both flows before retiring the old registrations.
- Update any external uptime checks, HTTP schedulers, email templates or webhook destinations at cutover. Keep paths and query strings. The repo uses scheduled jobs and a Worker service binding. No external HTTP cron is required. Do not rely on a 301 to forward a POST.
- Keep the root Vercel build guard while the Git integration is linked. The deployed redirect from `plan-bet.vercel.app` can go through the old host. To eliminate that hop, publish only the prepared redirect directory after the new host is stable.

## Release after approval

1. Run `pnpm check` on the release commit and require `CHECK OK` for that SHA. List production D1 migrations. Confirm both running Workers use the compare-and-set lease completion before applying 0005. If either is older, stage 0005 separately after both have been upgraded. If 0004 is pending, also check for duplicate stake rows, incorrect stake owners or amounts, negative balances and in-flight leases.
2. Before 0006, require zero rows from the following query while the original unique index is present. The new reply index accepts writes from the previous Worker and falls back to the parent ID.

   ```sql
   SELECT group_id, canonical_game_id, user_id, phase, parent_comment_id, count(*)
   FROM game_comments
   GROUP BY group_id, canonical_game_id, user_id, phase, parent_comment_id
   HAVING count(*) > 1;
   ```

3. Apply compatible migrations first with `pnpm exec wrangler d1 migrations apply DB --remote`. Run `pnpm build && pnpm exec wrangler deploy && pnpm exec wrangler deploy --config workers/jobs/wrangler.jsonc`. Both production origins are set by `PUBLIC_SITE_URL`. The web entry handles the old host before static assets and SvelteKit. It returns a 301 with the original path and query. Preview has no custom domains.
4. Confirm the database reports current at `/api/health`. Check a board, game, profile, both sign-ins, a previously issued invitation, email links, manifest, OG metadata and a static asset. Confirm an old invite redirects once, preserves its token and reaches the acceptance screen after sign-in. Never run scenario scripts or seed fixtures against production.

Existing [host-only cookies](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie#domain) stay on their original host. Users sign in once on the new domain with the same provider. Accounts, balances, memberships, bets and invitations remain in D1. Finish or restart any sign-in already underway. No session token goes in a URL or a parent-domain cookie. Existing installed shortcuts can be reinstalled from the new host.

## Rollback

For a domain problem, keep both hosts attached, set the production `PUBLIC_SITE_URL` back to `https://matchday.tendo.ar` in both Worker configs, and redeploy both after the gate. This disables the forward 301. Confirm the old host serves pages directly before restoring OAuth callbacks, external targets and any Vercel redirect. If detaching the new domain later, remove only its exact wildcard exemption as well. Avoid a reverse permanent redirect because clients may have cached the forward one. Keep the new domain reachable during recovery.

For an application problem, pause writes and keep the current schema when possible. Restore compatible Worker versions and their routes together. Never restore a Worker that can overwrite a finished lease with 0005 active. To remove 0006, first export D1 again and use `scripts/rollback/0006_comment_stream.sql` as **one atomic batch** via Wrangler D1 execute with the correct environment and database. Its guards reject multiple messages per phase, GIFs, reactions and replies with a distinct target. If any guard fails, retain 0006 and fix forward. Never delete comments or restore a stale ledger to force a downgrade. The rollback leaves 0004 and 0005 intact.
