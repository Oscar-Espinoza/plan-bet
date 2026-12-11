/**
 * Races and database rules on the credit and invite seams, against a
 * throwaway local D1 (migrated from drizzle/ into a temp dir, deleted after).
 * No server needed; about five seconds.
 *
 *   pnpm verify:races
 *
 * Each case is a bug the Postgres build shipped (963c3f1):
 * - reset and placement on different locks drove a balance negative;
 * - a retried placement debited twice;
 * - accept and revoke raced on one invite.
 * It also checks a lease that outlived its timeout can't be completed late.
 * The app code keeps them apart with single-batch predicates. The triggers
 * and unique indexes in drizzle/0004_guardrails.sql refuse them even if a
 * later change splits a batch, and the "database refuses" checks prove that.
 * Prints RACES OK.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { root } from "./d1-local.ts";
import { localPlatformProxy } from "./local-db-guard.ts";

type D1Result = { results: Record<string, unknown>[] };
type D1Statement = {
  bind: (...values: unknown[]) => D1Statement;
  run: () => Promise<D1Result>;
  all: () => Promise<D1Result>;
};
type D1 = { prepare: (sql: string) => D1Statement };

const ROUNDS = 15;
const failures: string[] = [];

function check(ok: boolean, step: string, detail: unknown) {
  if (ok) return;
  const line = `${step}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  failures.push(line);
  console.error(`FAIL ${line}`);
}

function migrate(persistTo: string) {
  const result = spawnSync(
    "pnpm",
    [
      "exec",
      "wrangler",
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "--env",
      "preview",
      "--persist-to",
      persistTo,
    ],
    { cwd: root, encoding: "utf8", env: { ...process.env, CI: "1" } },
  );
  if (result.status !== 0) {
    throw new Error(`migrations failed:\n${result.stdout}\n${result.stderr}`);
  }
}

async function rows(db: D1, sql: string, ...values: unknown[]) {
  return (
    await db
      .prepare(sql)
      .bind(...values)
      .all()
  ).results;
}

/** The statement must fail, and with this message when one is given. */
async function refused(
  db: D1,
  step: string,
  expected: string,
  sql: string,
  ...values: unknown[]
) {
  try {
    await db
      .prepare(sql)
      .bind(...values)
      .run();
    check(false, step, "the database accepted it");
  } catch (error) {
    const message = String((error as Error)?.message ?? error);
    check(message.includes(expected), step, message);
  }
}

async function seedUser(db: D1, label: string) {
  const id = randomUUID();
  const now = Date.now();
  await db
    .prepare(
      `insert into user (id, name, email, email_verified, created_at, updated_at)
       values (?, ?, ?, 1, ?, ?)`,
    )
    .bind(id, label, `${label}-${id}@example.test`, now, now)
    .run();
  return { id, email: `${label}-${id}@example.test` };
}

async function seedGame(db: D1) {
  const canonical = `race-${randomUUID().slice(0, 8)}`;
  const kickoff = Date.now() + 24 * 60 * 60 * 1000;
  const now = Date.now();
  const summary = JSON.stringify({
    id: `${canonical}-route`,
    sport: "baseball",
    teamSlug: "new-york-yankees",
    competition: "MLB",
    homeTeam: "Yankees",
    awayTeam: "Red Sox",
    scheduledAt: new Date(kickoff).toISOString(),
    status: "scheduled",
  });
  await db
    .prepare(
      `insert into games (id, canonical_id, sport, provider, external_id, summary,
         scheduled_at, source_observed_at, fetched_at, expires_at, payload_hash,
         created_at, updated_at)
       values (?, ?, 'baseball', 'mlb-stats', ?, ?, ?, ?, ?, ?, 'race', ?, ?)`,
    )
    .bind(
      randomUUID(),
      canonical,
      `${canonical}-ext`,
      summary,
      kickoff,
      now,
      now,
      now + 3_600_000,
      now,
      now,
    )
    .run();
  return { canonical, kickoff };
}

/** Running ledger sum in insert order: never below zero at any point. */
async function lowestRunningBalance(db: D1, userId: string) {
  const [row] = await rows(
    db,
    `select min(running) as lowest from (
       select sum(amount) over (order by rowid) as running
       from credit_entries where user_id = ?
     )`,
    userId,
  );
  return Number(row?.lowest ?? 0);
}

async function balance(db: D1, userId: string) {
  const [row] = await rows(
    db,
    "select coalesce(sum(amount), 0) as balance from credit_entries where user_id = ?",
    userId,
  );
  return Number(row?.balance ?? 0);
}

