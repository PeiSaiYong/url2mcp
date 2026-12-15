import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  compilePublicWebsite,
  drainQueuedDriftEvents,
  getHostedCreditCap,
  getHostedCreditsUsedToday,
  getPerVisitorCreditCap,
  getVisitorCreditsUsedToday,
  handleDriftWebhook,
  utcDayString,
  type DriftWebhookPayload,
} from "./compiler";
import type { FetchLike } from "./firecrawl";
import { handleMcpJsonRpc, type WaitUntilCtx } from "./mcp";
import { buildGeneratedSkillMarkdown, ensurePresetsSeeded } from "./presets";
import { computeAnonymousVisitorHash, sanitizeSlug, verifyWebhookAuth } from "./security";
import {
  CATEGORY_LABELS,
  PRESET_CATEGORY_BY_SLUG,
  rowToCompiledServer,
  type CompiledServer,
  type DriftEventRow,
  type PresetCategory,
  type ServerRow,
  type WorkerEnv,
} from "./types";

function resolveBaseUrl(reqUrl: string, env: WorkerEnv): string {
  try {
    const parsed = new URL(reqUrl);
    if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
      return parsed.origin;
    }
    return parsed.origin || env.PUBLIC_BASE_URL?.replace(/\/$/, "") || "http://127.0.0.1:8788";
  } catch {
    return env.PUBLIC_BASE_URL?.replace(/\/$/, "") || "http://127.0.0.1:8788";
  }
}

function hydrateSkillForOrigin(server: CompiledServer, baseUrl: string): CompiledServer {
  return {
    ...server,
    skillMarkdown: buildGeneratedSkillMarkdown({
      slug: server.slug,
      title: server.title,
      targetUrl: server.targetUrl,
      domain: server.domain,
      tools: server.tools,
      alexandriaTools: server.alexandriaTools,
      baseUrl,
    }),
  };
}

const VIRTUAL_BUNDLE_SLUGS = new Set<string>(["hub", "llms", "fintech", "tech-news", "markets"]);

async function resolveVirtualMcpBundle(
  db: D1Database,
  slug: string,
  baseUrl: string
): Promise<{ server: CompiledServer; toolServerByToolName: Map<string, CompiledServer> } | null> {
  if (!VIRTUAL_BUNDLE_SLUGS.has(slug)) return null;

  const rows = await db
    .prepare("SELECT * FROM mcp_servers WHERE is_preset = 1 AND status != 'deleted' ORDER BY slug ASC")
    .all<ServerRow>();

  const matching = (rows.results ?? [])
    .map(rowToCompiledServer)
    .filter((s) => slug === "hub" || PRESET_CATEGORY_BY_SLUG[s.slug] === slug);

  if (matching.length === 0) return null;

  const toolServerByToolName = new Map<string, CompiledServer>();
  const combinedTools = [];
  const combinedAlexandria = [];

  for (const preset of matching) {
    for (const tool of preset.tools) {
      combinedTools.push(tool);
      toolServerByToolName.set(tool.name, preset);
    }
    for (const binding of preset.alexandriaTools) {
      combinedAlexandria.push(binding);
    }
  }

  const label =
    slug === "hub"
      ? "URL2MCP Primary-Source Hub (All 12 Presets)"
      : `URL2MCP ${CATEGORY_LABELS[slug as PresetCategory]} Bundle`;
  const domain = (() => {
    try {
      return new URL(baseUrl).hostname;
    } catch {
      return "url2mcp.devinpei.com";
    }
  })();

  const bundleServer: CompiledServer = {
    slug,
    targetUrl: baseUrl,
    domain,
    title: label,
    description:
      slug === "hub"
        ? `Unified read-only Remote MCP hub exposing all ${combinedTools.length} tools across ${matching.length} verified primary-source presets (LLMs, Fintech, AI & Tech News, Global Markets).`
        : `Read-only Remote MCP category bundle exposing ${combinedTools.length} verified tools across ${matching.map((m) => m.slug).join(", ")}.`,
    isPreset: true,
    category: slug === "hub" ? null : (slug as PresetCategory),
    tools: combinedTools,
    alexandriaTools: combinedAlexandria,
    skippedAuthRoutes: 0,
    skillMarkdown: buildGeneratedSkillMarkdown({
      slug,
      title: label,
      targetUrl: baseUrl,
      domain,
      tools: combinedTools,
      alexandriaTools: combinedAlexandria,
      baseUrl,
    }),
    verificationReceipt: {
      verifiedAt: matching[0].verificationReceipt.verifiedAt,
      totalCreditsUsed: matching.reduce((sum, m) => sum + m.creditsUsed, 0),
      scrapeIds: [],
      mappedUrlsCount: matching.length,
      verifiedToolsCount: combinedTools.length,
      droppedToolsCount: 0,
      skippedAuthRoutes: 0,
      alexandriaMatchCount: combinedAlexandria.length,
      stages: [],
    },
    creditsUsed: 0,
    monitorId: null,
    status: "verified",
    version: 1,
    lastHealedAt: null,
    createdAt: matching[0].createdAt,
    updatedAt: matching[0].updatedAt,
  };

  return { server: bundleServer, toolServerByToolName };
}

