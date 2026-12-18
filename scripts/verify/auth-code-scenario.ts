/**
 * Email-code sign-in against a throwaway local D1 and a local
 * `wrangler dev --env preview` (migrated into a temp dir, deleted after).
 * Needs a fresh `pnpm build`; about thirty seconds.
 *
 *   pnpm build && pnpm verify:auth
 *
 * What must not break:
 * - a code expires, and a code stops working after five wrong tries;
 * - asking for a code answers the same for a known and an unknown address;
 * - the per-email and per-IP hourly caps hold;
 * - users who signed up with GitHub (verified or not) sign in by code to
 *   the same user id, keeping their credits.
 * No real email leaves: RESEND_API_KEY is a dummy, so the send fails and the
 * script reads the code from D1 with the auth secret.
 * Prints AUTH CODE OK.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { symmetricDecrypt } from "better-auth/crypto";
import { root } from "./d1-local.ts";
import { assertLocalBase } from "./local-db-guard.ts";

const PORT = 8797;
const BASE = assertLocalBase(`http://localhost:${PORT}`);
const SECRET = randomBytes(32).toString("hex");
const DAY_MS = 24 * 60 * 60 * 1000;

type Row = Record<string, unknown>;
type SqliteDb = {
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    all: (...values: unknown[]) => Row[];
    run: (...values: unknown[]) => void;
  };
  close: () => void;
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDb;
};

const failures: string[] = [];
function check(ok: boolean, step: string, detail?: unknown) {
  if (ok) {
    console.log(`ok   ${step}`);
    return;
  }
  const line = `${step}: ${JSON.stringify(detail)}`;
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

function openDb(persistTo: string): SqliteDb {
  const dir = join(persistTo, "v3/d1/miniflare-D1DatabaseObject");
  const file = readdirSync(dir).find((name) => name.endsWith(".sqlite"));
  if (!file) throw new Error(`no local D1 file in ${dir}`);
  const db = new DatabaseSync(join(dir, file));
  db.exec("PRAGMA busy_timeout = 5000;");
  return db;
}

function startServer(persistTo: string): ChildProcess {
  const vars = {
    PUBLIC_SITE_URL: BASE,
    BETTER_AUTH_SECRET: SECRET,
    RESEND_API_KEY: "re_dummy_for_local_scenario",
    EMAIL_FROM: "Te lo dije <no-reply@example.invalid>",
    MATCHDAY_DATA_MODE: "demo",
  };
  const args = [
    "exec",
    "wrangler",
    "dev",
    "--env",
    "preview",
    "--port",
    String(PORT),
    "--persist-to",
    persistTo,
    "--show-interactive-dev-session=false",
    ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`]),
  ];
  return spawn("pnpm", args, {
    cwd: root,
    env: { ...process.env, CI: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
}

async function waitForServer(server: ChildProcess) {
  let log = "";
  server.stdout?.on("data", (chunk) => (log += String(chunk)));
  server.stderr?.on("data", (chunk) => (log += String(chunk)));
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`wrangler exited:\n${log}`);
    try {
      const response = await fetch(`${BASE}/api/auth/ok`);
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`wrangler dev did not start:\n${log}`);
}

let ipCounter = 0;
function freshIp() {
  ipCounter += 1;
  return `203.0.113.${ipCounter}`;
}

async function post(path: string, body: unknown, ip: string) {
  const response = await fetch(`${BASE}/api/auth${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: BASE,
      "cf-connecting-ip": ip,
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let json: Row | null = null;
  try {
    json = JSON.parse(text) as Row;
  } catch {
    json = null;
  }
  return {
    status: response.status,
    text,
    json,
    cookie: response.headers.get("set-cookie") ?? "",
  };
}

function sendCode(email: string, ip = freshIp()) {
  return post(
    "/email-otp/send-verification-otp",
    { email, type: "sign-in" },
    ip,
  );
}

function signIn(email: string, otp: string, ip = freshIp()) {
  return post("/sign-in/email-otp", { email, otp }, ip);
}

async function readCode(db: SqliteDb, email: string): Promise<string> {
  const [row] = db
    .prepare(
      "SELECT value FROM verification WHERE identifier = ? ORDER BY created_at DESC LIMIT 1",
    )
    .all(`sign-in-otp-${email}`);
  const value = String(row?.value ?? "");
  const stored = value.slice(0, value.lastIndexOf(":"));
  return symmetricDecrypt({ key: SECRET, data: stored });
}

function wrong(code: string) {
  return String((Number(code) + 1) % 1_000_000).padStart(6, "0");
}

function seedUser(
  db: SqliteDb,
  input: { email: string; verified: boolean; provider?: string },
) {
  const id = randomUUID();
  const now = Date.now();
  db.prepare(
    "INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, "Seeded", input.email, input.verified ? 1 : 0, now, now);
  if (input.provider) {
    db.prepare(
      "INSERT INTO account (id, account_id, provider_id, user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(randomUUID(), randomUUID(), input.provider, id, now, now);
  }
  return id;
}

function userByEmail(db: SqliteDb, email: string) {
  return db.prepare("SELECT * FROM user WHERE email = ?").all(email);
}

async function main() {
  if (!existsSync(resolve(root, ".svelte-kit/cloudflare/_worker.js"))) {
    throw new Error("Run `pnpm build` first.");
  }
  const persistTo = mkdtempSync(join(tmpdir(), "matchday-auth-code-"));
  let server: ChildProcess | undefined;
  try {
    migrate(persistTo);
    const db = openDb(persistTo);
    const githubVerified = "gh-verified@example.com";
    const githubUnverified = "gh-unverified@example.com";
    const githubVerifiedId = seedUser(db, {
      email: githubVerified,
      verified: true,
      provider: "github",
    });
    const githubUnverifiedId = seedUser(db, {
      email: githubUnverified,
      verified: false,
      provider: "github",
    });

    server = startServer(persistTo);
    await waitForServer(server);

    // 1. Same answer for a known and an unknown address.
    const known = await sendCode(githubVerified);
    const unknown = await sendCode("nobody-yet@example.com");
    check(
      known.status === 200 &&
        unknown.status === 200 &&
        known.text === unknown.text,
      "send answers the same for known and unknown email",
      { known: known.text, unknown: unknown.text },
    );
    const otherType = await post(
      "/email-otp/send-verification-otp",
      { email: githubVerified, type: "forget-password" },
      freshIp(),
    );
    const otherTypeUnknown = await post(
      "/email-otp/send-verification-otp",
      { email: "nobody-else@example.com", type: "forget-password" },
      freshIp(),
    );
    check(
      otherType.status === 400 && otherType.text === otherTypeUnknown.text,
      "non sign-in code types are refused the same for any email",
      [otherType.status, otherType.text, otherTypeUnknown.text],
    );
    const reset = await post(
      "/email-otp/reset-password",
      { email: githubVerified, otp: "000000", password: "x".repeat(12) },
      freshIp(),
    );
    check(reset.status === 404, "unused email-otp endpoints are disabled", [
      reset.status,
    ]);

    // 2. GitHub user with a verified email: same user, GitHub row untouched.
    const ghCode = await readCode(db, githubVerified);
    check(/^\d{6}$/.test(ghCode), "code is six digits", ghCode.length);
    const ghSignIn = await signIn(githubVerified, ghCode);
    check(
      ghSignIn.status === 200 &&
        (ghSignIn.json?.user as Row | undefined)?.id === githubVerifiedId,
      "GitHub user (verified) signs in by code to the same user id",
      { status: ghSignIn.status, body: ghSignIn.text },
    );
    check(
      userByEmail(db, githubVerified).length === 1,
      "no duplicate user for the GitHub address",
    );
    const reuse = await signIn(githubVerified, ghCode);
    check(reuse.status === 400, "a used code cannot sign in again", [
      reuse.status,
      reuse.text,
    ]);

    // Session lifetime is about six months.
    const [session] = db
      .prepare(
        "SELECT expires_at FROM session WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
      )
      .all(githubVerifiedId);
    const days = (Number(session?.expires_at) - Date.now()) / DAY_MS;
    check(days > 175 && days < 185, "session lasts about 180 days", days);

    // 3. GitHub user whose email was never verified: same user id kept.
    await sendCode(githubUnverified);
    const unverifiedSignIn = await signIn(
      githubUnverified,
      await readCode(db, githubUnverified),
    );
    check(
      unverifiedSignIn.status === 200 &&
        (unverifiedSignIn.json?.user as Row | undefined)?.id ===
          githubUnverifiedId,
      "GitHub user (unverified) signs in by code to the same user id",
      { status: unverifiedSignIn.status, body: unverifiedSignIn.text },
    );

    // 4. New address creates an account named from the address.
    const newcomer = "Newcomer.Person@Example.com";
    await sendCode(newcomer);
    const created = await signIn(
      newcomer,
      await readCode(db, newcomer.toLowerCase()),
    );
    const createdRows = userByEmail(db, newcomer.toLowerCase());
    check(
      created.status === 200 &&
        createdRows.length === 1 &&
        createdRows[0]?.name === "newcomer.person" &&
        createdRows[0]?.image === null &&
        createdRows[0]?.email_verified === 1,
      "new address creates one verified account",
      createdRows,
    );

    // 5. Five wrong tries, then the code is dead even when right.
    const target = "attempts@example.com";
    await sendCode(target);
    const right = await readCode(db, target);
    const ip = freshIp();
    const statuses: unknown[] = [];
    for (let i = 0; i < 5; i += 1) {
      const attempt = await signIn(target, wrong(right), ip);
      statuses.push(attempt.json?.code);
    }
    check(
      statuses.every((code) => code === "INVALID_OTP"),
      "wrong tries 1–5 say INVALID_OTP",
      statuses,
    );
    const sixth = await signIn(target, right, ip);
    check(
      sixth.status === 403 && sixth.json?.code === "TOO_MANY_ATTEMPTS",
      "right code after five wrong tries is refused",
      [sixth.status, sixth.text],
    );
    const afterLock = await signIn(target, right, freshIp());
    check(afterLock.status !== 200, "the locked code stays dead", [
      afterLock.status,
    ]);

    // A resend inside the window repeats the code and keeps spent tries.
    const resendTarget = "resend@example.com";
    await sendCode(resendTarget);
    const first = await readCode(db, resendTarget);
    await signIn(resendTarget, wrong(first));
    await signIn(resendTarget, wrong(first));
    await sendCode(resendTarget);
    const second = await readCode(db, resendTarget);
    const [stored] = db
      .prepare(
        "SELECT value FROM verification WHERE identifier = ? ORDER BY created_at DESC LIMIT 1",
      )
      .all(`sign-in-otp-${resendTarget}`);
    check(
      first === second && String(stored?.value).endsWith(":2"),
      "resend reuses the live code without resetting tries",
      { same: first === second, value: String(stored?.value).slice(-2) },
    );

    // 6. Expiry.
    const expiring = "expiry@example.com";
    await sendCode(expiring);
    const expiringCode = await readCode(db, expiring);
    const [ttlRow] = db
      .prepare(
        "SELECT expires_at FROM verification WHERE identifier = ? ORDER BY created_at DESC LIMIT 1",
      )
      .all(`sign-in-otp-${expiring}`);
    const ttlMinutes = (Number(ttlRow?.expires_at) - Date.now()) / 60_000;
    check(
      ttlMinutes > 9 && ttlMinutes <= 10,
      "code expires in 10 minutes",
      ttlMinutes,
    );
    db.prepare(
      "UPDATE verification SET expires_at = ? WHERE identifier = ?",
    ).run(Date.now() - 1000, `sign-in-otp-${expiring}`);
    const late = await signIn(expiring, expiringCode);
    check(
      late.status === 400 && late.json?.code === "OTP_EXPIRED",
      "expired code is refused",
      [late.status, late.text],
    );

    // 7. Per-email cap: five an hour, whatever the IP.
    const capped = "capped@example.com";
    const sends: number[] = [];
    for (let i = 0; i < 6; i += 1) sends.push((await sendCode(capped)).status);
    check(
      sends.slice(0, 5).every((s) => s === 200) && sends[5] === 429,
      "sixth code for one email in an hour is refused",
      sends,
    );
    const unknownCapped = "never-seen@example.com";
    const unknownSends: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      unknownSends.push((await sendCode(unknownCapped)).status);
    }
    check(
      JSON.stringify(unknownSends) === JSON.stringify(sends),
      "cap answers the same for an unknown email",
      unknownSends,
    );

    // 8. Per-IP cap: twenty an hour across addresses. Five real sends
    // (under the loose 6/min memory filter) plus fifteen rows with the same
    // IP hash fill the hour.
    const sharedIp = "198.51.100.7";
    const ipStatuses: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      ipStatuses.push((await sendCode(`ip-${i}@example.com`, sharedIp)).status);
    }
    const [{ ip_hash: ipHash } = {}] = db
      .prepare(
        "SELECT ip_hash FROM email_code_requests ORDER BY created_at DESC LIMIT 1",
      )
      .all();
    for (let i = 0; i < 15; i += 1) {
      db.prepare(
        "INSERT INTO email_code_requests (id, email_hash, ip_hash, created_at) VALUES (?, ?, ?, ?)",
      ).run(randomUUID(), `filler-${i}`, ipHash, Date.now());
    }
    const overIp = await sendCode("one-more@example.com", sharedIp);
    const otherIp = await sendCode("one-more@example.com", freshIp());
    check(
      ipStatuses.every((s) => s === 200) &&
        overIp.status === 429 &&
        overIp.json?.code === "TOO_MANY_CODE_REQUESTS" &&
        otherIp.status === 200,
      "21st code from one IP in an hour is refused, other IPs unaffected",
      { ipStatuses, over: overIp.text, other: otherIp.status },
    );

    // The quota table holds no raw address or IP.
    const raw = db
      .prepare(
        "SELECT count(*) AS n FROM email_code_requests WHERE email_hash LIKE '%@%' OR ip_hash LIKE '%.%'",
      )
      .all();
    check(Number(raw[0]?.n) === 0, "quota rows hold only hashes", raw);

    // 9. Malformed emails (including padded or double-dot addresses) burn no quota.
    const countQuota = () =>
      Number(
        db.prepare("SELECT count(*) AS n FROM email_code_requests").all()[0]?.n,
      );
    const beforeBad = countQuota();
    const paddedBad = await sendCode(" ct@example.com ");
    const doubleDotBad = await sendCode("a..b@example.com");
    const afterBad = countQuota();
    check(
      paddedBad.status === 400 &&
        paddedBad.json?.code === "INVALID_EMAIL" &&
        doubleDotBad.status === 400 &&
        doubleDotBad.json?.code === "INVALID_EMAIL" &&
        afterBad === beforeBad,
      "malformed emails return INVALID_EMAIL and burn no quota",
      {
        padded: paddedBad.status,
        doubleDot: doubleDotBad.status,
        delta: afterBad - beforeBad,
      },
    );

    // 10. Malicious callbackUrl values fall back to /you (no open redirect or 500).
    const badCallbacks = [
      "/.//evil.com",
      "https://matchday.invalid//evil.com",
      "https://matchday.invalid/\\evil.com",
      "/\\evil.com",
      "/%2f/evil.com",
    ];
    const signedOutBad: string[] = [];
    for (const cb of badCallbacks) {
      const res = await fetch(
        `${BASE}/sign-in/__data.json?callbackUrl=${encodeURIComponent(cb)}`,
      );
      const text = await res.text();
      if (res.status !== 200 || text.includes("evil.com")) {
        signedOutBad.push(`${cb} -> ${res.status} ${text.slice(0, 120)}`);
      }
    }
    check(
      signedOutBad.length === 0,
      "signed-out /sign-in rejects protocol-relative and external callbackUrls",
      signedOutBad,
    );
    const sessionCookie = ghSignIn.cookie.split(";")[0] ?? "";
    const signedInRedirect = await fetch(
      `${BASE}/sign-in?callbackUrl=${encodeURIComponent("/.//evil.com")}`,
      { headers: { cookie: sessionCookie }, redirect: "manual" },
    );
    check(
      signedInRedirect.status === 303 &&
        signedInRedirect.headers.get("location") === "/you",
      "signed-in /sign-in redirects bad callbackUrl to /you",
      {
        status: signedInRedirect.status,
        location: signedInRedirect.headers.get("location"),
      },
    );
    db.close();
  } finally {
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        // already gone
      }
    }
    rmSync(persistTo, { recursive: true, force: true });
  }

  if (failures.length) {
    console.error(`\n${failures.length} failure(s)`);
    process.exit(1);
  }
  console.log("\nAUTH CODE OK");
  process.exit(0);
}

await main();
