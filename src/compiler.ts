import { FirecrawlApiError, FirecrawlClient, type FetchLike } from "./firecrawl";
import { buildGeneratedSkillMarkdown, PRESET_MAP } from "./presets";
import {
  computeAnonymousVisitorHash,
  detectGatedBoundary,
  extractCallerFirecrawlKey,
  isAuthOrRestrictedRoute,
  isSameSiteUrl,
  RESERVED_SLUGS,
  sanitizeSlug,
  validatePublicTargetUrl,
  verifyWebhookAuth,
} from "./security";
import {
  rowToCompiledServer,
  type CompiledServer,
  type DriftEventRow,
  type McpToolDefinition,
  type ServerRow,
  type VerificationReceipt,
  type VerificationStage,
  type WorkerEnv,
} from "./types";

export const MAX_HEAL_DEPTH = 2;
const HEAL_COOLDOWN_MS = 10 * 60 * 1000;

export function utcDayString(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getHostedCreditCap(env: WorkerEnv): number {
  const parsed = Number(env.DAILY_HOSTED_CREDIT_CAP ?? "100");
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 100;
}

export function getPerVisitorCreditCap(env: WorkerEnv): number {
  const parsed = Number(env.PER_VISITOR_DAILY_CREDIT_CAP ?? "10");
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 10;
}

export async function getHostedCreditsUsedToday(
  db: D1Database,
  dayUtc: string = utcDayString()
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(credits_used), 0) AS total
       FROM credit_ledger
       WHERE day_utc = ? AND used_byok = 0 AND trigger_source != 'preset_seed'`
    )
    .bind(dayUtc)
    .first<{ total: number }>();
  return Number(row?.total ?? 0);
}

export async function getVisitorCreditsUsedToday(
  db: D1Database,
  visitorHash: string,
  dayUtc: string = utcDayString()
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(credits_used), 0) AS total
       FROM visitor_trial_usage
       WHERE day_utc = ? AND visitor_hash = ?`
    )
    .bind(dayUtc, visitorHash)
    .first<{ total: number }>();
  return Number(row?.total ?? 0);
}

export async function reserveHostedCredits(
  db: D1Database,
  params: {
    dayUtc?: string;
    dailyCap: number;
    estimatedCredits: number;
    triggerSource: "compile" | "tool_call" | "drift_heal";
    slug: string;
    endpoint: string;
    visitorHash?: string | null;
    visitorCap?: number;
  }
): Promise<{ reserved: boolean; reservationId: string | null; reason?: "visitor_cap" | "daily_cap" }> {
  const needed = Math.max(1, Math.round(params.estimatedCredits));
  const dayUtc = params.dayUtc ?? utcDayString();
  const reservationId = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  const enforceVisitorCap = Boolean(params.visitorHash) && typeof params.visitorCap === "number";
  if (enforceVisitorCap && params.visitorHash && typeof params.visitorCap === "number") {
    const results = await db.batch([
      db
        .prepare(
          `INSERT INTO credit_ledger (
            id, day_utc, trigger_source, slug, endpoint, credits_used, used_byok, created_at
          )
          SELECT ?, ?, ?, ?, ?, ?, 0, ?
          WHERE (
            SELECT COALESCE(SUM(credits_used), 0)
            FROM credit_ledger
            WHERE day_utc = ? AND used_byok = 0 AND trigger_source != 'preset_seed'
          ) + ? <= ?
          AND (
            SELECT COALESCE(SUM(credits_used), 0)
            FROM visitor_trial_usage
            WHERE day_utc = ? AND visitor_hash = ?
          ) + ? <= ?`
        )
        .bind(
          reservationId,
          dayUtc,
          params.triggerSource,
          params.slug,
          params.endpoint,
          needed,
          nowIso,
          dayUtc,
          needed,
          params.dailyCap,
          dayUtc,
          params.visitorHash,
          needed,
          params.visitorCap
        ),
      db
        .prepare(
          `INSERT INTO visitor_trial_usage (
            reservation_id, day_utc, visitor_hash, credits_used, created_at
          )
          SELECT ?, ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM credit_ledger WHERE id = ?)`
        )
        .bind(reservationId, dayUtc, params.visitorHash, needed, nowIso, reservationId),
    ]);

    if ((results[0]?.meta?.changes ?? 0) === 1) {
      return { reserved: true, reservationId };
    }

    const visitorUsed = await getVisitorCreditsUsedToday(db, params.visitorHash, dayUtc);
    return {
      reserved: false,
      reservationId: null,
      reason: visitorUsed + needed > params.visitorCap ? "visitor_cap" : "daily_cap",
    };
  }

  const res = await db
    .prepare(
      `INSERT INTO credit_ledger (
        id, day_utc, trigger_source, slug, endpoint, credits_used, used_byok, created_at
      )
      SELECT ?, ?, ?, ?, ?, ?, 0, ?
      WHERE (
        SELECT COALESCE(SUM(credits_used), 0)
        FROM credit_ledger
        WHERE day_utc = ? AND used_byok = 0 AND trigger_source != 'preset_seed'
      ) + ? <= ?`
    )
    .bind(
      reservationId,
      dayUtc,
      params.triggerSource,
      params.slug,
      params.endpoint,
      needed,
      nowIso,
      dayUtc,
      needed,
      params.dailyCap
    )
    .run();

  if ((res.meta?.changes ?? 0) === 1) {
    return { reserved: true, reservationId };
  }
  return { reserved: false, reservationId: null, reason: "daily_cap" };
}