function buildClientConfigs(slug: string, baseUrl: string) {
  const endpoint = `${baseUrl}/mcp/${slug}`;
  return {
    endpoint,
    transport: "streamable-http",
    claudeCodeCommand: `claude mcp add --transport http url2mcp-${slug} ${endpoint}`,
    cursorConfig: {
      mcpServers: {
        [`url2mcp-${slug}`]: {
          url: endpoint,
        },
      },
    },
    antigravityConfig: {
      mcpServers: {
        [`url2mcp-${slug}`]: {
          serverUrl: endpoint,
        },
      },
    },
    cliCommands: {
      view: `URL2MCP_URL=${baseUrl} node bin/url2mcp.mjs view ${slug}`,
      skill: `curl -sS ${baseUrl}/skill/${slug}`,
    },
  };
}

export function createApp(options: { fetchFn?: FetchLike } = {}) {
  const app = new Hono<{ Bindings: WorkerEnv }>();

  app.use(
    "/mcp/*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "X-Firecrawl-Api-Key", "Mcp-Session-Id"],
    })
  );

  app.use(
    "/api/*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "X-Firecrawl-Api-Key", "X-URL2MCP-Webhook-Token"],
    })
  );

  app.use("/api/*", async (c, next) => {
    await ensurePresetsSeeded(c.env.DB);
    await next();
  });

  app.use("/mcp/*", async (c, next) => {
    await ensurePresetsSeeded(c.env.DB);
    await next();
  });

  app.use("/skill/*", async (c, next) => {
    await ensurePresetsSeeded(c.env.DB);
    await next();
  });

  app.use("/cli/*", async (c, next) => {
    await ensurePresetsSeeded(c.env.DB);
    await next();
  });

  app.get("/healthz", async (c) => {
    await ensurePresetsSeeded(c.env.DB);
    const countRow = await c.env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM mcp_servers WHERE status = 'verified'"
    ).first<{ cnt: number }>();
    return c.json({
      ok: true,
      service: "url2mcp",
      verifiedServers: Number(countRow?.cnt ?? 0),
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/api/servers", async (c) => {
    const limitRaw = Number(c.req.query("limit") ?? "50");
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(100, Math.round(limitRaw))) : 50;
    const statusFilter = c.req.query("status")?.trim();

    const baseUrl = resolveBaseUrl(c.req.url, c.env);
    const stmt = statusFilter
      ? c.env.DB.prepare(
          "SELECT * FROM mcp_servers WHERE status = ? ORDER BY is_preset DESC, updated_at DESC LIMIT ?"
        ).bind(statusFilter, limit)
      : c.env.DB.prepare(
          "SELECT * FROM mcp_servers WHERE status != 'deleted' ORDER BY is_preset DESC, updated_at DESC LIMIT ?"
        ).bind(limit);

    const rows = await stmt.all<ServerRow>();
    const totalRow = await c.env.DB.prepare(
      "SELECT COUNT(*) AS total FROM mcp_servers WHERE status != 'deleted'"
    ).first<{ total: number }>();

    const servers = (rows.results ?? []).map((row) => {
      const parsed = hydrateSkillForOrigin(rowToCompiledServer(row), baseUrl);
      return {
        ...parsed,
        configs: buildClientConfigs(parsed.slug, baseUrl),
      };
    });

    return c.json({
      ok: true,
      count: servers.length,
      total: Number(totalRow?.total ?? servers.length),
      servers,
    });
  });

  app.get("/api/servers/:slug", async (c) => {
    const slug = sanitizeSlug(c.req.param("slug"));
    const baseUrl = resolveBaseUrl(c.req.url, c.env);
    const virtualBundle = await resolveVirtualMcpBundle(c.env.DB, slug, baseUrl);
    if (virtualBundle) {
      return c.json({
        ok: true,
        server: {
          ...virtualBundle.server,
          configs: buildClientConfigs(virtualBundle.server.slug, baseUrl),
        },
      });
    }

    const row = await c.env.DB.prepare("SELECT * FROM mcp_servers WHERE slug = ?")
      .bind(slug)
      .first<ServerRow>();

    if (!row) {
      return c.json({ ok: false, error: `Server "${slug}" not found.` }, 404);
    }

    const server = hydrateSkillForOrigin(rowToCompiledServer(row), baseUrl);
    return c.json({
      ok: true,
      server: {
        ...server,
        configs: buildClientConfigs(server.slug, baseUrl),
      },
    });
  });

  app.post("/api/compile", async (c) => {
    let body: Record<string, unknown> = {};
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ ok: false, error: "Invalid JSON body." }, 400);
    }

    const rawUrl = typeof body.url === "string" ? body.url : "";
    const customSlug = typeof body.slug === "string" ? body.slug : undefined;
    const refresh = body.refresh === true;
    const verifyInteract = body.verifyInteract === true;
    const armMonitor = body.armMonitor === true;

    const baseUrl = resolveBaseUrl(c.req.url, c.env);
    const outcome = await compilePublicWebsite({
      db: c.env.DB,
      env: c.env,
      headers: c.req.raw.headers,
      rawUrl,
      customSlug,
      refresh,
      verifyInteract,
      armMonitor,
      baseUrl,
      fetchFn: options.fetchFn,
    });

    if (!outcome.ok) {
      return c.json(
        {
          ok: false,
          code: outcome.code,
          error: outcome.error,
          gatedReason: outcome.gatedReason,
        },
        outcome.status as 400 | 402 | 409 | 422 | 429 | 500 | 502
      );
    }

    const hydrated = hydrateSkillForOrigin(outcome.server, baseUrl);
    return c.json(
      {
        ok: true,
        idempotentNoOp: outcome.idempotentNoOp,
        server: {
          ...hydrated,
          configs: buildClientConfigs(hydrated.slug, baseUrl),
        },
      },
      outcome.idempotentNoOp ? 200 : 201
    );
  });

  app.post("/api/heal/drain", async (c) => {
    const rawBody = await c.req.text();
    let authenticatedWebhook = false;
    if (c.env.WEBHOOK_HMAC_SECRET) {
      const valid = await verifyWebhookAuth({
        secret: c.env.WEBHOOK_HMAC_SECRET,
        rawBody,
        firecrawlSignature: c.req.header("x-firecrawl-signature") ?? null,
        directToken: c.req.header("x-url2mcp-webhook-token") ?? null,
      });
      if (!valid) {
        return c.json({ ok: false, error: "Invalid webhook signature or token." }, 401);
      }
      authenticatedWebhook = true;
    }

    let body: { limit?: number; force?: boolean } = {};
    if (rawBody) {
      try {
        body = JSON.parse(rawBody) as { limit?: number; force?: boolean };
      } catch {
        body = {};
      }
    }

    const drained = await drainQueuedDriftEvents({
      db: c.env.DB,
      env: c.env,
      limit: body.limit ?? 5,
      force: body.force === true,
      headers: c.req.raw.headers,
      authenticatedWebhook,
      fetchFn: options.fetchFn,
    });
    return c.json(drained, 200);
  });

  app.post("/api/heal/:slug", async (c) => {
    const slug = sanitizeSlug(c.req.param("slug"));
    const rawBody = await c.req.text();
    let payload: DriftWebhookPayload = {};
    if (rawBody) {
      try {
        payload = JSON.parse(rawBody) as DriftWebhookPayload;
      } catch {
        payload = {};
      }
    }

    const result = await handleDriftWebhook({
      db: c.env.DB,
      env: c.env,
      slug,
      rawBody,
      payload,
      firecrawlSignature: c.req.header("x-firecrawl-signature") ?? null,
      directToken: c.req.header("x-url2mcp-webhook-token") ?? null,
      headers: c.req.raw.headers,
      fetchFn: options.fetchFn,
    });

    return c.json(result.body, result.status as 200 | 202 | 401 | 404 | 409 | 429 | 502);
  });

  app.get("/api/telemetry", async (c) => {
    const today = utcDayString();
    const hostedCap = getHostedCreditCap(c.env);
    const visitorCap = getPerVisitorCreditCap(c.env);
    const hostedUsedToday = await getHostedCreditsUsedToday(c.env.DB, today);
    const visitorHash = await computeAnonymousVisitorHash(c.req.raw.headers, c.env, today);
    const visitorUsedToday = await getVisitorCreditsUsedToday(c.env.DB, visitorHash, today);

    const serverCountRow = await c.env.DB.prepare(
      "SELECT COUNT(*) AS total FROM mcp_servers WHERE status != 'deleted'"
    ).first<{ total: number }>();

    const presetCountRow = await c.env.DB.prepare(
      "SELECT COUNT(*) AS total FROM mcp_servers WHERE is_preset = 1 AND status != 'deleted'"
    ).first<{ total: number }>();

    const byTrigger = await c.env.DB.prepare(
      `SELECT trigger_source, COUNT(*) AS calls, COALESCE(SUM(credits_used), 0) AS total_credits
       FROM credit_ledger
       GROUP BY trigger_source
       ORDER BY total_credits DESC`
    ).all<{ trigger_source: string; calls: number; total_credits: number }>();

    const queueSummary = await c.env.DB.prepare(
      `SELECT status, COUNT(*) AS count
       FROM drift_events
       GROUP BY status`
    ).all<{ status: string; count: number }>();

    const recentQueued = await c.env.DB.prepare(
      `SELECT id, slug, trigger_source, status, defer_reason, attempts, heal_depth, created_at, processed_at
       FROM drift_events
       WHERE status = 'queued'
       ORDER BY created_at ASC
       LIMIT 10`
    ).all<Partial<DriftEventRow>>();

    const recentCompleted = await c.env.DB.prepare(
      `SELECT id, slug, trigger_source, status, attempts, heal_depth, created_at, processed_at
       FROM drift_events
       WHERE status = 'completed'
       ORDER BY processed_at DESC
       LIMIT 10`
    ).all<Partial<DriftEventRow>>();

    const completedRows = recentCompleted.results ?? [];
    const avgSchedulingDelayMs =
      completedRows.length > 0
        ? Math.round(
            completedRows.reduce((acc, row) => {
              if (!row.created_at || !row.processed_at) return acc;
              return acc + Math.max(0, Date.parse(row.processed_at) - Date.parse(row.created_at));
            }, 0) / completedRows.length
          )
        : 0;

    return c.json({
      ok: true,
      dayUtc: today,
      serverCount: Number(serverCountRow?.total ?? 0),
      presetCount: Number(presetCountRow?.total ?? 0),
      hostedBudget: {
        configured: Boolean(c.env.FIRECRAWL_API_KEY?.trim()),
        usedToday: hostedUsedToday,
        dailyCap: hostedCap,
        remainingToday: Math.max(0, hostedCap - hostedUsedToday),
        paused: hostedUsedToday >= hostedCap,
        visitorCap,
        visitorUsedToday,
        visitorRemainingToday: Math.max(0, visitorCap - visitorUsedToday),
      },
      spendByTrigger: byTrigger.results ?? [],
      driftQueue: {
        countsByStatus: queueSummary.results ?? [],
        avgSchedulingDelayMs,
        queuedBacklog: recentQueued.results ?? [],
        recentCompleted: completedRows,
      },
    });
  });

  app.get("/mcp/:slug", async (c) => {
    const slug = sanitizeSlug(c.req.param("slug"));
    const baseUrl = resolveBaseUrl(c.req.url, c.env);
    const virtualBundle = await resolveVirtualMcpBundle(c.env.DB, slug, baseUrl);
    const row = virtualBundle
      ? null
      : await c.env.DB.prepare("SELECT * FROM mcp_servers WHERE slug = ?")
          .bind(slug)
          .first<ServerRow>();
    if (!virtualBundle && !row) {
      return c.json({ ok: false, error: `MCP server "${slug}" not found.` }, 404);
    }

    // Per MCP 2025-03-26 Streamable HTTP transport: return 405 when client requests SSE stream on GET.
    const accept = c.req.header("accept")?.toLowerCase() ?? "";
    if (accept.includes("text/event-stream")) {
      return c.text("SSE GET stream not offered; send JSON-RPC requests via POST.", 405, {
        Allow: "POST",
      });
    }

    const server = virtualBundle ? virtualBundle.server : rowToCompiledServer(row!);
    return c.json({
      ok: true,
      slug: server.slug,
      title: server.title,
      targetUrl: server.targetUrl,
      status: server.status,
      version: server.version,
      toolsCount: server.tools.length,
      tools: server.tools.map((t) => ({ name: t.name, description: t.description })),
      alexandriaBindings: server.alexandriaTools.map((a) => a.skillRef),
      ...buildClientConfigs(server.slug, baseUrl),
    });
  });

  app.post("/mcp/:slug", async (c) => {
    const slug = sanitizeSlug(c.req.param("slug"));
    const baseUrl = resolveBaseUrl(c.req.url, c.env);
    const virtualBundle = await resolveVirtualMcpBundle(c.env.DB, slug, baseUrl);
    const row = virtualBundle
      ? null
      : await c.env.DB.prepare("SELECT * FROM mcp_servers WHERE slug = ?")
          .bind(slug)
          .first<ServerRow>();

    if (!virtualBundle && !row) {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32004, message: `MCP server "${slug}" not found.` },
        },
        404
      );
    }

    let rpcBody: unknown;
    try {
      rpcBody = await c.req.json();
    } catch {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: expected valid JSON-RPC 2.0 body." },
        },
        400
      );
    }

    let execCtx: WaitUntilCtx | undefined;
    try {
      execCtx = c.executionCtx;
    } catch {
      execCtx = undefined;
    }

    const result = await handleMcpJsonRpc({
      server: virtualBundle ? virtualBundle.server : rowToCompiledServer(row!),
      toolServerByToolName: virtualBundle?.toolServerByToolName,
      body: rpcBody,
      env: c.env,
      headers: c.req.raw.headers,
      db: c.env.DB,
      ctx: execCtx,
      fetchFn: options.fetchFn,
    });

    if (result.status === 202 || result.payload === null) {
      return c.body(null, 202);
    }

    return c.json(result.payload as Record<string, unknown>, result.status as 200 | 400);
  });

  app.get("/skill/:slug", async (c) => {
    const slug = sanitizeSlug(c.req.param("slug"));
    const baseUrl = resolveBaseUrl(c.req.url, c.env);
    const virtualBundle = await resolveVirtualMcpBundle(c.env.DB, slug, baseUrl);
    const row = virtualBundle
      ? null
      : await c.env.DB.prepare("SELECT * FROM mcp_servers WHERE slug = ?")
          .bind(slug)
          .first<ServerRow>();

    if (!virtualBundle && !row) {
      return c.text(`Skill "${slug}" not found.`, 404);
    }
    const hydrated = virtualBundle
      ? virtualBundle.server
      : hydrateSkillForOrigin(rowToCompiledServer(row!), baseUrl);
    return c.text(hydrated.skillMarkdown, 200, {
      "Content-Type": "text/markdown; charset=utf-8",
    });
  });

  app.get("/cli/:slug", async (c) => {
    const slug = sanitizeSlug(c.req.param("slug"));
    const baseUrl = resolveBaseUrl(c.req.url, c.env);
    const virtualBundle = await resolveVirtualMcpBundle(c.env.DB, slug, baseUrl);
    const row = virtualBundle
      ? null
      : await c.env.DB.prepare("SELECT * FROM mcp_servers WHERE slug = ?")
          .bind(slug)
          .first<ServerRow>();

    if (!virtualBundle && !row) {
      return c.json({ ok: false, error: `Server "${slug}" not found.` }, 404);
    }

    const server = virtualBundle ? virtualBundle.server : rowToCompiledServer(row!);
    const firstTool = server.tools[0];
    const sampleFlags = firstTool
      ? Object.entries(firstTool.sampleArgs)
          .map(([k, v]) => `--arg ${k}=${JSON.stringify(String(v))}`)
          .join(" ")
      : "";

    return c.json({
      ok: true,
      slug,
      commands: {
        inspect: `URL2MCP_URL=${baseUrl} node bin/url2mcp.mjs view ${slug}`,
        invoke: firstTool
          ? `URL2MCP_URL=${baseUrl} node bin/url2mcp.mjs call ${slug} ${firstTool.name} ${sampleFlags}`.trim()
          : `URL2MCP_URL=${baseUrl} node bin/url2mcp.mjs list`,
        claudeCode: `claude mcp add --transport http url2mcp-${slug} ${baseUrl}/mcp/${slug}`,
      },
    });
  });

  app.all("*", async (c) => {
    if (c.env.ASSETS) {
      return c.env.ASSETS.fetch(c.req.raw);
    }
    return c.json({ ok: false, error: "Not found." }, 404);
  });

  app.onError((err, c) => {
    console.error(JSON.stringify({ level: "error", message: err.message, path: c.req.path }));
    return c.json({ ok: false, error: "Internal server error." }, 500);
  });

  return app;
}

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: WorkerEnv, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
        await ensurePresetsSeeded(env.DB);
        await drainQueuedDriftEvents({ db: env.DB, env, limit: 5 });
      })()
    );
  },
};
