import { env } from "cloudflare:workers";
import { createHmac } from "node:crypto";
import { providerEnv } from "../providers/worker-env";

/** Codes one address may be sent per hour. */
export const EMAIL_CODE_PER_EMAIL_HOURLY = 5;
/** Codes one client IP may request per hour, across all addresses. */
export const EMAIL_CODE_PER_IP_HOURLY = 20;

const HOUR_MS = 60 * 60 * 1000;
const RETAIN_MS = 24 * HOUR_MS;

/**
 * Keyed hash, so the table never holds a raw address or IP and cannot be
 * reversed by hashing a list of known emails without the secret.
 */
function quotaHash(kind: "email" | "ip", value: string): string {
  const secret = providerEnv("BETTER_AUTH_SECRET");
  if (!secret) throw new Error("BETTER_AUTH_SECRET is not configured");
  const key = createHmac("sha256", secret).update("email-code-quota").digest();
  return createHmac("sha256", key).update(`${kind}:${value}`).digest("hex");
}

/**
 * One conditional insert, the same pattern as `claimBuddyTurn`: the row
 * exists only when this email and this IP are both under their hourly cap.
 * No count is read first; the WHERE is the quota, so two concurrent
 * requests cannot both slip under it.
 */
export async function claimEmailCodeRequest(input: {
  /** Already trimmed and lowercased. */
  email: string;
  ip: string;
  now?: Date;
}): Promise<boolean> {
  const database = env.DB;
  if (!database) throw new Error("DB binding is not configured");
  const now = (input.now ?? new Date()).getTime();
  const emailHash = quotaHash("email", input.email);
  const ipHash = quotaHash("ip", input.ip);

  const [, claim] = await database.batch([
    database
      .prepare("DELETE FROM email_code_requests WHERE created_at < ?1")
      .bind(now - RETAIN_MS),
    database
      .prepare(
        `INSERT INTO email_code_requests (id, email_hash, ip_hash, created_at)
         SELECT ?1, ?2, ?3, ?4
         WHERE (
           SELECT count(*) FROM email_code_requests
           WHERE email_hash = ?2 AND created_at >= ?5
         ) < ?6
         AND (
           SELECT count(*) FROM email_code_requests
           WHERE ip_hash = ?3 AND created_at >= ?5
         ) < ?7`,
      )
      .bind(
        crypto.randomUUID(),
        emailHash,
        ipHash,
        now,
        now - HOUR_MS,
        EMAIL_CODE_PER_EMAIL_HOURLY,
        EMAIL_CODE_PER_IP_HOURLY,
      ),
  ]);
  return claim?.meta.changes === 1;
}