export async function reconcileCreditReservation(
  db: D1Database,
  reservationId: string | null,
  actualCredits: number,
  endpoint?: string
): Promise<void> {
  if (!reservationId) return;
  const normalized = Math.max(0, Math.round(actualCredits));
  if (normalized === 0) {
    await db.batch([
      db.prepare("DELETE FROM credit_ledger WHERE id = ?").bind(reservationId),
      db.prepare("DELETE FROM visitor_trial_usage WHERE reservation_id = ?").bind(reservationId),
    ]);
    return;
  }
  await db.batch([
    endpoint
      ? db
          .prepare("UPDATE credit_ledger SET credits_used = ?, endpoint = ? WHERE id = ?")
          .bind(normalized, endpoint, reservationId)
      : db
          .prepare("UPDATE credit_ledger SET credits_used = ? WHERE id = ?")
          .bind(normalized, reservationId),
    db
      .prepare("UPDATE visitor_trial_usage SET credits_used = ? WHERE reservation_id = ?")
      .bind(normalized, reservationId),
  ]);
}

export async function recordCreditUsage(
  db: D1Database,
  params: {
    triggerSource: "preset_seed" | "compile" | "tool_call" | "drift_heal";
    slug: string;
    endpoint: string;
    creditsUsed: number;
    usedByok: boolean;
  }
): Promise<void> {
  const normalized = Math.max(0, Math.round(params.creditsUsed));
  if (normalized === 0) return;
  const now = new Date();
  await db
    .prepare(
      `INSERT INTO credit_ledger (
        id, day_utc, trigger_source, slug, endpoint, credits_used, used_byok, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      crypto.randomUUID(),
      utcDayString(now),
      params.triggerSource,
      params.slug,
      params.endpoint,
      normalized,
      params.usedByok ? 1 : 0,
      now.toISOString()
    )
    .run();
}

export interface ResolvedFirecrawlAuth {
  dayUtc: string;
  apiKey: string | null;
  usedByok: boolean;
  invalidCallerKey: boolean;
  budgetPaused: boolean;
  visitorLimitReached: boolean;
  hostedUsedToday: number;
  hostedCap: number;
  visitorHash: string | null;
  visitorUsedToday: number;
  visitorCap: number;
}

export async function resolveFirecrawlAuth(
  env: WorkerEnv,
  headers: Headers,
  db: D1Database,
  estimatedHostedCredits = 1
): Promise<ResolvedFirecrawlAuth> {
  const dayUtc = utcDayString();
  const hostedCap = getHostedCreditCap(env);
  const visitorCap = getPerVisitorCreditCap(env);
  const hostedUsedToday = await getHostedCreditsUsedToday(db, dayUtc);
  const visitorHash = await computeAnonymousVisitorHash(headers, env, dayUtc);
  const visitorUsedToday = await getVisitorCreditsUsedToday(db, visitorHash, dayUtc);
  const needed = Math.max(1, estimatedHostedCredits);

  const caller = extractCallerFirecrawlKey(headers);
  if (caller.provided) {
    // Never silently fall back to hosted billing when a caller explicitly sent a malformed key!
    if (!caller.valid || !caller.key) {
      return {
        dayUtc,
        apiKey: null,
        usedByok: true,
        invalidCallerKey: true,
        budgetPaused: false,
        visitorLimitReached: false,
        hostedUsedToday,
        hostedCap,
        visitorHash,
        visitorUsedToday,
        visitorCap,
      };
    }
    return {
      dayUtc,
      apiKey: caller.key,
      usedByok: true,
      invalidCallerKey: false,
      budgetPaused: false,
      visitorLimitReached: false,
      hostedUsedToday,
      hostedCap,
      visitorHash,
      visitorUsedToday,
      visitorCap,
    };
  }

  const hostedKey = env.FIRECRAWL_API_KEY?.trim() ?? "";
  if (!hostedKey) {
    return {
      dayUtc,
      apiKey: null,
      usedByok: false,
      invalidCallerKey: false,
      budgetPaused: false,
      visitorLimitReached: false,
      hostedUsedToday,
      hostedCap,
      visitorHash,
      visitorUsedToday,
      visitorCap,
    };
  }

  if (hostedUsedToday + needed > hostedCap) {
    return {
      dayUtc,
      apiKey: null,
      usedByok: false,
      invalidCallerKey: false,
      budgetPaused: true,
      visitorLimitReached: false,
      hostedUsedToday,
      hostedCap,
      visitorHash,
      visitorUsedToday,
      visitorCap,
    };
  }

  if (visitorUsedToday + needed > visitorCap) {
    return {
      dayUtc,
      apiKey: null,
      usedByok: false,
      invalidCallerKey: false,
      budgetPaused: false,
      visitorLimitReached: true,
      hostedUsedToday,
      hostedCap,
      visitorHash,
      visitorUsedToday,
      visitorCap,
    };
  }

  return {
    dayUtc,
    apiKey: hostedKey,
    usedByok: false,
    invalidCallerKey: false,
    budgetPaused: false,
    visitorLimitReached: false,
    hostedUsedToday,
    hostedCap,
    visitorHash,
    visitorUsedToday,
    visitorCap,
  };
}

function buildCompiledToolsForSite(params: {
  slug: string;
  targetUrl: string;
  domain: string;
  sampleSubpageUrl: string;
  hasAlexandria: boolean;
  verifiedScrapeId: string | null;
  rootStatusCode: number;
}): McpToolDefinition[] {
  const safePrefix = params.slug.replace(/-/g, "_");
  const annotations: McpToolDefinition["annotations"] = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  return [
    {
      name: `search_${safePrefix}`,
      description: `Search public URLs and pages under ${params.domain} using Firecrawl map discovery.`,
      routeTemplate: `${params.targetUrl}?q={query}`,
      mode: params.hasAlexandria ? "alexandria_bridge" : "map",
      sampleArgs: { query: "docs", limit: 10 },
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: `Keyword to search across ${params.domain}.` },
          limit: { type: "number", description: "Max public links to return (1-25).", default: 10 },
          fresh: { type: "boolean", description: "Bypass cache and query Firecrawl live." },
        },
        required: ["query"],
        additionalProperties: false,
      },
      annotations,
      verified: true,
      verificationNote: `Verified via Firecrawl /v2/map on ${params.domain}.`,
    },
    {
      name: `read_${safePrefix}_page`,
      description: `Extract clean main-content markdown and links from any verified public page on ${params.domain}.`,
      routeTemplate: `${params.targetUrl}/{path}`,
      mode: "scrape",
      sampleArgs: { url: params.sampleSubpageUrl },
      inputSchema: {
        type: "object",
        properties: {
          url: { type: "string", description: `Public https:// URL under ${params.domain}.` },
          fresh: { type: "boolean", description: "Bypass cache and scrape live via Firecrawl." },
        },
        required: ["url"],
        additionalProperties: false,
      },
      annotations,
      verified: true,
      verificationNote: params.verifiedScrapeId
        ? `Verified live HTTP ${params.rootStatusCode} on ${params.targetUrl} (scrapeId ${params.verifiedScrapeId}).`
        : `Verified live HTTP ${params.rootStatusCode} scrape on ${params.targetUrl}.`,
    },
    {
      name: `list_${safePrefix}_routes`,
      description: `Enumerate public top-level routes discovered on ${params.domain} (excluding login/auth paths).`,
      routeTemplate: params.targetUrl,
      mode: "map",
      sampleArgs: { limit: 15 },
      inputSchema: {
        type: "object",
        properties: {
          limit: { type: "number", description: "Max routes to return (1-30).", default: 15 },
          fresh: { type: "boolean", description: "Bypass cache and map live via Firecrawl." },
        },
        additionalProperties: false,
      },
      annotations,
      verified: true,
      verificationNote: "Verified public route inventory; auth/checkout routes automatically filtered.",
    },
  ];
}

