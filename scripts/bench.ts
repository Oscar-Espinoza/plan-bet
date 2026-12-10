/**
 * Repeatable performance benchmark for Matchday Plan.
 *
 * Usage:
 *   pnpm exec tsx scripts/bench.ts local   # D1 query counts, round trips, EXPLAIN, server latency
 *   pnpm exec tsx scripts/bench.ts prod    # Production TTFB, total time, doc bytes, cache headers
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { register } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2] ?? "local";

interface D1Counters {
  roundTrips: number;
  statements: number;
}

function instrumentD1(db: D1Database, counters: D1Counters): D1Database {
  const wrapStmt = (stmt: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== "function") return value;
        if (prop === "bind") {
          return (...args: unknown[]) => wrapStmt(value.apply(target, args));
        }
        if (
          prop === "all" ||
          prop === "first" ||
          prop === "run" ||
          prop === "raw"
        ) {
          return (...args: unknown[]) => {
            counters.roundTrips += 1;
            counters.statements += 1;
            return value.apply(target, args);
          };
        }
        return value.bind(target);
      },
    });

  return new Proxy(db, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      if (prop === "prepare") {
        return (...args: unknown[]) => wrapStmt(value.apply(target, args));
      }
      if (prop === "batch") {
        return (stmts: D1PreparedStatement[]) => {
          counters.roundTrips += 1;
          counters.statements += stmts.length;
          return value.apply(target, [stmts]);
        };
      }
      if (prop === "exec") {
        return (...args: unknown[]) => {
          counters.roundTrips += 1;
          counters.statements += 1;
          return value.apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
}

async function seedBenchData(
  db: D1Database,
  seedTeams: readonly {
    slug: string;
    name: string;
    shortName: string;
    abbreviation: string;
    sport: "soccer" | "baseball";
    league: string;
    venue: string;
    colors: { primary: string; secondary: string };
  }[],
) {
  const now = Date.now();
  const teamDefs = seedTeams.map((team, idx) => ({
    id: randomUUID(),
    team,
    provider: team.sport === "soccer" ? "football-data" : "mlb-stats",
    extId: String(80 + idx),
  }));

  const teamStmts: D1PreparedStatement[] = [];
  const makeFreshness = (provider: string, expiresMs: number) => ({
    mode: "live" as const,
    provider,
    sourceObservedAt: new Date(now).toISOString(),
    fetchedAt: new Date(now).toISOString(),
    expiresAt: new Date(expiresMs).toISOString(),
    attribution: { name: provider, url: "https://example.com" },
  });
  for (const { id, team, provider, extId } of teamDefs) {
    const comp = team.sport === "soccer" ? "La Liga" : "MLB";
    const canonical = JSON.stringify(team);
    const schedule = JSON.stringify({
      team,
      games: [
        {
          id: `${provider}-g0-${team.slug}`,
          sport: team.sport,
          teamSlug: team.slug,
          competition: comp,
          homeTeam: team.name,
          awayTeam: "Opponent FC",
          homeTeamSlug: team.slug,
          scheduledAt: new Date(now + 86_400_000).toISOString(),
          status: "scheduled",
        },
      ],
      context:
        team.sport === "soccer"
          ? {
              kind: "soccer",
              recentForm: ["W", "W", "D", "L", "W"],
              availability: [],
              matchupNotes: [],
            }
          : {
              kind: "baseball",
              recentForm: ["W", "L", "W", "W", "L"],
              probablePitchers: [],
              availability: [],
              matchupNotes: [],
            },
      freshness: makeFreshness(provider, now + 6 * 3600_000),
    });
    teamStmts.push(
      db
        .prepare(
          `INSERT INTO teams (id, slug, sport, provider, external_id, canonical, schedule, schedule_fetched_at, schedule_expires_at, schedule_payload_hash, source_observed_at, fetched_at, expires_at, payload_hash, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'h', ?8, ?8, ?9, 'h', ?8, ?8)`,
        )
        .bind(
          id,
          team.slug,
          team.sport,
          provider,
          extId,
          canonical,
          schedule,
          now,
          now + 6 * 3600_000,
        ),
    );
  }
  await db.batch(teamStmts);

  // Seed 150 games, 150 snapshots, 94 fixture_context (mirrors matchday-prod)
  const gameStmts: D1PreparedStatement[] = [];
  for (let i = 0; i < 150; i += 1) {
    const def = teamDefs[i % teamDefs.length]!;
    const { team, provider } = def;
    const gameId = randomUUID();
    const canonicalId = `${provider}-g${i}`;
    const routeId = `${canonicalId}-${team.slug}`;
    const finished = i >= 100;
    const scheduledAt = finished
      ? now - (i - 99) * 3600_000
      : now + (i + 1) * 3600_000;
    const summary = {
      id: routeId,
      sport: team.sport,
      teamSlug: team.slug,
      competition: team.sport === "soccer" ? "La Liga" : "MLB",
      homeTeam: team.name,
      awayTeam: `Opponent ${i}`,
      homeTeamSlug: team.slug,
      scheduledAt: new Date(scheduledAt).toISOString(),
      status: finished ? "finished" : "scheduled",
      ...(finished
        ? {
            result: {
              homeScore: 3,
              awayScore: 1,
              source: "bench",
              observedAt: new Date(now).toISOString(),
            },
          }
        : {}),
    };
    const snapshot = {
      game: summary,
      context:
        team.sport === "soccer"
          ? {
              kind: "soccer",
              recentForm: ["W", "W", "D", "L", "W"],
              availability: [],
              matchupNotes: [],
            }
          : {
              kind: "baseball",
              recentForm: ["W", "L", "W", "W", "L"],
              probablePitchers: [],
              availability: [],
              matchupNotes: [],
            },
      sources: [
        {
          id: "src-1",
          name: provider,
          description: "Bench source",
          provider,
          operation: "schedule",
          observedAt: new Date(now).toISOString(),
        },
      ],
      evidenceFacts: [
        {
          id: `${canonicalId}-kickoff`,
          label: "Kickoff",
          value: new Date(scheduledAt).toISOString(),
          valueType: "datetime",
          sourceId: "src-1",
          observedAt: new Date(now).toISOString(),
        },
      ],
      freshness: makeFreshness(provider, now + 3600_000),
    };
    gameStmts.push(
      db
        .prepare(
          `INSERT INTO games (id, canonical_id, sport, provider, external_id, summary, scheduled_at, source_observed_at, fetched_at, expires_at, payload_hash, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, 'h', ?8, ?8)`,
        )
        .bind(
          gameId,
          canonicalId,
          team.sport,
          provider,
          String(1000 + i),
          JSON.stringify(summary),
          scheduledAt,
          now,
          now + 3600_000,
        ),
      db
        .prepare(
          `INSERT INTO game_snapshots (id, route_id, game_id, team_id, schema_version, snapshot, source_observed_at, fetched_at, expires_at, payload_hash, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?6, ?7, 'h', ?6, ?6)`,
        )
        .bind(
          randomUUID(),
          routeId,
          gameId,
          def.id,
          JSON.stringify(snapshot),
          now,
          now + 3600_000,
        ),
    );
    if (i < 94) {
      gameStmts.push(
        db
          .prepare(
            `INSERT INTO fixture_context (id, game_id, facts, summary, built_at)
             VALUES (?1, ?2, ?3, 'Bench summary', ?4)`,
          )
          .bind(
            randomUUID(),
            gameId,
            JSON.stringify([
              {
                id: `${canonicalId}-ctx-table-home`,
                label: `${team.name} in the table`,
                value:
                  "1 of the league on 40 points from 15 played, 32-10 on goals",
                valueType: "text",
                sourceId: "apifootball",
                observedAt: new Date(now).toISOString(),
              },
            ]),
            now,
          ),
      );
    }
  }
  for (let i = 0; i < gameStmts.length; i += 50) {
    await db.batch(gameStmts.slice(i, i + 50));
  }

  // Seed 5,400 ingestion_runs (mirrors matchday-prod's 5,395 rows)
  const providers = [
    "football-data",
    "mlb-stats",
    "baseball-savant",
    "fixture-context",
    "settlement",
  ];
  const firstRunId = randomUUID();
  for (let batch = 0; batch < 54; batch += 1) {
    const stmts: D1PreparedStatement[] = [];
    for (let j = 0; j < 100; j += 1) {
      const idx = batch * 100 + j;
      const p = providers[idx % providers.length]!;
      const status = idx % 17 === 0 ? "failed" : "succeeded";
      const started = now - (5400 - idx) * 600_000;
      stmts.push(
        db
          .prepare(
            `INSERT INTO ingestion_runs (id, provider, operation, scope, status, attempt_count, duration_ms, cache_result, request_id, started_at, completed_at)
             VALUES (?1, ?2, 'refresh', 'all', ?3, 1, 1200, 'refreshed', 'req', ?4, ?5)`,
          )
          .bind(
            idx === 0 ? firstRunId : randomUUID(),
            p,
            status,
            started,
            started + 1200,
          ),
      );
    }
    await db.batch(stmts);
  }

  // Seed 4 users, 3 groups, 60 wagers (20 open on upcoming, 20 settled, 20 open on finished for settle bench)
  const userIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const groupIds = [randomUUID(), randomUUID(), randomUUID()];
  const userStmts: D1PreparedStatement[] = [];
  for (const [idx, uid] of userIds.entries()) {
    userStmts.push(
      db
        .prepare(
          `INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
           VALUES (?1, ?2, ?3, 1, ?4, ?4)`,
        )
        .bind(uid, `User ${idx + 1}`, `user${idx + 1}@example.com`, now),
    );
  }
  for (let g = 0; g < 3; g += 1) {
    const gid = groupIds[g]!;
    userStmts.push(
      db
        .prepare(
          `INSERT INTO groups (id, name, slug, created_by_user_id, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5)`,
        )
        .bind(gid, `Group ${g}`, `group-${g}`, userIds[0], now),
    );
    for (const uid of userIds) {
      userStmts.push(
        db
          .prepare(
            `INSERT INTO group_members (group_id, user_id, role, notify_on_activity, joined_at)
             VALUES (?1, ?2, ?3, 1, ?4)`,
          )
          .bind(gid, uid, uid === userIds[0] ? "owner" : "member", now),
      );
    }
  }
  await db.batch(userStmts);

  const wagerStmts: D1PreparedStatement[] = [];
  for (let i = 0; i < 60; i += 1) {
    const wid = randomUUID();
    const uid = i < 40 ? userIds[0]! : userIds[i % userIds.length]!;
    const gid = i % 2 === 0 ? groupIds[0]! : null;
    const gameIdx = i < 20 ? i % 5 : 100 + (i % 20);
    const { team, provider } = teamDefs[gameIdx % teamDefs.length]!;
    const canonicalGameId = `${provider}-g${gameIdx}`;
    const routeId = `${canonicalGameId}-${team.slug}`;
    const sport = team.sport;
    const marketId =
      sport === "soccer" ? "soccer-match-result" : "baseball-moneyline";
    const selectionId = i % 2 === 0 ? "home" : "away";
    const createdAt = now - (60 - i) * 60_000;
    wagerStmts.push(
      db
        .prepare(
          `INSERT INTO wagers (id, user_id, group_id, canonical_game_id, route_id, sport, market_id, selection_id, market_label, selection_label, line_tenths, price_hundredths, stake, potential_return, matchup, competition, scheduled_at, prices_version, rules_version, idempotency_key, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'Match Result', ?9, null, 185, 10, 19, 'Away at Home', 'League', ?10, '1', '1', ?11, ?12)`,
        )
        .bind(
          wid,
          uid,
          gid,
          canonicalGameId,
          routeId,
          sport,
          marketId,
          selectionId,
          selectionId === "home" ? "Home" : "Away",
          now + (gameIdx < 100 ? 86_400_000 : -86_400_000),
          randomUUID(),
          createdAt,
        ),
      db
        .prepare(
          `INSERT INTO credit_entries (id, user_id, kind, amount, reason, wager_id, outcome, settlement_run_id, created_at)
           VALUES (?1, ?2, 'stake', -10, 'wager placed', ?3, null, null, ?4)`,
        )
        .bind(randomUUID(), uid, wid, createdAt),
    );
    if (i >= 20 && i < 40) {
      wagerStmts.push(
        db
          .prepare(
            `INSERT INTO credit_entries (id, user_id, kind, amount, reason, wager_id, outcome, settlement_run_id, created_at)
             VALUES (?1, ?2, 'return', ?3, 'wager settled', ?4, ?5, ?6, ?7)`,
          )
          .bind(
            randomUUID(),
            uid,
            i % 2 === 0 ? 19 : 0,
            wid,
            i % 2 === 0 ? "won" : "lost",
            firstRunId,
            createdAt + 1000,
          ),
      );
    }
  }
  const c1 = randomUUID();
  const c2 = randomUUID();
  const firstDef = teamDefs[0]!;
  const firstCanonical = `${firstDef.provider}-g0`;
  const firstRoute = `${firstCanonical}-${firstDef.team.slug}`;
  wagerStmts.push(
    db
      .prepare(
        `INSERT INTO game_comments (id, group_id, canonical_game_id, user_id, parent_comment_id, phase, body, created_at)
         VALUES (?1, ?2, ?3, ?4, null, 'before', 'Easy win', ?5)`,
      )
      .bind(c1, groupIds[0], firstCanonical, userIds[0], now),
    db
      .prepare(
        `INSERT INTO game_comments (id, group_id, canonical_game_id, user_id, parent_comment_id, phase, body, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'before', 'No chance', ?6)`,
      )
      .bind(c2, groupIds[0], firstCanonical, userIds[1], c1, now + 1000),
  );
  for (let i = 0; i < 24; i += 1) {
    wagerStmts.push(
      db
        .prepare(
          `INSERT INTO buddy_messages (id, conversation, user_id, session_hash, ip_hash, role, text, route, fact_ids, status, created_at)
           VALUES (?1, ?2, ?3, 'sh', 'ih', 'user', 'hi', '/', '[]', 'ok', ?4)`,
        )
        .bind(randomUUID(), randomUUID(), userIds[0], now - i * 10_000),
    );
  }
  for (let i = 0; i < wagerStmts.length; i += 50) {
    await db.batch(wagerStmts.slice(i, i + 50));
  }
  return { userId: userIds[0]!, routeId: firstRoute };
}

async function runLocalBench() {
  const persistDir = "/tmp/plan-bet-bench-d1";
  rmSync(persistDir, { recursive: true, force: true });
  mkdirSync(persistDir, { recursive: true });

  execFileSync(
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
      persistDir,
    ],
    { cwd: root, input: "y\n", stdio: ["pipe", "ignore", "pipe"] },
  );

  await register(
    pathToFileURL(resolve(root, "scripts/verify/cloudflare-workers-hook.mjs"))
      .href,
    { parentURL: import.meta.url },
  );
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy({
    configPath: resolve(root, "wrangler.jsonc"),
    environment: "preview",
    persist: { path: `${persistDir}/v3` },
    remoteBindings: false,
  });

  const { teams: seedTeams } = await import(
    pathToFileURL(resolve(root, "src/lib/server/domain/seed.ts")).href
  );
  const counters: D1Counters = { roundTrips: 0, statements: 0 };
  const rawDb = proxy.env.DB as D1Database;
  const { userId, routeId } = await seedBenchData(rawDb, seedTeams);

  const instrumentedDb = instrumentD1(rawDb, counters);
  (globalThis as Record<string, unknown>).__MP_CF_ENV = {
    ...proxy.env,
    DB: instrumentedDb,
  };

  const measure = async (label: string, fn: () => Promise<unknown>) => {
    counters.roundTrips = 0;
    counters.statements = 0;
    const t0 = performance.now();
    await fn();
    const ms = Number((performance.now() - t0).toFixed(2));
    return {
      operation: label,
      d1RoundTrips: counters.roundTrips,
      d1Statements: counters.statements,
      localMs: ms,
      // Estimated ENAM round-trip latency from GRU (~160ms per D1 round trip)
      estProdDbMs: counters.roundTrips * 160,
    };
  };

  const { checkDatabaseConnection } = await import(
    pathToFileURL(resolve(root, "src/lib/server/db/client.ts")).href
  );
  const { getProviderHealthDefinitions } = await import(
    pathToFileURL(resolve(root, "src/lib/server/providers/registry.ts")).href
  );
  const { getProviderHealthState, getLastAiGenerationAt } = await import(
    pathToFileURL(resolve(root, "src/lib/server/data/sports-repository.ts"))
      .href
  );
  const { getSystemMetrics } = await import(
    pathToFileURL(resolve(root, "src/lib/server/data/system-metrics.ts")).href
  );
  const { publishReadModels } = await import(
    pathToFileURL(resolve(root, "src/lib/server/data/publish.ts")).href
  );
  const { settleWagers } = await import(
    pathToFileURL(resolve(root, "src/lib/server/data/settlement.ts")).href
  );
  const { getCreditSummary, loadAccountChipMetrics } = await import(
    pathToFileURL(resolve(root, "src/lib/server/data/credits.ts")).href
  );
  const {
    countOpenWagers,
    getRecordSlices,
    listGroupMatchActivity,
    listGroupWagersForGame,
    listWagerHistory,
    listWagersForGame,
    readGameForWager,
  } = await import(
    pathToFileURL(resolve(root, "src/lib/server/data/wagers-repository.ts"))
      .href
  );
  const {
    getGroupBySlug,
    getGroupLeaderboard,
    isGroupMember,
    listGroupMembers,
    listGroupsForUser,
    listPendingInvites,
  } = await import(
    pathToFileURL(resolve(root, "src/lib/server/data/groups-repository.ts"))
      .href
  );
  const { listCommentThreads } = await import(
    pathToFileURL(resolve(root, "src/lib/server/data/game-comments.ts")).href
  );

  const results = [];

  results.push(
    await measure("GET /api/health (DB part)", async () => {
      await checkDatabaseConnection();
      const defs = getProviderHealthDefinitions();
      await Promise.all(
        Object.values(defs).map((d: { provider: string }) =>
          getProviderHealthState(d.provider),
        ),
      );
      await getLastAiGenerationAt();
    }),
  );

  results.push(
    await measure("GET /system (getSystemMetrics)", async () => {
      await getSystemMetrics();
    }),
  );

  results.push(
    await measure("Job: publishReadModels (150 games)", async () => {
      await publishReadModels();
    }),
  );

  results.push(
    await measure("Signed-in /you (layout + page)", async () => {
      await loadAccountChipMetrics(userId);
      await Promise.all([
        getCreditSummary(userId),
        countOpenWagers(userId),
        listWagerHistory(userId, { outcome: "open", limit: 5, offset: 0 }),
        listWagerHistory(userId, { outcome: "settled", limit: 3, offset: 0 }),
        getRecordSlices(userId),
        listWagerHistory(userId, { limit: 20, offset: 0 }),
      ]);
    }),
  );

  results.push(
    await measure("Signed-in /games/[id] (layout+wagering+disc)", async () => {
      await loadAccountChipMetrics(userId);
      await Promise.all([
        (async () => {
          const game = await readGameForWager(routeId);
          if (!game) return;
          await Promise.all([
            getCreditSummary(userId),
            listWagersForGame(userId, game.canonicalId),
            listGroupsForUser(userId),
            getRecordSlices(userId),
            listGroupWagersForGame(userId, game.canonicalId),
          ]);
        })(),
        (async () => {
          const memberships = await listGroupsForUser(userId);
          if (!memberships.length) return;
          const game = await readGameForWager(routeId);
          if (!game) return;
          await Promise.all([
            listCommentThreads(userId, game.canonicalId),
            listWagersForGame(userId, game.canonicalId),
          ]);
        })(),
      ]);
    }),
  );

  results.push(
    await measure("Signed-in /groups/[slug] (layout+page)", async () => {
      await loadAccountChipMetrics(userId);
      const group = await getGroupBySlug("group-0");
      if (!group) return;
      await isGroupMember(group.id, userId);
      await Promise.all([
        listGroupMembers(group.id),
        getGroupLeaderboard(group.id),
        listGroupMatchActivity(group.id, 20),
        listPendingInvites(group.id),
      ]);
    }),
  );

  results.push(
    await measure("Job: settleWagers (20 open wagers)", async () => {
      await settleWagers({ requestId: "bench-settle" });
    }),
  );

  console.table(results);
  await proxy.dispose();
  rmSync(persistDir, { recursive: true, force: true });
}

async function runProdBench() {
  const base = "https://matchday.tendo.ar";
  const homeHtml = await (await fetch(`${base}/`)).text();
  const gamePath =
    homeHtml.match(/\/games\/[a-zA-Z0-9_-]+/)?.[0] ?? "/games/mlb-nyy-01";
  const paths = ["/", gamePath, "/rules", "/system", "/api/health"];
  const rows = [];
  for (const p of paths) {
    const ttfbs: number[] = [];
    const totals: number[] = [];
    let cache = "";
    for (let i = 0; i < 5; i += 1) {
      const out = execFileSync(
        "curl",
        [
          "-sS",
          "-o",
          "/dev/null",
          "-w",
          "%{time_starttransfer} %{time_total} %header{x-mp-cache}",
          "-H",
          "accept-encoding: gzip",
          `${base}${p}`,
        ],
        { encoding: "utf8" },
      ).trim();
      const [ttfb, total, mpCache] = out.split(" ");
      ttfbs.push(Math.round(Number(ttfb) * 1000));
      totals.push(Math.round(Number(total) * 1000));
      cache = mpCache || "-";
    }
    ttfbs.sort((a, b) => a - b);
    totals.sort((a, b) => a - b);
    rows.push({
      path: p,
      cache,
      ttfbMedianMs: ttfbs[2],
      totalMedianMs: totals[2],
      samplesMs: ttfbs.join(","),
    });
  }
  console.table(rows);
}

if (mode === "prod") {
  await runProdBench();
} else {
  await runLocalBench();
}