async function main() {
  const persistTo = mkdtempSync(join(tmpdir(), "matchday-races-"));
  try {
    migrate(persistTo);
    register(
      pathToFileURL(resolve(root, "scripts/verify/cloudflare-workers-hook.mjs"))
        .href,
      { parentURL: import.meta.url },
    );
    const proxy = await localPlatformProxy(persistTo);
    (globalThis as { __MP_CF_ENV?: unknown }).__MP_CF_ENV = proxy.env;
    const db = proxy.env.DB as D1;
    const load = (path: string) =>
      import(pathToFileURL(resolve(root, path)).href);
    const { resetBankroll } = await load("src/lib/server/data/credits.ts");
    const { commitPlacement } = await load("src/lib/server/data/wagers.ts");
    const { createGroup, inviteToGroup, acceptGroupInvite, revokeInvite } =
      await load("src/lib/server/data/groups.ts");
    const { acquireRefreshLease, completeRefreshLease } = await load(
      "src/lib/server/data/sports-repository.ts",
    );

    try {
      const game = await seedGame(db);
      const placement = (userId: string, stake: number, key?: string) =>
        commitPlacement({
          userId,
          routeId: `${game.canonical}-route`,
          canonicalGameId: game.canonical,
          sport: "baseball",
          marketId: "baseball-moneyline",
          selectionId: "home",
          marketLabel: "Moneyline",
          selectionLabel: "Yankees",
          line: null,
          price: 1.85,
          stake,
          potentialReturn: Math.round(stake * 1.85),
          matchup: "Red Sox at Yankees",
          competition: "MLB",
          scheduledAt: new Date(game.kickoff),
          idempotencyKey: key,
        });

      // 1. Reset racing a placement of the whole balance. Balance 1500
      // (grant 1000 + an earlier reset of +500, outside the hourly window).
      // Either order ends at 1000: wager then reset (0 → 1000), or reset
      // then a refused wager. The Postgres bug ended at -500. Local D1 runs
      // batches in call order, so the rounds alternate who calls first and
      // both winners must show up.
      const resetWinners = { placement: 0, reset: 0 };
      for (let round = 0; round < ROUNDS; round += 1) {
        const user = await seedUser(db, "race-reset");
        await db
          .prepare(
            `insert into credit_entries (id, user_id, kind, amount, reason, created_at)
             values (?, ?, 'reset', 500, 'manual_reset', ?)`,
          )
          .bind(randomUUID(), user.id, Date.now() - 2 * 3_600_000)
          .run();
        const placing = () => placement(user.id, 1500, randomUUID());
        const resetting = () => resetBankroll({ userId: user.id });
        const [placed, reset] =
          round % 2 === 0
            ? await Promise.all([placing(), resetting()])
            : await Promise.all([resetting(), placing()]).then(
                ([r, p]) => [p, r] as const,
              );
        resetWinners[placed.ok ? "placement" : "reset"] += 1;
        const final = await balance(db, user.id);
        const lowest = await lowestRunningBalance(db, user.id);
        const okPlacement =
          placed.ok || placed.reason === "insufficient_balance";
        check(
          okPlacement && reset.ok && final === 1000 && lowest >= 0,
          `reset+wager round ${round}`,
          {
            placed: placed.ok || placed.reason,
            reset: reset.ok,
            final,
            lowest,
          },
        );
      }
      check(
        resetWinners.placement > 0 && resetWinners.reset > 0,
        "reset+wager exercised both orders",
        resetWinners,
      );

      // 2. One placement retried five times at once with the same key:
      // one wager, one debit, every response names that wager.
      {
        const user = await seedUser(db, "race-retry");
        const key = randomUUID();
        const results = await Promise.all(
          Array.from({ length: 5 }, () => placement(user.id, 100, key)),
        );
        const ids = new Set(
          results.map((r) => (r.ok ? r.wager.id : `refused:${r.reason}`)),
        );
        const [counts] = await rows(
          db,
          `select
             (select count(*) from wagers where user_id = ?1) as wagers,
             (select count(*) from credit_entries where user_id = ?1 and kind = 'stake') as stakes`,
          user.id,
        );
        check(
          ids.size === 1 &&
            results.every((r) => r.ok) &&
            results.filter((r) => r.ok && r.replayed).length === 4 &&
            Number(counts?.wagers) === 1 &&
            Number(counts?.stakes) === 1 &&
            (await balance(db, user.id)) === 900,
          "retried placement",
          { ids: [...ids], counts },
        );

        const [wager] = await rows(
          db,
          "select id, stake from wagers where user_id = ?",
          user.id,
        );
        await refused(
          db,
          "database refuses a second debit for one wager",
          "UNIQUE constraint failed",
          `insert into credit_entries (id, user_id, kind, amount, reason, wager_id, created_at)
           values (?, ?, 'stake', ?, 'wager placed', ?, ?)`,
          randomUUID(),
          user.id,
          -Number(wager?.stake),
          wager?.id,
          Date.now(),
        );

        const bigWager = randomUUID();
        await db
          .prepare(
            `insert into wagers (id, user_id, canonical_game_id, route_id, sport,
               market_id, selection_id, market_label, selection_label,
               price_hundredths, stake, potential_return, matchup, competition,
               scheduled_at, prices_version, rules_version, created_at)
             values (?, ?, ?, 'race', 'baseball', 'baseball-moneyline', 'home',
               'Moneyline', 'Yankees', 185, 5000, 9250, 'Red Sox at Yankees', 'MLB',
               ?, 'race', 'race', ?)`,
          )
          .bind(bigWager, user.id, game.canonical, game.kickoff, Date.now())
          .run();
        await refused(
          db,
          "database refuses a debit past zero",
          "balance would go negative",
          `insert into credit_entries (id, user_id, kind, amount, reason, wager_id, created_at)
           values (?, ?, 'stake', -5000, 'wager placed', ?, ?)`,
          randomUUID(),
          user.id,
          bigWager,
          Date.now(),
        );
        await refused(
          db,
          "database refuses a stake that isn't its wager's",
          "stake must debit its own wager",
          `insert into credit_entries (id, user_id, kind, amount, reason, wager_id, created_at)
           values (?, ?, 'stake', -1, 'wager placed', ?, ?)`,
          randomUUID(),
          user.id,
          bigWager,
          Date.now(),
        );
        await refused(
          db,
          "database refuses a ledger update",
          "append-only",
          "update credit_entries set amount = 0 where user_id = ?",
          user.id,
        );
        await refused(
          db,
          "database refuses a wager update",
          "append-only",
          "update wagers set stake = 1 where id = ?",
          wager?.id,
        );
      }

      // 3. Accept and revoke at once on one invite. The invite ends in
      // exactly one state, and membership matches it.
      const owner = await seedUser(db, "race-owner");
      const group = await createGroup({ userId: owner.id, name: "Race club" });
      let revokedId: string | undefined;
      let acceptedId: string | undefined;
      for (let round = 0; round < ROUNDS; round += 1) {
        const joiner = await seedUser(db, "race-joiner");
        const invite = await inviteToGroup({
          groupId: group.id,
          invitedByUserId: owner.id,
          email: joiner.email,
        });
        if (!invite.ok) throw new Error(`invite failed: ${invite.reason}`);
        const accepting = () =>
          acceptGroupInvite({
            token: invite.token,
            userId: joiner.id,
            userEmail: joiner.email,
          });
        const revoking = () =>
          revokeInvite({
            inviteId: invite.invite.id,
            groupId: group.id,
            userId: owner.id,
          });
        const [accepted, revoked] =
          round % 2 === 0
            ? await Promise.all([accepting(), revoking()])
            : await Promise.all([revoking(), accepting()]).then(
                ([r, a]) => [a, r] as const,
              );
        const [state] = await rows(
          db,
          `select status,
             exists(select 1 from group_members where group_id = ?2 and user_id = ?3) as member
           from group_invites where id = ?1`,
          invite.invite.id,
          group.id,
          joiner.id,
        );
        const member = Number(state?.member) === 1;
        const consistent =
          revoked.ok &&
          ((state?.status === "accepted" && member && accepted.ok) ||
            (state?.status === "revoked" && !member && !accepted.ok));
        check(consistent, `accept+revoke round ${round}`, {
          status: state?.status,
          member,
          accepted: accepted.ok || accepted.reason,
        });
        if (state?.status === "revoked") revokedId = invite.invite.id;
        if (state?.status === "accepted") acceptedId = invite.invite.id;
      }

      check(
        Boolean(revokedId && acceptedId),
        "accept+revoke exercised both orders",
        { revokedId, acceptedId },
      );
      // Neither settled state can move at the database.
      await refused(
        db,
        "database refuses accepting a revoked invite",
        "status is final",
        "update group_invites set status = 'accepted' where id = ?",
        revokedId,
      );
      await refused(
        db,
        "database refuses revoking an accepted invite",
        "status is final",
        "update group_invites set status = 'revoked' where id = ?",
        acceptedId,
      );

      // 4. A lease that outlived its timeout: the next acquirer marks it
      // lease_expired, and the late completion of the first run changes
      // nothing (settlement and refresh share this lease).
      {
        const scope = { provider: "race", operation: "race", scope: "all" };
        const first = await acquireRefreshLease({
          ...scope,
          requestId: "first",
          now: new Date(Date.now() - 60 * 60 * 1000),
        });
        const second = await acquireRefreshLease({
          ...scope,
          requestId: "second",
        });
        const completed = await completeRefreshLease({
          id: first.id,
          startedAt: first.startedAt,
          status: "succeeded",
        });
        const [state] = await rows(
          db,
          "select status, error_code from ingestion_runs where id = ?",
          first.id,
        );
        check(
          Boolean(second) &&
            completed === false &&
            state?.status === "failed" &&
            state?.error_code === "lease_expired",
          "late lease completion changes nothing",
          { second: Boolean(second), completed, state },
        );
        await refused(
          db,
          "database refuses reviving an expired lease",
          "status is final",
          "update ingestion_runs set status = 'succeeded' where id = ?",
          first.id,
        );
      }
    } finally {
      await proxy.dispose();
    }
  } finally {
    rmSync(persistTo, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    console.error(`RACES FAILED (${failures.length})`);
    process.exit(1);
  }
  console.log("RACES OK");
}

await main();