export type CompileOutcome =
  | {
      ok: true;
      idempotentNoOp: boolean;
      server: CompiledServer;
    }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      gatedReason?: string;
    };

export async function compilePublicWebsite(params: {
  db: D1Database;
  env: WorkerEnv;
  headers: Headers;
  rawUrl: string;
  customSlug?: string;
  refresh?: boolean;
  verifyInteract?: boolean;
  armMonitor?: boolean;
  baseUrl: string;
  fetchFn?: FetchLike;
}): Promise<CompileOutcome> {
  const validated = validatePublicTargetUrl(params.rawUrl);
  if (!validated.ok) {
    return { ok: false, status: 400, code: "invalid_url", error: validated.error };
  }

  // Enforce restricted/auth route guard on the submitted root URL itself!
  if (isAuthOrRestrictedRoute(validated.normalizedUrl)) {
    return {
      ok: false,
      status: 422,
      code: "restricted_route",
      error: "Submitted URL points to an authentication or restricted route. URL2MCP only compiles public read-only pages.",
    };
  }

  const slug = sanitizeSlug(params.customSlug?.trim() || validated.suggestedSlug);
  if (RESERVED_SLUGS.has(slug)) {
    return {
      ok: false,
      status: 400,
      code: "reserved_slug",
      error: `Slug "${slug}" is reserved by URL2MCP routing. Choose another slug.`,
    };
  }

  const existingRow = await params.db
    .prepare("SELECT * FROM mcp_servers WHERE slug = ?")
    .bind(slug)
    .first<ServerRow>();

  if (existingRow && !params.refresh) {
    const exactSameTarget = existingRow.target_url === validated.normalizedUrl;
    const monitorAlreadySatisfied = !params.armMonitor || Boolean(existingRow.monitor_id);
    if (exactSameTarget && monitorAlreadySatisfied) {
      return {
        ok: true,
        idempotentNoOp: true,
        server: rowToCompiledServer(existingRow),
      };
    }
    if (!exactSameTarget) {
      return {
        ok: false,
        status: 409,
        code: "slug_conflict",
        error: `Slug "${slug}" is already bound to ${existingRow.target_url}. Pass a distinct slug or refresh: true to update.`,
      };
    }
  }

  const estimatedCredits = 2 + (params.verifyInteract ? 2 : 0);

  const auth = await resolveFirecrawlAuth(
    params.env,
    params.headers,
    params.db,
    estimatedCredits
  );
  if (auth.invalidCallerKey) {
    return {
      ok: false,
      status: 400,
      code: "invalid_api_key",
      error: "Explicitly supplied Firecrawl API key is too short or malformed (minimum 8 characters); refusing to fall back to hosted billing.",
    };
  }
  if (params.armMonitor && !existingRow?.monitor_id && !auth.usedByok) {
    return {
      ok: false,
      status: 402,
      code: "byok_required_for_monitor",
      error:
        "12-hour drift monitoring creates a recurring job in Firecrawl and requires your own Firecrawl API key (X-Firecrawl-Api-Key). Uncheck Monitor every 12h to compile with free trial credits.",
    };
  }
  if (params.verifyInteract && !auth.usedByok) {
    return {
      ok: false,
      status: 402,
      code: "byok_required_for_interact",
      error:
        "Interactive cloud browser verification runs a live browser session in Firecrawl and requires your own Firecrawl API key (X-Firecrawl-Api-Key). Uncheck Verify in browser to compile with free trial credits.",
    };
  }
  if (!auth.apiKey) {
    if (auth.visitorLimitReached) {
      return {
        ok: false,
        status: 429,
        code: "visitor_trial_exhausted",
        error: `Free daily trial limit reached (${auth.visitorUsedToday}/${auth.visitorCap} credits used today). Add your own Firecrawl API key (kept in tab memory only) to continue.`,
      };
    }
    if (auth.budgetPaused) {
      return {
        ok: false,
        status: 429,
        code: "hosted_budget_paused",
        error: `Daily hosted Firecrawl budget (${auth.hostedUsedToday}/${auth.hostedCap} credits) cannot cover estimated ${estimatedCredits} credits. Supply your own key via X-Firecrawl-Api-Key header or test the ${PRESET_MAP.size} pre-compiled presets.`,
      };
    }
    return {
      ok: false,
      status: 402,
      code: "firecrawl_key_required",
      error:
        `Compiling a brand-new URL requires a Firecrawl API key (pass X-Firecrawl-Api-Key: fc-... header or configure FIRECRAWL_API_KEY secret). All ${PRESET_MAP.size} verified presets work immediately with zero key.`,
    };
  }

  const endpointTag = params.verifyInteract
    ? "/v2/map+/v2/scrape+/v2/interact"
    : "/v2/map+/v2/scrape";

  let reservationId: string | null = null;
  if (!auth.usedByok) {
    const reservation = await reserveHostedCredits(params.db, {
      dayUtc: auth.dayUtc,
      dailyCap: auth.hostedCap,
      estimatedCredits,
      triggerSource: "compile",
      slug,
      endpoint: endpointTag,
      visitorHash: auth.visitorHash,
      visitorCap: auth.visitorCap,
    });
    if (!reservation.reserved) {
      if (reservation.reason === "visitor_cap") {
        return {
          ok: false,
          status: 429,
          code: "visitor_trial_exhausted",
          error: `Free daily trial limit (${auth.visitorCap} credits/day per visitor) reached. Supply your own X-Firecrawl-Api-Key header to keep compiling.`,
        };
      }
      return {
        ok: false,
        status: 429,
        code: "hosted_budget_paused",
        error: `Daily hosted Firecrawl budget (${auth.hostedCap} credits) reached under concurrent load. Supply X-Firecrawl-Api-Key or retry tomorrow.`,
      };
    }
    reservationId = reservation.reservationId;
  }

  const client = new FirecrawlClient(auth.apiKey, params.fetchFn);
  const stages: VerificationStage[] = [];
  const scrapeIds: string[] = [];
  let totalCredits = 0;

  try {
    const t0 = Date.now();
    const mapResult = await client.mapSite(validated.normalizedUrl, { limit: 30 });
    totalCredits += mapResult.creditsUsed;

    let skippedAuthRoutes = 0;
    const publicLinks: string[] = [];
    for (const link of mapResult.links) {
      if (!isSameSiteUrl(link.url, validated.domain)) continue;
      if (isAuthOrRestrictedRoute(link.url)) {
        skippedAuthRoutes += 1;
        continue;
      }
      publicLinks.push(link.url);
    }

    stages.push({
      stage: "map",
      label: "Map Topology",
      status: "passed",
      detail: `Discovered ${publicLinks.length} public same-site URLs (skipped ${skippedAuthRoutes} auth/restricted routes).`,
      durationMs: Math.max(1, Date.now() - t0),
    });

    const t1 = Date.now();
    const rootScrape = await client.scrapePage(validated.normalizedUrl, {
      formats: ["markdown", "links"],
      onlyMainContent: false,
      domainTools: true,
      maxPdfPages: auth.usedByok ? undefined : 1,
    });
    totalCredits += rootScrape.creditsUsed;
    if (rootScrape.scrapeId) scrapeIds.push(rootScrape.scrapeId);

    const gated = detectGatedBoundary(rootScrape.statusCode, rootScrape.markdown);
    if (gated.gated) {
      return {
        ok: false,
        status: 422,
        code: "gated_boundary",
        error: gated.reason ?? "Target URL is gated or protected.",
        gatedReason: gated.reason ?? undefined,
      };
    }

    if (rootScrape.statusCode >= 400) {
      return {
        ok: false,
        status: 422,
        code: "upstream_http_error",
        error: `Target URL returned HTTP ${rootScrape.statusCode}; refusing to publish unverified MCP tools.`,
      };
    }

    stages.push({
      stage: "alexandria_check",
      label: rootScrape.alexandriaTools.length > 0 ? "Alexandria Auto-Bind" : "Alexandria & Auth Check",
      status: rootScrape.alexandriaTools.length > 0 ? "matched" : "skipped",
      detail:
        rootScrape.alexandriaTools.length > 0
          ? `Matched ${rootScrape.alexandriaTools.length} native Alexandria domain contracts.`
          : `No Alexandria contract matched; filtered ${skippedAuthRoutes} auth routes cleanly.`,
      durationMs: Math.max(1, Date.now() - t1),
    });

    const t2 = Date.now();
    const sampleSubpage =
      publicLinks.find((link) => link !== validated.normalizedUrl) ?? validated.normalizedUrl;
    let verifyDetail = `Verified live root scrape on ${validated.normalizedUrl} (HTTP ${rootScrape.statusCode}).`;

    if (params.verifyInteract) {
      if (!rootScrape.scrapeId) {
        return {
          ok: false,
          status: 422,
          code: "verification_failed",
          error: "Requested cloud browser verification (/interact) could not run because scrapeId was not returned.",
        };
      }
      const interact = await client.interactVerify(
        rootScrape.scrapeId,
        "console.log(JSON.stringify({ title: await page.title(), url: page.url() }));",
        20
      );
      totalCredits += interact.creditsUsed;
      if (!interact.ok) {
        return {
          ok: false,
          status: 422,
          code: "verification_failed",
          error: interact.error ?? "Live browser smoke test failed; refusing to deploy unverified tools.",
        };
      }
      verifyDetail = `Live Firecrawl cloud browser smoke-test passed on ${validated.normalizedUrl} (exitCode 0, ${interact.creditsUsed} cr billed, session cleanly stopped).`;
    }

    stages.push({
      stage: "verify_gate",
      label: "Live Verification Gate",
      status: "passed",
      detail: verifyDetail,
      durationMs: Math.max(1, Date.now() - t2),
    });

    const existingPreset = existingRow?.is_preset === 1 ? PRESET_MAP.get(slug) : undefined;
    const tools = existingPreset
      ? existingPreset.server.tools.map((t) => ({
          ...t,
          verificationNote: `Re-verified live on ${validated.normalizedUrl} (HTTP ${rootScrape.statusCode}).`,
        }))
      : buildCompiledToolsForSite({
          slug,
          targetUrl: validated.normalizedUrl,
          domain: validated.domain,
          sampleSubpageUrl: sampleSubpage,
          hasAlexandria: rootScrape.alexandriaTools.length > 0,
          verifiedScrapeId: rootScrape.scrapeId,
          rootStatusCode: rootScrape.statusCode,
        });

    let monitorId: string | null = existingRow?.monitor_id ?? null;
    if (params.armMonitor && !monitorId) {
      const monitor = await client.createDriftMonitor({
        name: `url2mcp-heal-${slug}`,
        urls: [validated.normalizedUrl, sampleSubpage].slice(0, 2),
        goal: `Detect layout, route, or structure changes affecting URL2MCP tools on ${validated.domain}`,
        webhookUrl: `${params.baseUrl.replace(/\/$/, "")}/api/heal/${slug}`,
      });
      monitorId = monitor.monitorId;
      totalCredits += monitor.creditsUsed;
    }

    const title = existingPreset
      ? existingPreset.server.title
      : rootScrape.title?.trim() || `${validated.domain} Remote MCP`;
    const description = existingPreset
      ? existingPreset.server.description
      : rootScrape.description?.trim() ||
        `Verified read-only Remote MCP server compiled live from ${validated.normalizedUrl}.`;

    const effectiveAlexandria =
      rootScrape.alexandriaTools.length > 0
        ? rootScrape.alexandriaTools
        : existingPreset?.server.alexandriaTools ?? [];

    const skillMarkdown = buildGeneratedSkillMarkdown({
      slug,
      title,
      targetUrl: validated.normalizedUrl,
      domain: validated.domain,
      tools,
      alexandriaTools: effectiveAlexandria,
      baseUrl: params.baseUrl,
    });

    const nowIso = new Date().toISOString();
    stages.push({
      stage: "deploy",
      label: "Remote MCP Ready",
      status: "passed",
      detail: `Streamable HTTP JSON-RPC deployed at /mcp/${slug} (${totalCredits} credits burned).`,
      durationMs: 12,
    });

    const receipt: VerificationReceipt = {
      verifiedAt: nowIso,
      totalCreditsUsed: totalCredits,
      scrapeIds,
      mappedUrlsCount: publicLinks.length,
      verifiedToolsCount: tools.length,
      droppedToolsCount: 0,
      skippedAuthRoutes,
      alexandriaMatchCount: effectiveAlexandria.length,
      stages,
    };

    if (existingRow) {
      const updateRes = await params.db
        .prepare(
          `UPDATE mcp_servers SET
            target_url = ?, domain = ?, title = ?, description = ?,
            tools_json = ?, alexandria_tools_json = ?, skipped_auth_routes = ?,
            skill_markdown = ?, verification_receipt_json = ?, credits_used = ?,
            monitor_id = ?, status = 'verified', version = version + 1, updated_at = ?
          WHERE slug = ? AND version = ?`
        )
        .bind(
          validated.normalizedUrl,
          validated.domain,
          title,
          description,
          JSON.stringify(tools),
          JSON.stringify(effectiveAlexandria),
          skippedAuthRoutes,
          skillMarkdown,
          JSON.stringify(receipt),
          totalCredits,
          monitorId,
          nowIso,
          slug,
          existingRow.version
        )
        .run();

      if ((updateRes.meta?.changes ?? 0) === 0) {
        return {
          ok: false,
          status: 409,
          code: "cas_version_conflict",
          error: "Concurrent manifest update detected. Retry compile to pick up latest version.",
        };
      }

      // Purge stale cache rows for this slug whenever a server is refreshed (prevents cross-domain leakage!)
      await params.db.prepare("DELETE FROM tool_cache WHERE slug = ?").bind(slug).run();
    } else {
      await params.db
        .prepare(
          `INSERT INTO mcp_servers (
            slug, target_url, domain, title, description, is_preset,
            tools_json, alexandria_tools_json, skipped_auth_routes,
            skill_markdown, verification_receipt_json, credits_used,
            monitor_id, status, version, last_healed_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 'verified', 1, NULL, ?, ?)`
        )
        .bind(
          slug,
          validated.normalizedUrl,
          validated.domain,
          title,
          description,
          JSON.stringify(tools),
          JSON.stringify(effectiveAlexandria),
          skippedAuthRoutes,
          skillMarkdown,
          JSON.stringify(receipt),
          totalCredits,
          monitorId,
          nowIso,
          nowIso
        )
        .run();
    }

    const listToolName = `list_${slug.replace(/-/g, "_")}_routes`;
    await params.db
      .prepare(
        `INSERT OR REPLACE INTO tool_cache (
          cache_key, slug, tool_name, args_json, result_json, scrape_id, execution_mode, credits_used, cached_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'live_firecrawl', ?, ?)`
      )
      .bind(
        `${slug}:${listToolName}:{"limit":15}`,
        slug,
        listToolName,
        JSON.stringify({ limit: 15 }),
        JSON.stringify({
          domain: validated.domain,
          count: Math.min(publicLinks.length, 15),
          links: publicLinks.slice(0, 15).map((url) => ({ url })),
        }),
        rootScrape.scrapeId,
        totalCredits,
        nowIso
      )
      .run();

    const saved = await params.db
      .prepare("SELECT * FROM mcp_servers WHERE slug = ?")
      .bind(slug)
      .first<ServerRow>();

    if (!saved) {
      return { ok: false, status: 500, code: "persist_failed", error: "Compiled server failed to reload from D1." };
    }

    return {
      ok: true,
      idempotentNoOp: false,
      server: rowToCompiledServer(saved),
    };
  } catch (err) {
    if (err instanceof FirecrawlApiError) {
      totalCredits += err.creditsBilled;
      return {
        ok: false,
        status: err.status >= 400 && err.status < 500 ? err.status : 502,
        code: "firecrawl_upstream_error",
        error: err.message,
      };
    }
    return {
      ok: false,
      status: 500,
      code: "compile_error",
      error: err instanceof Error ? err.message : "Unexpected compilation failure.",
    };
  } finally {
    if (auth.usedByok) {
      if (totalCredits > 0) {
        await recordCreditUsage(params.db, {
          triggerSource: "compile",
          slug,
          endpoint: endpointTag,
          creditsUsed: totalCredits,
          usedByok: true,
        });
      }
    } else {
      await reconcileCreditReservation(params.db, reservationId, totalCredits, endpointTag);
    }
  }
}

