import type { ZodType } from "zod";

/**
 * Mutation routes (T08+): call guards in this order — `isSameOrigin`, then
 * `requireAccount`, then `readJsonBody`.
 */

const DEFAULT_CALLBACK_URL = "/you";
// Any origin works; it exists only so a relative path can be resolved and its
// origin compared. It is never rendered or navigated to.
const CALLBACK_BASE = "https://matchday.invalid";

/**
 * Browsers always send `Origin` on a POST, so a missing header means a
 * non-browser caller and gets the same rejection as a mismatched one.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}

const ENCODED_PATH_SEPARATOR = /%2f|%5c/i;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/**
 * Only ever an on-site path. Rejects non-root-relative values, backslashes,
 * control characters, encoded path separators and dot-segment chains that
 * collapse to a protocol-relative path like `/.//evil.com`.
 */
export function safeCallbackUrl(value: string | undefined): string {
  if (!value) return DEFAULT_CALLBACK_URL;
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    hasControlChar(value)
  ) {
    return DEFAULT_CALLBACK_URL;
  }
  try {
    const resolved = new URL(value, CALLBACK_BASE);
    if (resolved.origin !== CALLBACK_BASE) return DEFAULT_CALLBACK_URL;
    if (
      !resolved.pathname.startsWith("/") ||
      resolved.pathname.startsWith("//") ||
      ENCODED_PATH_SEPARATOR.test(resolved.pathname)
    ) {
      return DEFAULT_CALLBACK_URL;
    }
    const candidate = `${resolved.pathname}${resolved.search}${resolved.hash}`;
    if (new URL(candidate, CALLBACK_BASE).origin !== CALLBACK_BASE) {
      return DEFAULT_CALLBACK_URL;
    }
    return candidate;
  } catch {
    return DEFAULT_CALLBACK_URL;
  }
}

export type JsonBodyResult<T> = { ok: true; data: T } | { ok: false };

/**
 * Bounds the payload before parsing, so an oversized body never reaches Zod.
 * Every failure mode (unreadable body, oversized, malformed JSON, schema
 * mismatch) collapses to the same undetailed `{ ok: false }`.
 */
export async function readJsonBody<T>(
  request: Request,
  schema: ZodType<T>,
  maxBytes = 64 * 1024,
): Promise<JsonBodyResult<T>> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false };
  }
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    return { ok: false };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(text || "{}");
  } catch {
    return { ok: false };
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) return { ok: false };
  return { ok: true, data: parsed.data };
}
