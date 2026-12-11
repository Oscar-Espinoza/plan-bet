# Matchday Plan architecture

A no-login planning workspace for four teams (Real Madrid, FC Barcelona, New York Yankees, Boston Red Sox). Provider data is validated, normalized, cached in PostgreSQL, and rendered with an explicit freshness label. Personal state never leaves the browser.

## Layering

One direction only: **provider adapter → service → route/page**. UI and route handlers never import a provider's raw types.

`src/lib/contracts.ts` is the boundary. Everything crossing a layer is parsed through its Zod schemas. Sport context is a discriminated union on `kind`, so adding a sport forces exhaustive handling at every branch.

A finished game carries `GameSummary.result` — home and away scores, the reporting source, and an observation time. It is optional and absent rather than zeroed, so a goalless finished draw (`0 – 0`) stays distinguishable from a game that has not been played. `result.completion` is set only when the feed reports it: football-data does, MLB's schedule payload does not, and a match marked `extra` or `shootout` carries a score that is _not_ the 90-minute result. Finished games are re-snapshotted for `RESULT_RETENTION_DAYS` (7) after kickoff so a played fixture keeps its route readable with its score instead of freezing at the pre-match snapshot it had when it left the upcoming window. They are never added to a team's schedule, which stays the next five upcoming games.

## Data flow

```mermaid
flowchart TD
    A["Page / route handler<br/>requestId minted here"] --> B["src/data/sports-data.ts<br/>the only read + refresh boundary"]
    B --> C{"Stored snapshot<br/>still fresh?"}
    C -- "yes" --> R["Render, freshness = live"]
    C -- "no" --> D["refreshSportData(sport)<br/>in-process single flight"]
    D --> E["ingestion_runs lease<br/>partial unique index on status='running'"]
    E -- "held by another run" --> S
    E -- "acquired" --> F["registry.ts → provider adapter"]
    F --> G["client.ts fetch<br/>timeout + bounded body"]
    G --> H["schemas.ts<br/>raw vendor Zod"]
    H --> I["normalize.ts<br/>raw → canonical"]
    I --> J["sports-repository<br/>one transaction per team"]
    J --> B
    F -. "provider error" .-> S["Last-known-good row<br/>freshness = stale"]
    S -. "no stored row" .-> T["src/lib/seed.ts<br/>freshness = demo"]
    S --> R
    T --> R
```

The fallback chain is strictly ordered: **fresh live snapshot → expired last-known-good (labelled `stale`) → seeded demo (labelled `demo`)**. A failed refresh never overwrites last-known-good: every write is an upsert inside a transaction, there is no `DELETE` anywhere in the repository layer, and each team persists independently so one team's failure cannot roll back another's.

## Adapters

`src/providers/<vendor>/` — `client.ts` (fetch, timeout, bounded response size, typed `ProviderError`), `schemas.ts` (raw vendor Zod), `normalize.ts` (raw → canonical), `provider.ts` (implements `SportsProvider`).

| Sport    | Adapters                       | Auth                      |
| -------- | ------------------------------ | ------------------------- |
| Soccer   | `football-data`                | `FOOTBALL_DATA_API_TOKEN` |
| Baseball | `mlb-stats`, `baseball-savant` | none                      |

`src/providers/registry.ts` maps `Sport` → provider. Callers branch on sport, never on vendor name. Adding a provider is a new directory plus a registry entry; no page changes.

Each provider holds its own ingestion lease (provider / operation / scope), enforced by a partial unique index on `status = 'running'`, so one provider's outage cannot block the other sport.

## Canonical snapshots and game identity

One stored game per provider game (`football-data-564645`, `mlb-{gamePk}`), associated with both tracked teams when both play. Public routes are team-perspective (`mlb-{gamePk}-new-york-yankees`), because the same fixture reads differently depending on which team you follow. Session 01 demo route IDs stay readable so existing browser-local links keep resolving.

## Caching and freshness

Freshness `mode` is **derived at read time** from the stored expiry (`src/data/cache-policy.ts`), never stored. A row that has aged out is still served — labelled `stale` — rather than discarded.

| Data                    | TTL       |
| ----------------------- | --------- |
| Team metadata           | 7 days    |
| Schedules and standings | 6 hours   |
| Game snapshots          | 1 hour    |
| Refresh lease           | 2 minutes |

Reads use the Neon HTTP driver. Multi-table writes use `withDatabaseTransaction`, which opens a Neon WebSocket pool and closes it in `finally`.

## Deterministic facts versus AI prose

Every assertable claim is a stored `EvidenceFact` with a stable ID, a source reference, and an observation time. A `datetime` fact reaches the model already formatted in the reader's time zone, never as a raw ISO timestamp.