export interface DriftWebhookPayload {
  id?: string;
  type?: string;
  checkId?: string;
  diffSummary?: string;
  triggerSource?: string;
  healDepth?: number;
  force?: boolean;
  data?: Array<{
    checkId?: string;
    id?: string;
    summary?: {
      changed?: number;
      new?: number;
      removed?: number;
    };
  }>;
}

function extractNestedCheckInfo(payload: DriftWebhookPayload): {
  checkId: string | null;
  changedCount: number | null;
} {
  const first = Array.isArray(payload.data) ? payload.data[0] : undefined;
  const checkId = payload.checkId ?? first?.checkId ?? first?.id ?? payload.id ?? null;
  const changedCount =
    typeof first?.summary?.changed === "number" ? first.summary.changed : null;
  return { checkId, changedCount };
}

async function executeQueuedDriftEvent(params: {
  db: D1Database;
  env: WorkerEnv;
  eventId: string;
  serverRow: ServerRow;
  dayUtc?: string;
  visitorHash?: string | null;
  visitorCap?: number;
  fetchFn?: FetchLike;
}): Promise<{
  outcome: "healed" | "deferred" | "cas_conflict" | "failed" | "already_claimed";
  status: number;
  body: Record<string, unknown>;
}> {
  const hostedCap = getHostedCreditCap(params.env);
  const hostedKey = params.env.FIRECRAWL_API_KEY?.trim() ?? "";

  // Atomically claim the queued row BEFORE spending any credits so concurrent drains cannot double-charge!
  const claim = await params.db
    .prepare("UPDATE drift_events SET status = 'processing' WHERE id = ? AND status = 'queued'")
    .bind(params.eventId)
    .run();

  if ((claim.meta?.changes ?? 0) === 0) {
    return {
      outcome: "already_claimed",
      status: 202,
      body: { ok: true, status: "already_claimed", eventId: params.eventId },
    };
  }

  if (!hostedKey) {
    await params.db
      .prepare("UPDATE drift_events SET status = 'queued', defer_reason = 'hosted_key_unconfigured' WHERE id = ?")
      .bind(params.eventId)
      .run();
    const usedToday = await getHostedCreditsUsedToday(params.db);
    return {
      outcome: "deferred",
      status: 202,
      body: {
        ok: true,
        status: "deferred",
        eventId: params.eventId,
        slug: params.serverRow.slug,
        attempts: 0,
        deferReason: "hosted_key_unconfigured",
        hostedBudget: { usedToday, dailyCap: hostedCap },
      },
    };
  }

  const reservation = await reserveHostedCredits(params.db, {
    dayUtc: params.dayUtc,
    dailyCap: hostedCap,
    estimatedCredits: 1,
    triggerSource: "drift_heal",
    slug: params.serverRow.slug,
    endpoint: "/v2/scrape",
    visitorHash: params.visitorHash,
    visitorCap: params.visitorCap,
  });

  if (!reservation.reserved) {
    const usedToday = await getHostedCreditsUsedToday(params.db, params.dayUtc);
    const deferReason =
      reservation.reason === "visitor_cap" ? "visitor_trial_exhausted" : "daily_hosted_budget_paused";
    await params.db
      .prepare("UPDATE drift_events SET status = 'queued', defer_reason = ? WHERE id = ?")
      .bind(deferReason, params.eventId)
      .run();
    return {
      outcome: "deferred",
      status: 202,
      body: {
        ok: true,
        status: "deferred",
        eventId: params.eventId,
        slug: params.serverRow.slug,
        attempts: 0,
        deferReason,
        hostedBudget: { usedToday, dailyCap: hostedCap },
      },
    };
  }

  const client = new FirecrawlClient(hostedKey, params.fetchFn);
  let actualCredits = 0;

  try {
    const probe = await client.scrapePage(params.serverRow.target_url, {
      formats: ["markdown"],
      onlyMainContent: true,
      domainTools: true,
      maxAge: 0,
      maxPdfPages: 1,
    });
    actualCredits = probe.creditsUsed;

    // Defer cleanly on inner metadata HTTP 429 just like outer HTTP 429 (do not bump version or attempts!)
    if (probe.statusCode === 429) {
      await params.db
        .prepare("UPDATE drift_events SET status = 'queued', defer_reason = 'upstream_rate_limited_429' WHERE id = ?")
        .bind(params.eventId)
        .run();
      return {
        outcome: "deferred",
        status: 202,
        body: {
          ok: true,
          status: "deferred",
          eventId: params.eventId,
          slug: params.serverRow.slug,
          attempts: 0,
          deferReason: "upstream_rate_limited_429",
        },
      };
    }

    const gated = detectGatedBoundary(probe.statusCode, probe.markdown);
    const nextStatus = gated.gated
      ? "gated_boundary"
      : probe.statusCode >= 400
        ? "drifted"
        : "verified";
    const doneIso = new Date().toISOString();

    const oldReceipt = JSON.parse(params.serverRow.verification_receipt_json) as VerificationReceipt;
    const updatedReceipt: VerificationReceipt = {
      ...oldReceipt,
      verifiedAt: doneIso,
      totalCreditsUsed: oldReceipt.totalCreditsUsed + probe.creditsUsed,
      scrapeIds: probe.scrapeId
        ? [...oldReceipt.scrapeIds.slice(-4), probe.scrapeId]
        : oldReceipt.scrapeIds,
    };

    const casResult = await params.db
      .prepare(
        `UPDATE mcp_servers SET
          status = ?, verification_receipt_json = ?, credits_used = credits_used + ?,
          version = version + 1, last_healed_at = ?, updated_at = ?
        WHERE slug = ? AND version = ?`
      )
      .bind(
        nextStatus,
        JSON.stringify(updatedReceipt),
        probe.creditsUsed,
        doneIso,
        doneIso,
        params.serverRow.slug,
        params.serverRow.version
      )
      .run();

    if ((casResult.meta?.changes ?? 0) === 0) {
      await params.db
        .prepare("UPDATE drift_events SET status = 'queued', defer_reason = 'cas_conflict_retry' WHERE id = ?")
        .bind(params.eventId)
        .run();
      return {
        outcome: "cas_conflict",
        status: 409,
        body: { ok: false, status: "cas_conflict", eventId: params.eventId, slug: params.serverRow.slug },
      };
    }

    await params.db
      .prepare(
        "UPDATE drift_events SET status = 'completed', defer_reason = NULL, attempts = attempts + 1, processed_at = ? WHERE id = ?"
      )
      .bind(doneIso, params.eventId)
      .run();

    return {
      outcome: "healed",
      status: 200,
      body: {
        ok: true,
        status: "healed",
        eventId: params.eventId,
        slug: params.serverRow.slug,
        previousVersion: params.serverRow.version,
        newVersion: params.serverRow.version + 1,
        serverStatus: nextStatus,
        creditsUsed: probe.creditsUsed,
      },
    };
  } catch (err) {
    if (err instanceof FirecrawlApiError && err.status === 429) {
      await params.db
        .prepare("UPDATE drift_events SET status = 'queued', defer_reason = 'upstream_rate_limited_429' WHERE id = ?")
        .bind(params.eventId)
        .run();
      return {
        outcome: "deferred",
        status: 202,
        body: {
          ok: true,
          status: "deferred",
          eventId: params.eventId,
          slug: params.serverRow.slug,
          attempts: 0,
          deferReason: "upstream_rate_limited_429",
        },
      };
    }

    const msg = err instanceof Error ? err.message : "Drift heal scrape failed";
    await params.db
      .prepare(
        "UPDATE drift_events SET status = 'failed', attempts = attempts + 1, defer_reason = ?, processed_at = ? WHERE id = ?"
      )
      .bind(msg.slice(0, 300), new Date().toISOString(), params.eventId)
      .run();
    return {
      outcome: "failed",
      status: 502,
      body: { ok: false, status: "failed", eventId: params.eventId, error: msg },
    };
  } finally {
    await reconcileCreditReservation(params.db, reservation.reservationId, actualCredits, "/v2/scrape");
  }
}

