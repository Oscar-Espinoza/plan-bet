import { env } from "cloudflare:workers";
import type { RequestHandler } from "./$types";
import {
  evaluateTablesAndMigrations,
  isDatabaseConfigured,
} from "#lib/server/db/client";
import { PUBLISH_LAST_AT_KEY } from "#lib/server/data/publish";
import {
  readHealthSnapshot,
  type ProviderHealthState,
} from "#lib/server/data/sports-repository";
import { apiSuccess, createRouteContext } from "#lib/server/api-response";
import { getProviderHealthDefinitions } from "#lib/server/providers/registry";

const headers = { "Cache-Control": "no-store" };

// Providers that actually write rows to ingestion_runs.
const INGESTION_PROVIDERS = [
  "football-data",
  "mlb-stats",
  "baseball-savant",
  "fixture-context",
] as const;

export const GET: RequestHandler = async () => {
  const context = createRouteContext("GET /api/health");
  const definitions = getProviderHealthDefinitions();
  const configured = isDatabaseConfigured();
  const dbStartedAt = Date.now();

  const [dbResult, versionRaw, lastPublishedAt] = await Promise.all([
    configured
      ? readHealthSnapshot(INGESTION_PROVIDERS).then(
          (snapshot) => ({
            ok: true as const,
            snapshot,
            durationMs: Date.now() - dbStartedAt,
          }),
          () => ({
            ok: false as const,
            durationMs: Date.now() - dbStartedAt,
          }),
        )
      : Promise.resolve(null),
    env.PUBLIC?.get("publish:version").catch(() => null),
    env.PUBLIC?.get(PUBLISH_LAST_AT_KEY).catch(() => null),
  ]);

  const database = !configured
    ? {
        status: "unconfigured" as const,
        durationMs: 0,
        missingTables: [] as string[],
        pendingMigrations: null as number | null,
      }
    : dbResult?.ok
      ? {
          status: "healthy" as const,
          durationMs: dbResult.durationMs,
          ...evaluateTablesAndMigrations(
            dbResult.snapshot.tables,
            dbResult.snapshot.migrations,
          ),
        }
      : {
          status: "unavailable" as const,
          durationMs: dbResult?.durationMs ?? 0,
          missingTables: [] as string[],
          pendingMigrations: null as number | null,
        };

  const byProvider: Map<string, ProviderHealthState> = dbResult?.ok
    ? dbResult.snapshot.byProvider
    : new Map();

  const providerChecks = {} as Record<
    keyof typeof definitions,
    {
      configured: boolean;
      status: string;
      lastRunAt?: string;
      lastSuccessAt?: string;
      lastStatus?: string;
      lastErrorCode?: string;
      lastDurationMs?: number;
      lastGenerationAt?: string;
    }
  >;

  for (const [key, definition] of Object.entries(definitions) as [
    keyof typeof definitions,
    (typeof definitions)[keyof typeof definitions],
  ][]) {
    const state = byProvider.get(definition.provider);
    providerChecks[key] = {
      configured: definition.configured,
      status: !definition.configured
        ? "unconfigured"
        : state?.lastStatus === "failed"
          ? "degraded"
          : "configured",
      lastRunAt: state?.lastRunAt?.toISOString(),
      lastSuccessAt: state?.lastSuccessAt?.toISOString(),
      lastStatus: state?.lastStatus,
      lastErrorCode: state?.lastErrorCode,
      lastDurationMs: state?.lastDurationMs ?? undefined,
    };
  }

  if (dbResult?.ok && dbResult.snapshot.lastAiGenerationAt) {
    providerChecks.openai.lastGenerationAt =
      dbResult.snapshot.lastAiGenerationAt.toISOString();
  }

  const schema: "current" | "outdated" | "unknown" =
    database.status !== "healthy"
      ? "unknown"
      : database.missingTables.length > 0 ||
          (database.pendingMigrations ?? 0) > 0
        ? "outdated"
        : database.pendingMigrations === null
          ? "unknown"
          : "current";

  const providerDegraded = Object.values(providerChecks).some(
    (check) => check.status !== "configured",
  );
  const status =
    database.status !== "healthy"
      ? "unavailable"
      : schema !== "current" || providerDegraded
        ? "degraded"
        : "healthy";

  const version = versionRaw?.trim() || "0";

  return apiSuccess(
    {
      status,
      checks: {
        app: { status: "healthy" },
        database: {
          configured,
          status: database.status,
          durationMs: database.durationMs,
          schema,
          missingTables: database.missingTables.length,
          pendingMigrations: database.pendingMigrations,
        },
        ...providerChecks,
      },
      publish: {
        version,
        lastPublishedAt: lastPublishedAt ?? undefined,
      },
    },
    context,
    {
      status: status === "unavailable" ? 503 : 200,
      headers,
    },
  );
};
