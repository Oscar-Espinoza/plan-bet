# AGENTS.md

Matchday Plan (repo `plan-bet`): a free-to-play wager simulator on fictional credits for upcoming fixtures of four teams
(Real Madrid, Barcelona, Yankees, Red Sox), with source-backed context and an AI buddy. SvelteKit 3 (Svelte 5) on
Cloudflare Workers + D1 + KV, Drizzle, Better Auth, a separate jobs Worker (`workers/jobs`); pnpm 11, Node 24.18.1.
Production is `matchday.tendo.ar` (Cloudflare). `legacy/` is the old Next.js/Neon/Vercel app, kept only as a behaviour
reference; don't edit or run it. Side project: move fast.

## Run and verify

- `pnpm dev`; `pnpm check` is the full local gate (format:check, lint, svelte-check, build, bundle budgets) and prints
  `CHECK OK <sha>`. Targeted: `pnpm lint`, `pnpm typecheck`, `pnpm format` before committing, `.claude/fast-check <files>`.
- No test suite: money and race rules are checked by scenario scripts: `pnpm verify:races` (throwaway local D1, ~6 s),
  `verify:money`, `verify:groups`, `verify:comments`, `verify:settle`, `verify:buddy`, `verify:auth` (email-code sign-in; needs `pnpm build`) (the ones taking `--base` in
  `package.json` need a running `wrangler dev` on that port). Don't add test suites, Playwright or validation docs.
- After a schema change: `pnpm db:generate`, then `pnpm db:migrate:local` (local D1 under `--env preview`).
- UI changes: check the page at phone width (320–430px) and in Spanish. `node scripts/doc-budget.mjs <url>` fails when a
  gzip document is over 13,000 bytes.

## Deploy (`docs/architecture.md` › Deployment order)

1. Apply migrations first: `pnpm exec wrangler d1 migrations apply DB --remote`. Count the rows a new constraint would
   reject beforehand (must be zero). A constraint the live code could violate ships in a later release.
2. Deploy both Workers one right after the other: `pnpm build && pnpm exec wrangler deploy` and
   `pnpm exec wrangler deploy --config workers/jobs/wrangler.jsonc`. Run the deploy only after `pnpm check` printed
   `CHECK OK`; never pipe the check into `tail` (it hides the exit code and shipped a stale bundle once).
3. `/api/health` must report `database.schema: "current"`, then smoke the board, a game page, a bet and `/you`.
   `docs/cloudflare-migration-spec.md` says Oscar runs anything that touches production.

## Traps

- `pnpm preview:local` (`--env local`) binds the **production** D1 and public KV: sign-ins, groups and bets made there
  persist in production. Fixture-seeding and the `verify:*` scripts must only target `--env preview` local D1.
- `wrangler.jsonc` holds the real D1/KV ids; `CRON_SECRET` and `RATE_LIMIT_HASH_SECRET` are hosting secrets, never
  committed. The app reads `BETTER_AUTH_SECRET` (not the legacy `AUTH_SECRET`).

## Product rules (apply everywhere)

- Layering is one-directional: provider adapter → service (`src/lib/server/data`) → route/page. UI and routes never import
  provider raw types; what crosses a layer goes through `src/lib/server/domain/contracts.ts`.
- Provider payloads are validated and normalized before rendering or persistence. Fallback chain: fresh live → expired
  last-known-good (`stale`) → seeded `demo`. A failed refresh never overwrites last-known-good. Missing data renders
  "Not provided": never infer or pad.
- Secrets are server-only. Missing provider tokens / `OPENAI_API_KEY` must not break a build or a page.
- Wagers and the credit ledger are append-only; balance is a ledger sum; settlement is decided by the provider result
  alone and pays once. Prices come from the app's fixed house table, re-read server-side, never client-supplied.
- The buddy only receives facts the server derived from the route; every `[fact-id]` must resolve or the reply is
  retracted. It names a selection, never places one.
- `DESIGN.md` is the design authority: one lime accent, money never takes it. Edit the existing CSS rule for a selector
  instead of appending an override.
- Keep it fast: no zod in client components; server-render and pass only rendered fields; size and lazy-load images.
- Fictional credits only: no real money, bookmakers, push/marketing notifications, live play-by-play or public social feeds.
  Group activity emails (opt-out per membership) and comment shame/slander votes are in scope (`docs/history.md#scope`).

## Docs

`docs/cloudflare-migration-spec.md` and `docs/migration-log.md` are current for stack and layout; `docs/workflow.md` and
parts of `docs/architecture.md` still describe the Next.js app. Product/data/money/buddy: `docs/data.md`,
`docs/wagers.md`, `docs/buddy.md`, `docs/history.md`, `DESIGN.md`, `PRODUCT.md`, `docs/design/motion.md`,
`docs/market-data-coverage.md`.