export async function handleDriftWebhook(params: {
  db: D1Database;
  env: WorkerEnv;
  slug: string;
  rawBody: string;
  payload: DriftWebhookPayload;
  firecrawlSignature: string | null;
  directToken: string | null;
  headers?: Headers;
  fetchFn?: FetchLike;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  let authenticatedWebhook = false;
  if (params.env.WEBHOOK_HMAC_SECRET) {
    const valid = await verifyWebhookAuth({
      secret: params.env.WEBHOOK_HMAC_SECRET,
      rawBody: params.rawBody,
      firecrawlSignature: params.firecrawlSignature,
      directToken: params.directToken,
    });
    if (!valid) {
      return { status: 401, body: { ok: false, error: "Invalid webhook signature or token." } };
    }
    authenticatedWebhook = true;
  }

  const serverRow = await params.db
    .prepare("SELECT * FROM mcp_servers WHERE slug = ?")
    .bind(params.slug)
    .first<ServerRow>();

  if (!serverRow) {
    return { status: 404, body: { ok: false, error: `Unknown MCP slug "${params.slug}".` } };
  }

  const healDepth = Number(params.payload.healDepth ?? 0);
  if (!Number.isFinite(healDepth) || healDepth >= MAX_HEAL_DEPTH) {
    return {
      status: 429,
      body: {
        ok: false,
        status: "loop_capped",
        error: `Hard self-heal depth cap (${MAX_HEAL_DEPTH}) reached; refusing unbounded continuation loop.`,
      },
    };
  }

  const { checkId, changedCount } = extractNestedCheckInfo(params.payload);

  // Deduplicate replayed monitor check deliveries cleanly at $0!
  if (checkId) {
    const dup = await params.db
      .prepare("SELECT id, status FROM drift_events WHERE slug = ? AND monitor_check_id = ? LIMIT 1")
      .bind(params.slug, checkId)
      .first<{ id: string; status: string }>();
    if (dup) {
      return {
        status: 200,
        body: {
          ok: true,
          status: "duplicate_ignored",
          eventId: dup.id,
          existingStatus: dup.status,
          checkId,
        },
      };
    }
  }

  const eventId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const triggerSource = params.payload.triggerSource?.trim() || params.payload.type || "firecrawl_monitor_webhook";

  // If Firecrawl monitor reports 0 changed pages, archive at $0 without running a paid re-scrape!
  if (params.payload.type === "monitor.check.completed" && changedCount === 0) {
    await params.db
      .prepare(
        `INSERT INTO drift_events (
          id, slug, trigger_source, monitor_check_id, payload_json, status,
          defer_reason, diff_summary, attempts, heal_depth, created_at, processed_at
        ) VALUES (?, ?, ?, ?, ?, 'completed', 'no_changes_detected', ?, 0, ?, ?, ?)`
      )
      .bind(
        eventId,
        params.slug,
        triggerSource,
        checkId,
        JSON.stringify(params.payload),
        params.payload.diffSummary ?? "monitor.check.completed (0 changed pages)",
        healDepth,
        nowIso,
        nowIso
      )
      .run();
    return {
      status: 200,
      body: {
        ok: true,
        status: "no_changes_detected",
        eventId,
        slug: params.slug,
        checkId,
        creditsUsed: 0,
      },
    };
  }

  // Always archive the $0 raw webhook payload FIRST before cooldown or budget gates!
  await params.db
    .prepare(
      `INSERT INTO drift_events (
        id, slug, trigger_source, monitor_check_id, payload_json, status,
        defer_reason, diff_summary, attempts, heal_depth, created_at, processed_at
      ) VALUES (?, ?, ?, ?, ?, 'queued', NULL, ?, 0, ?, ?, NULL)`
    )
    .bind(
      eventId,
      params.slug,
      triggerSource,
      checkId,
      JSON.stringify(params.payload),
      params.payload.diffSummary ?? null,
      healDepth,
      nowIso
    )
    .run();

  if (serverRow.last_healed_at && !params.payload.force) {
    const elapsed = Date.now() - Date.parse(serverRow.last_healed_at);
    if (elapsed >= 0 && elapsed < HEAL_COOLDOWN_MS) {
      await params.db
        .prepare("UPDATE drift_events SET defer_reason = 'cooldown_active' WHERE id = ? AND status = 'queued'")
        .bind(eventId)
        .run();
      return {
        status: 202,
        body: {
          ok: true,
          status: "deferred",
          eventId,
          slug: params.slug,
          attempts: 0,
          deferReason: "cooldown_active",
        },
      };
    }
  }

  let visitorDayUtc: string | undefined;
  let visitorHash: string | null | undefined;
  let visitorCap: number | undefined;
  if (!authenticatedWebhook && params.headers) {
    visitorDayUtc = utcDayString();
    visitorHash = await computeAnonymousVisitorHash(params.headers, params.env, visitorDayUtc);
    visitorCap = getPerVisitorCreditCap(params.env);
  }

  const result = await executeQueuedDriftEvent({
    db: params.db,
    env: params.env,
    eventId,
    serverRow,
    dayUtc: visitorDayUtc,
    visitorHash,
    visitorCap,
    fetchFn: params.fetchFn,
  });

  return { status: result.status, body: result.body };
}

export async function drainQueuedDriftEvents(params: {
  db: D1Database;
  env: WorkerEnv;
  limit?: number;
  force?: boolean;
  headers?: Headers;
  authenticatedWebhook?: boolean;
  fetchFn?: FetchLike;
}): Promise<{
  ok: boolean;
  processed: number;
  healed: number;
  deferred: number;
  failed: number;
  events: Array<{ eventId: string; slug: string; outcome: string }>;
}> {
  const maxBatch = Math.max(1, Math.min(20, Math.round(params.limit ?? 5)));
  const cooldownCutoffIso = new Date(Date.now() - HEAL_COOLDOWN_MS).toISOString();
  let visitorDayUtc: string | undefined;
  let visitorHash: string | null | undefined;
  let visitorCap: number | undefined;
  if (!params.authenticatedWebhook && params.headers) {
    visitorDayUtc = utcDayString();
    visitorHash = await computeAnonymousVisitorHash(params.headers, params.env, visitorDayUtc);
    visitorCap = getPerVisitorCreditCap(params.env);
  }

  // Filter ineligible cooled-down slugs in SQL BEFORE LIMIT so older cooled-down events never starve other servers!
  const stmt = params.force
    ? params.db
        .prepare(
          `SELECT d.* FROM drift_events d
           WHERE d.status = 'queued'
           ORDER BY d.created_at ASC
           LIMIT ?`
        )
        .bind(maxBatch)
    : params.db
        .prepare(
          `SELECT d.* FROM drift_events d
           JOIN mcp_servers s ON s.slug = d.slug
           WHERE d.status = 'queued'
             AND (s.last_healed_at IS NULL OR s.last_healed_at <= ?)
           ORDER BY d.created_at ASC
           LIMIT ?`
        )
        .bind(cooldownCutoffIso, maxBatch);

  const queued = await stmt.all<DriftEventRow>();

  let healed = 0;
  let deferred = 0;
  let failed = 0;
  const events: Array<{ eventId: string; slug: string; outcome: string }> = [];

  for (const ev of queued.results ?? []) {
    const serverRow = await params.db
      .prepare("SELECT * FROM mcp_servers WHERE slug = ?")
      .bind(ev.slug)
      .first<ServerRow>();
    if (!serverRow) {
      await params.db
        .prepare("UPDATE drift_events SET status = 'failed', defer_reason = 'server_deleted', processed_at = ? WHERE id = ?")
        .bind(new Date().toISOString(), ev.id)
        .run();
      failed += 1;
      events.push({ eventId: ev.id, slug: ev.slug, outcome: "failed" });
      continue;
    }

    const res = await executeQueuedDriftEvent({
      db: params.db,
      env: params.env,
      eventId: ev.id,
      serverRow,
      dayUtc: visitorDayUtc,
      visitorHash,
      visitorCap,
      fetchFn: params.fetchFn,
    });

    if (res.outcome === "already_claimed") {
      continue;
    }

    if (res.outcome === "healed") healed += 1;
    else if (res.outcome === "deferred" || res.outcome === "cas_conflict") deferred += 1;
    else failed += 1;

    events.push({ eventId: ev.id, slug: ev.slug, outcome: res.outcome });

    if (
      res.outcome === "deferred" &&
      (res.body.deferReason === "daily_hosted_budget_paused" ||
        res.body.deferReason === "visitor_trial_exhausted" ||
        res.body.deferReason === "hosted_key_unconfigured")
    ) {
      break;
    }
  }

  return {
    ok: true,
    processed: events.length,
    healed,
    deferred,
    failed,
    events,
  };
}