The page itself asserts nothing the snapshot does not hold — evidence facts are rendered as stored, and missing data reads "Not provided". The only prose written by a model is the buddy's, which streams from the OpenAI Responses API with `tools: []` and `store: false`, is validated on `response.completed` against the facts it was handed, and is **retracted** — the terminal SSE frame carries `{ ok: false }` — if any `[fact-id]` marker fails to resolve. Nothing ungrounded is left standing because it already appeared on screen.

## Anonymous quotas

Thirty buddy turns per anonymous session per UTC day, one hundred per IP hash per UTC day. Both are counted from `buddy_messages` inside one transaction guarded by `pg_advisory_xact_lock`, taken session-first then IP. No raw IP address is ever stored — only salted hashes and sanitized codes.

## Observability

| Surface                  | What it reports                                                                                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`        | App, database connectivity, **schema currency** (detects an unapplied migration), provider configuration, last run and last success per provider, last AI generation |
| `GET /api/system/recent` | Bounded recent ingestion runs plus settlement health                                                                                                                 |
| `/system`                | The same data, rendered, plus settlement run status/outcome counts and the oldest open wager's age                                                                   |

All application logs are single-line JSON via `src/lib/logger.ts`, carrying `timestamp`, `level`, `event`, and a `requestId` that is minted at the route or page boundary and threaded through provider, database, and AI operations. The logger redacts a key denylist and scrubs every configured secret's value out of any string before it is written.

Expected degradation logs at `warn`. An uncaught exception is a bug, not a fallback.

The schema-currency check in `/api/health` exists because a generated migration once went unapplied in production: an audited table did not exist, every write to it failed silently, and nothing surfaced it. CI catches the mirror-image problem — a schema edited without a generated migration — by running `pnpm db:generate` and failing if `drizzle/` becomes dirty.

## Accounts and the credit ledger

Auth.js 5 (`@auth/drizzle-adapter`) sits over the same Drizzle/Neon stack, entirely additive to the anonymous workspace: `isAuthConfigured()` (`src/lib/auth-config.ts`) is a pure `AUTH_SECRET` + database-configured predicate that health, the UI, and every gated route check _before_ calling `auth()`. Absent `AUTH_SECRET`, sign-in is unavailable and every other page renders exactly as it did before Session 06 — including staying statically rendered.

The credit balance is never a stored column. `credit_entries` is an append-only ledger (`grant` / `stake` / `return` / `reset`); `getCreditSummary` derives balance, lifetime staked/returned, net, and reset count as `SUM`/`COUNT` aggregates over a user's rows, the same way freshness is derived from stored expiry rather than a status flag. There is no update or delete path anywhere in application code — a bankroll reset inserts a new `reset` row (even at a zero delta) instead of editing anything.

The starting grant happens inside the same transaction as account creation (`withStartingGrant` wraps the adapter's `createUser`), so a user row can never exist without a grant row. The actual guarantee against a double grant under concurrency is a partial unique index, `credit_entries_user_grant_uidx` on `(user_id) where kind = 'grant'` — the same technique as `ingestion_runs_active_lease_uidx`. `resetBankroll` takes `pg_advisory_xact_lock(3, hashtext(user_id))` before counting recent resets against an hourly cap; advisory-lock classids 1 and 2 were the briefing quotas and are free again.

`requireAccount()` (`src/lib/auth.ts`) is the auth boundary every gated route and page goes through, returning `{ ok: false, reason: "unconfigured" | "unauthenticated" }` without ever calling `auth()` when Auth.js isn't configured. `POST /api/bets/reset` composes `isSameOrigin` → `requireAccount` → `readJsonBody` (`src/lib/api-request.ts`) before touching the database — the reference order every mutating route in Sessions 07–09 follows.

## Scheduled refresh

`/api/cron/refresh` accepts `GET` (Vercel Cron issues GET) and `POST` (GitHub Actions), both requiring `Authorization: Bearer $CRON_SECRET` compared with `timingSafeEqual`. It refreshes both sports through `Promise.allSettled`, so one provider's failure cannot take down the other, and always answers 200 when authorized with a `succeeded / failed / skipped` summary — a scheduler should read the body, not retry-storm on a 5xx.

Vercel Hobby caps cron jobs at one invocation per day, so `vercel.json` schedules a daily run and `.github/workflows/refresh.yml` adds a six-hour cadence matching the schedule TTL.

## Wager simulator: markets, placement, and settlement

Prices are a small fixed house table (`src/lib/markets.ts`), identical for every game of a sport and never recomputed from a vendor feed — there is no odds API and never was one licensed from a sportsbook. `resolveSelection` is the single lookup the slip, the placement route, and settlement all go through; an unknown market or selection id resolves to `undefined` rather than being invented. Only markets a stored result can grade are offered: corners, cards, and assists are not gradable from the current sports providers and are not modeled. Every published line ends in `.5`, so a push can never arise and `Grade` only ever needs `won | lost | void`.

Placement (`src/data/wagers.ts`) re-reads the game and the house price server-side and freezes both into the `wagers` row — a client-supplied price is never trusted. `pg_advisory_xact_lock(4, hashtext(user_id))` guards the debit against a concurrent double-placement; 3 is the bankroll reset lock, 5 is group invites, 6 and 7 are the buddy's quotas, and 1 and 2 are free again since the briefing feature was removed.

`wagers` is append-only: no `status` column, no `updated_at`, no update or delete path anywhere. A wager's state is derived from whether a `credit_entries` row of kind `return` exists for it — the same way freshness is derived from stored expiry rather than a flag. **There is no separate `settlements` table.** The `return` row _is_ the settlement record: `credit_entries.outcome` and `settlement_run_id` are set only on that row (null on every other kind), and `credit_entries_wager_return_uidx` — a partial unique index on `wager_id where kind = 'return'` — is what makes a repeated settlement run pay out exactly once. A second table would only ever duplicate a fact this one already holds atomically.

`settleWagers` (`src/data/settlement.ts`) reuses the sports-refresh ingestion lease rather than a table of its own: it claims `ingestion_runs` with `provider = "settlement"`, `operation = "settle"`, `scope = "all"`, the same partial-unique-on-`running` index that guards provider refreshes, so a stalled or concurrent run cannot double-pay. It selects open wagers (left join to their `return` row, `is null`) inner-joined to `games` on the canonical game id — a wager whose game row is gone is simply not a candidate, never guessed — and grades each in its own statement via `gradeSelection` (`src/lib/markets.ts`) applied to the stored `games.summary` **alone**, never the language model. `gradeCredits` maps the grade to a payout (`won` → the frozen `potentialReturn`, `void` → the stake back, `lost` → 0) and the insert is `ON CONFLICT DO NOTHING` against the same unique index, so a wager already paid by a prior run is simply skipped, not re-paid. A game still `scheduled` or `live` with no reported result is skipped, not voided. One wager failing is caught and tallied, never rolling back the rest of the run; the lease closes in a `finally` so a thrown run never leaves a permanently-`running` lease blocking every later run.

`/api/cron/settle` mirrors `/api/cron/refresh` exactly — same `isAuthorized` bearer check (`src/lib/cron-auth.ts`, shared by both routes), same `GET`/`POST` exports, always 200 when authorized with a counts summary. `vercel.json` schedules it thirty minutes after the refresh cron so results are ingested before they are graded — the second and last cron the Hobby plan allows.

## Deployment order

1. Apply migrations to production (`pnpm exec wrangler d1 migrations apply DB --remote`). **Before** deploying, never after. Count the rows a new constraint would reject first; it must be zero. A constraint the currently deployed code could violate ships in a later release, after the code that respects it is live on both Workers (as `0005_lease_status_final.sql` followed `0004`).
2. Deploy both Workers, which share `src/lib/server/data` and the production D1: `pnpm build && pnpm exec wrangler deploy` (`matchday`) and `pnpm exec wrangler deploy --config workers/jobs/wrangler.jsonc` (`matchday-jobs`), one right after the other. Old code runs against the new schema until both are live.
3. Confirm `/api/health` reports `database.schema: "current"` — every expected table exists **and** `d1_migrations` has applied the latest migration in the build's `drizzle/meta/_journal.json` (`pendingMigrations: 0`). `unknown` means the database or the migration table couldn't be read.
4. Smoke production by hand: the board, a game page, placing a bet, `/you`.

`CRON_SECRET` and `RATE_LIMIT_HASH_SECRET` must be set in the hosting environment before the first cron fires. Without `RATE_LIMIT_HASH_SECRET` the IP hash falls back to a per-process salt, so IP quotas reset on every redeploy.

## Deliberate trade-offs

- **No authentication in the preparation workspace — only half true now.** Tour state and the buddy's conversation id still live in one validated `localStorage` key, `matchday-plan:v1`, and require no account. Invalid or future-version data falls back to defaults instead of crashing, and nothing syncs across devices. Session 06 added an optional account, but only to back the credit ledger the wager simulator needs — no page in the preparation workspace itself is gated.
- **The dashboard ships all four teams' schedules.** Switching team is then instant with no server round-trip, at the cost of roughly four times the payload for one team displayed. The trade favours the interaction the page exists for.
- **First paint shows the default team.** The stored selection is only readable after hydration, so a returning visitor briefly sees Real Madrid before their team appears. Fixing it would require a cookie or a server read of browser-local state, which contradicts the browser-local-only rule.
- **Fixed teams.** Team slugs are a Zod enum and provider IDs are hard-coded per adapter. Arbitrary team selection would mean a team-search surface and unbounded provider quota use.
- **Free-tier providers.** football-data.org allows 10 requests per minute; no injury or player-availability feed is available at that tier, which is why availability renders "Not provided" rather than being inferred.
- **No real-money betting, odds we compile ourselves, predictions, or tipping.** The free-to-play wager simulator (Sessions 06–09, live) uses fictional, non-withdrawable credits at fixed house prices this app publishes itself — never a licensed sportsbook feed.
