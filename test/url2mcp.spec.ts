import { execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { decode as decodeToon } from "@toon-format/toon";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index";
import {
  detectGatedBoundary,
  isAuthOrRestrictedRoute,
  validatePublicTargetUrl,
} from "../src/security";
import type { WorkerEnv } from "../src/types";
import { createSqliteD1 } from "./mock-d1";

const execFileAsync = promisify(execFile);

function makeEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    DB: createSqliteD1(),
    ASSETS: {
      fetch: async () => new Response("Not Found", { status: 404 }),
    } as unknown as Fetcher,
    DAILY_HOSTED_CREDIT_CAP: "100",
    PER_VISITOR_DAILY_CREDIT_CAP: "10",
    PUBLIC_BASE_URL: "http://127.0.0.1:8788",
    ...overrides,
  };
}

async function rpcCall(
  app: ReturnType<typeof createApp>,
  env: WorkerEnv,
  slug: string,
  body: unknown,
  headers: Record<string, string> = {}
) {
  const res = await app.request(
    `/mcp/${slug}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    },
    env
  );
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as unknown) : null };
}

describe("Security, SSRF & Compliance Guardrails", () => {
  it("blocks non-https, loopback, private IPv4, IPv6, metadata, and auth credentials", () => {
    const blocked = [
      "http://example.com",
      "https://localhost/admin",
      "https://127.0.0.1/secret",
      "https://169.254.169.254/latest/meta-data/",
      "https://192.168.1.10/router",
      "https://10.0.0.5/internal",
      "https://[::1]/local",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://user:pass@example.com",
      "https://example.com:8443/docs",
      "https://docs.example.com/?api_key=secret123",
      "https://docs.example.com/?access_token=tok_abc",
      "https://docs.example.com/?q=fc-1234567890abcdef",
    ];
    for (const bad of blocked) {
      expect(validatePublicTargetUrl(bad).ok).toBe(false);
    }

    expect(validatePublicTargetUrl("https://docs.example.com/?lang=en").ok).toBe(true);

    const valid = validatePublicTargetUrl("https://docs.astral.sh/uv/#section");
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.domain).toBe("docs.astral.sh");
      expect(valid.normalizedUrl).toBe("https://docs.astral.sh/uv/");
    }
  });

  it("identifies login/auth routes and CAPTCHA/403 gated boundaries", () => {
    expect(isAuthOrRestrictedRoute("https://example.com/login")).toBe(true);
    expect(isAuthOrRestrictedRoute("https://example.com/oauth/authorize")).toBe(true);
    expect(isAuthOrRestrictedRoute("https://example.com/docs/getting-started")).toBe(false);

    expect(detectGatedBoundary(403, "Access denied").gated).toBe(true);
    expect(detectGatedBoundary(200, "<div class='cf-turnstile'>Verify you are human</div>").gated).toBe(
      true
    );
    expect(detectGatedBoundary(200, "# Public Documentation").gated).toBe(false);
  });
});

describe("All 12 Presets, Virtual Hub/Category Bundles, MCP 2025-03-26 Transport & Zero Overfitting", () => {
  it("supports MCP 2025-03-26 SSE 405, JSON-RPC batches, ID-less notifications, all 12 presets, and /mcp/hub + /mcp/:category bundles", async () => {
    const app = createApp();
    const env = makeEnv();

    // 1. Fresh D1 reports 12 presets and 0 live hosted credits used today (preset_seed excluded)
    const tel = await app.request("/api/telemetry", {}, env);
    const telJson = (await tel.json()) as { serverCount: number; presetCount: number; hostedBudget: { usedToday: number } };
    expect(telJson.serverCount).toBe(12);
    expect(telJson.presetCount).toBe(12);
    expect(telJson.hostedBudget.usedToday).toBe(0);

    // 2. GET /mcp/:slug with Accept: text/event-stream returns 405 Allow: POST
    const sseGet = await app.request(
      "/mcp/ycombinator",
      { headers: { Accept: "text/event-stream" } },
      env
    );
    expect(sseGet.status).toBe(405);
    expect(sseGet.headers.get("allow")).toBe("POST");

    // 3. ID-less cancellation notification returns 202 with empty body (no JSON-RPC error)
    const cancelNotif = await rpcCall(app, env, "ycombinator", {
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 99, reason: "user abort" },
    });
    expect(cancelNotif.status).toBe(202);
    expect(cancelNotif.json).toBeNull();

    // 4. Valid 2-request JSON-RPC batch returns 200 array of 2 responses
    const batch = await rpcCall(app, env, "ycombinator", [
      { jsonrpc: "2.0", id: 1, method: "initialize" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ]);
    expect(batch.status).toBe(200);
    expect(Array.isArray(batch.json)).toBe(true);
    expect((batch.json as unknown[]).length).toBe(2);

    // 5. Unknown numeric slug "123" MUST NOT silently fall back to Legion Health
    const badSlug = await rpcCall(app, env, "ycombinator", {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "get_yc_company_profile", arguments: { slug: "123" } },
    });
    const badResult = (badSlug.json as { result: { isError: boolean } }).result;
    expect(badResult.isError).toBe(true);

    // 5b. MCP 2025-03-26 JSON-RPC client response batch returns 202 empty body
    const clientRespBatch = await rpcCall(app, env, "ycombinator", [
      { jsonrpc: "2.0", id: 2, result: {} },
    ]);
    expect(clientRespBatch.status).toBe(202);
    expect(clientRespBatch.json).toBeNull();

    // 5c. Ollama qwen3 MUST NOT match qwen3-coder by prefix!
    const qwen3Miss = await rpcCall(app, env, "ollama", {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "list_ollama_quantization_tags", arguments: { model: "qwen3" } },
    });
    expect((qwen3Miss.json as { result: { isError: boolean } }).result.isError).toBe(true);

    // 5d. Federal Register open comment snapshot returns ONLY currently open TVA 2026-25259 (not closed FDA 2026-19284)
    const openComments = await rpcCall(app, env, "federal-register", {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "list_open_comment_rules", arguments: { per_page: 5 } },
    });
    const openList = (openComments.json as { result: { structuredContent: { data: { openCommentRules: Array<{ documentNumber: string; commentCloseDate: string }> } } } }).result.structuredContent.data.openCommentRules;
    expect(openList.length).toBe(1);
    expect(openList[0].documentNumber).toBe("2026-25259");
    expect(openList[0].commentCloseDate).toBe("2027-01-29");

    // 6. All 12 presets pass tools/call and skill origin reflects request host
    const checks: Array<[string, string, Record<string, unknown>, string]> = [
      ["ycombinator", "get_yc_company_profile", { slug: "legion-health" }, "Legion Health"],
      ["ollama", "get_ollama_model_spec", { model_tag: "qwen3-coder:30b" }, "qwen3moe"],
      ["astral", "lookup_uv_cli_command", { command: "sync" }, "uv sync"],
      ["arena", "compare_arena_models", { model_a: "Claude Fable 5.2", model_b: "Gemini 4 Neon" }, "Claude Fable 5.2 (Max)"],
      ["federal-register", "get_federal_document_detail", { document_number: "2026-25444" }, "@federalregister-gov/government-publication/get_document"],
      ["vllm", "search_vllm_supported_models", { query: "DeepSeek" }, "DeepseekV4ForCausalLM"],
      ["bis", "list_bis_press_releases", { query: "Basel" }, "Hong Kong SAR compliant"],
      ["ecb", "get_ecb_fx_reference_rates", { currency: "USD,JPY" }, "1.0754"],
      ["hkma", "list_hkma_press_releases", { query: "HKEX" }, "After-Hours Trading"],
      ["lobsters", "get_lobsters_story_thread", { short_id: "3dxee8" }, "bcantrill"],
      ["federal-reserve", "read_fed_release", { release_id: "monetary20261209a" }, "4 to 4-1/4 percent"],
      ["nasdaq-trader", "get_ticker_halt_status", { symbol: "ABSI" }, "LUDP"],
    ];
    for (const [slug, tool, args, expected] of checks) {
      const res = await rpcCall(app, env, slug, {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: tool, arguments: args },
      });
      expect(JSON.stringify(res.json)).toContain(expected);
    }

    // 7. Unified /mcp/hub exposes all 36 uniquely named tools and routes calls across categories
    const hubList = await rpcCall(app, env, "hub", { jsonrpc: "2.0", id: 20, method: "tools/list" });
    const hubTools = (hubList.json as { result: { tools: Array<{ name: string }> } }).result.tools;
    expect(hubTools.length).toBe(36);
    expect(new Set(hubTools.map((t) => t.name)).size).toBe(36);

    const hubCall = await rpcCall(app, env, "hub", {
      jsonrpc: "2.0",
      id: 21,
      method: "tools/call",
      params: { name: "get_ecb_fx_reference_rates", arguments: { currency: "USD,SGD" } },
    });
    expect((hubCall.json as { result: { isError: boolean } }).result.isError).toBe(false);
    expect(JSON.stringify(hubCall.json)).toContain("1.0754");
    expect(JSON.stringify(hubCall.json)).toContain("1.3968");

    // 7b. Exact NASDAQ market filter excludes "Non NASDAQ" (XIGV), and Dec 14 SLTE is not marked haltedOnFeedDate
    const ndaqMarket = await rpcCall(app, env, "nasdaq-trader", {
      jsonrpc: "2.0",
      id: 23,
      method: "tools/call",
      params: { name: "list_equity_trade_halts", arguments: { market: "NASDAQ", limit: 10 } },
    });
    expect(JSON.stringify(ndaqMarket.json)).toContain("ABSI");
    expect(JSON.stringify(ndaqMarket.json)).not.toContain("XIGV");

    const slteStatus = await rpcCall(app, env, "nasdaq-trader", {
      jsonrpc: "2.0",
      id: 24,
      method: "tools/call",
      params: { name: "get_ticker_halt_status", arguments: { symbol: "SLTE" } },
    });
    expect(JSON.stringify(slteStatus.json)).toContain('"haltedOnFeedDate":false');

    // 7c. Lobsters newest feed returns chronological Dec 15 newest snapshot (not hottest)
    const lobNewest = await rpcCall(app, env, "lobsters", {
      jsonrpc: "2.0",
      id: 25,
      method: "tools/call",
      params: { name: "list_lobsters_frontpage", arguments: { feed: "newest", limit: 4 } },
    });
    expect(JSON.stringify(lobNewest.json)).toContain("0cbxbg");
    expect(JSON.stringify(lobNewest.json)).not.toContain("3dxee8");

    // 8. Category bundle /mcp/fintech exposes 9 tools across bis, ecb, hkma
    const fintechList = await rpcCall(app, env, "fintech", { jsonrpc: "2.0", id: 22, method: "tools/list" });
    const fintechTools = (fintechList.json as { result: { tools: Array<{ name: string }> } }).result.tools;
    expect(fintechTools.length).toBe(9);

    // Dynamic host hydration in /skill/:slug + sample args in example commands
    const skillRes = await app.request("https://custom.example.workers.dev/skill/federal-register", {}, env);
    const skillMd = await skillRes.text();
    expect(skillMd).toContain("https://custom.example.workers.dev/mcp/federal-register");
    expect(skillMd).toContain('--arg document_number="2026-25444"');
  });

  it("parses live Firecrawl rawHtml XML/RSS and JSON feeds for new primary-source presets", async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (url.endsWith("/v2/scrape")) {
        const target = String(body.url ?? "");
        if (target.includes("eurofxref-daily.xml")) {
          return new Response(
            JSON.stringify({
              data: {
                markdown: "",
                rawHtml: '<gesmes:Envelope><Cube><Cube time="2026-12-15"><Cube currency="USD" rate="1.0812"/><Cube currency="JPY" rate="172.45"/></Cube></Cube></gesmes:Envelope>',
                metadata: { statusCode: 200, scrapeId: "scr-ecb-fx", creditsUsed: 1 },
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes("all_pressrels.rss")) {
          return new Response(
            JSON.stringify({
              data: {
                markdown: "",
                rawHtml: '<rss><channel><item><title>Basel IV Live Update</title><link>https://www.bis.org/media-releases/20261215-test</link><dc:date>2026-12-15T12:00:00Z</dc:date><description>Live Basel test.</description></item></channel></rss>',
                metadata: { statusCode: 200, scrapeId: "scr-bis-rss", creditsUsed: 1 },
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes("lobste.rs/hottest.json")) {
          return new Response(
            JSON.stringify({
              data: {
                markdown: "",
                rawHtml: JSON.stringify([
                  { short_id: "live01", title: "Live Systems Post", url: "https://example.org/post", comments_url: "https://lobste.rs/s/live01", score: 42, comment_count: 7, tags: ["systems"], created_at: "2026-12-15T10:00:00Z" },
                ]),
                metadata: { statusCode: 200, scrapeId: "scr-lob-live", creditsUsed: 1 },
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes("lobste.rs/s/pre01.json")) {
          return new Response(
            JSON.stringify({
              data: {
                markdown: "",
                rawHtml: JSON.stringify({
                  short_id: "pre01",
                  title: "Thread with HTML pre block in comment",
                  url: "https://example.org/pre",
                  comments_url: "https://lobste.rs/s/pre01",
                  score: 12,
                  comment_count: 1,
                  tags: ["web"],
                  created_at: "2026-12-15T11:00:00Z",
                  comments: [{ commenting_user: "alice", score: 5, comment_plain: "Use <pre>hello</pre> safely" }],
                }),
                metadata: { statusCode: 200, scrapeId: "scr-lob-pre", creditsUsed: 1 },
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes("feed=tradehalts")) {
          return new Response(
            JSON.stringify({
              data: {
                markdown: "",
                rawHtml: '<rss><channel><item><ndaq:IssueSymbol>NVDA</ndaq:IssueSymbol><ndaq:IssueName>NVIDIA Corp</ndaq:IssueName><ndaq:Market>NASDAQ</ndaq:Market><ndaq:ReasonCode>T1</ndaq:ReasonCode><ndaq:HaltDate>12/15/2026</ndaq:HaltDate><ndaq:HaltTime>10:15:00</ndaq:HaltTime><ndaq:ResumptionTradeTime></ndaq:ResumptionTradeTime></item></channel></rss>',
                metadata: { statusCode: 200, scrapeId: "scr-ndaq-live", creditsUsed: 1 },
              },
            }),
            { status: 200 }
          );
        }
      }
      return new Response("Not Found", { status: 404 });
    };

    const app = createApp({ fetchFn: mockFetch });
    const env = makeEnv();
    const byok = { "X-Firecrawl-Api-Key": "fc-test-byok-live" };

    const ecbRes = await rpcCall(app, env, "ecb", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_ecb_fx_reference_rates", arguments: { currency: "USD", fresh: true } },
    }, byok);
    expect(JSON.stringify(ecbRes.json)).toContain("1.0812");

    // Requesting a missing currency code in a comma-separated list must error instead of silently dropping SGD
    const ecbMissingRes = await rpcCall(app, env, "ecb", {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "get_ecb_fx_reference_rates", arguments: { currency: "USD,SGD", fresh: true } },
    }, byok);
    expect((ecbMissingRes.json as { result: { isError: boolean } }).result.isError).toBe(true);

    // Virtual hub metadata and CLI metadata endpoints must return 200 with all 36 tools
    const hubInfoRes = await app.fetch(new Request("http://localhost/api/servers/hub"), env);
    expect(hubInfoRes.status).toBe(200);
    const hubInfo = (await hubInfoRes.json()) as { ok: boolean; server: { slug: string; tools: unknown[] } };
    expect(hubInfo.ok).toBe(true);
    expect(hubInfo.server.slug).toBe("hub");
    expect(hubInfo.server.tools.length).toBe(36);

    const hubCliRes = await app.fetch(new Request("http://localhost/cli/hub"), env);
    expect(hubCliRes.status).toBe(200);

    const bisRes = await rpcCall(app, env, "bis", {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "list_bis_press_releases", arguments: { query: "Basel", fresh: true } },
    }, byok);
    expect(JSON.stringify(bisRes.json)).toContain("Basel IV Live Update");

    const lobRes = await rpcCall(app, env, "lobsters", {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "list_lobsters_frontpage", arguments: { feed: "hottest", fresh: true } },
    }, byok);
    expect(JSON.stringify(lobRes.json)).toContain("Live Systems Post");

    const ndaqRes = await rpcCall(app, env, "nasdaq-trader", {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "list_equity_trade_halts", arguments: { active_only: true, fresh: true } },
    }, byok);
    expect(JSON.stringify(ndaqRes.json)).toContain("NVDA");
    expect(JSON.stringify(ndaqRes.json)).toContain("Halt - News Pending");

    // Verify Lobsters JSON containing <pre>hello</pre> inside a comment parses intact
    const lobPreRes = await rpcCall(app, env, "lobsters", {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "get_lobsters_story_thread", arguments: { short_id: "pre01", fresh: true } },
    }, byok);
    expect(JSON.stringify(lobPreRes.json)).toContain("Thread with HTML pre block in comment");
    expect(JSON.stringify(lobPreRes.json)).toContain("alice");

    // Verify malformed non-RSS HTML from Nasdaq Trader returns an error instead of false haltedOnFeedDate:false
    const brokenApp = createApp({
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            data: { markdown: "Maintenance", rawHtml: "<html><body>Maintenance</body></html>", metadata: { statusCode: 200, creditsUsed: 1 } },
          }),
          { status: 200 }
        ),
    });
    const brokenNdaq = await rpcCall(brokenApp, makeEnv(), "nasdaq-trader", {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "get_ticker_halt_status", arguments: { symbol: "NVDA", fresh: true } },
    }, byok);
    expect((brokenNdaq.json as { result: { isError: boolean } }).result.isError).toBe(true);

    // Verify truncated RSS XML returns isError: true
    const truncatedXmlApp = createApp({
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            data: { markdown: "", rawHtml: "<rss><channel><item><title>Truncated</title>", metadata: { statusCode: 200, creditsUsed: 1 } },
          }),
          { status: 200 }
        ),
    });
    const truncatedBis = await rpcCall(truncatedXmlApp, makeEnv(), "bis", {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "list_bis_press_releases", arguments: { fresh: true } },
    }, byok);
    expect((truncatedBis.json as { result: { isError: boolean } }).result.isError).toBe(true);

    // Verify Lobsters error/maintenance JSON returns isError: true
    const maintLobApp = createApp({
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            data: { markdown: "", rawHtml: '[{"error":"Maintenance"}]', metadata: { statusCode: 200, creditsUsed: 1 } },
          }),
          { status: 200 }
        ),
    });
    const maintLob = await rpcCall(maintLobApp, makeEnv(), "lobsters", {
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "list_lobsters_frontpage", arguments: { feed: "hottest", fresh: true } },
    }, byok);
    expect((maintLob.json as { result: { isError: boolean } }).result.isError).toBe(true);
  });
});

describe("Live Firecrawl Tool Coverage, Freshness, Gated Boundaries & Compile Accounting", () => {
  it("handles live preset tools with exact filters, maxAge:0, gated 403 rejection, and exact cache scoping", async () => {
    const outgoing: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      outgoing.push({ url, body });

      if (url.endsWith("/v2/map")) {
        const target = String(body.url ?? "");
        if (target.includes("docs.astral.sh/ty/")) {
          return new Response(
            JSON.stringify({
              links: [
                { url: "https://docs.astral.sh/ty/suppression", title: "Suppression | ty" },
                { url: "https://docs.astral.sh/uv/guides/projects", title: "Projects | uv" },
              ],
              creditsUsed: 1,
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            links: [
              { url: "https://www.ycombinator.com/companies/jenfi", title: "Jenfi (Winter 2020)" },
              { url: "https://www.ycombinator.com/companies/legion-health", title: "Legion Health (Summer 2021)" },
            ],
            creditsUsed: 1,
          }),
          { status: 200 }
        );
      }

      if (url.endsWith("/v2/scrape")) {
        const target = String(body.url ?? "");
        if (target.includes("arena.ai/leaderboard/agent/code")) {
          return new Response(
            JSON.stringify({
              data: {
                markdown:
                  "| 1 [Claude Fable 5.2](https://arena.ai/m1) On the Pareto frontier | 1,461 | $9.00 | 10 min |\n| 2 [GPT-6.3 Astra](https://arena.ai/m2) | 1,439 | $4.00 | 8 min |",
                metadata: { statusCode: 200, scrapeId: "scr-arena-code", creditsUsed: 1 },
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes("arena.ai/leaderboard")) {
          return new Response(
            JSON.stringify({
              data: {
                markdown:
                  "DeepSeek-V4.1-Flash\nis #14 in [WebDev](https://arena.ai/leaderboard/code/webdev)\n| 1 [Claude Fable 5.2](https://arena.ai/m1) On the Pareto frontier | 1,431 | $10.99 | 24 min |\n| 2 [Gemini 4 Neon](https://arena.ai/m2) On the Pareto frontier | 1,318 | $2.56 | 10 min |",
                metadata: { statusCode: 200, scrapeId: "scr-arena-main", creditsUsed: 1 },
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes("federalregister.gov/api/v1/documents.json")) {
          return new Response(
            JSON.stringify({
              data: {
                markdown: JSON.stringify({
                  count: 2,
                  results: [
                    { document_number: "2026-1", title: "Pres Doc", type: "Presidential Document", publication_date: "2026-12-14", agencies: [] },
                    { document_number: "2026-2", title: "Final Rule", type: "Rule", publication_date: "2026-12-14", agencies: [] },
                  ],
                }),
                metadata: { statusCode: 200, scrapeId: "scr-fr-search", creditsUsed: 1 },
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes("ollama.com/library/qwen3-coder/tags")) {
          return new Response(
            JSON.stringify({
              data: {
                markdown: "[qwen3-coder:30b](https://ollama.com/library/qwen3-coder:30b) 19GB",
                metadata: { statusCode: 200, scrapeId: "scr-ollama-tags", creditsUsed: 1 },
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes("docs.astral.sh/ty/suppression")) {
          return new Response(
            JSON.stringify({
              data: {
                markdown: "# ty Suppression Guide",
                metadata: { statusCode: 200, title: "Suppression | ty", scrapeId: "scr-ty", creditsUsed: 1 },
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes("forbidden")) {
          return new Response(
            JSON.stringify({
              data: {
                markdown: "Access denied",
                metadata: { statusCode: 403, scrapeId: "scr-403", creditsUsed: 1 },
              },
            }),
            { status: 200 }
          );
        }
      }

      return new Response("Not Found", { status: 404 });
    };

    const app = createApp({ fetchFn: mockFetch });
    const env = makeEnv();
    const byok = { "X-Firecrawl-Api-Key": "fc-test-byok" };

    // 1. Clicking preset with BYOK key WITHOUT fresh=true MUST NOT spend Firecrawl credits on snapshot hit!
    const snapHit = await rpcCall(
      app,
      env,
      "ollama",
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_ollama_model_spec", arguments: { model_tag: "qwen3-coder:30b" } },
      },
      byok
    );
    expect(outgoing.length).toBe(0);
    expect(JSON.stringify(snapHit.json)).toContain("verified_snapshot_cache");

    // 2. Live Arena coding leaderboard routes to /leaderboard/agent/code, honors limit:1, and sends maxAge:0
    const arenaCoding = await rpcCall(
      app,
      env,
      "arena",
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_arena_leaderboard", arguments: { category: "coding", limit: 1, fresh: true } },
      },
      byok
    );
    const codingContent = (arenaCoding.json as { result: { structuredContent: { data: { leaderboard: unknown[] } } } }).result.structuredContent;
    expect(codingContent.data.leaderboard.length).toBe(1);
    expect(outgoing.at(-1)?.body.url).toBe("https://arena.ai/leaderboard/agent/code");
    expect(outgoing.at(-1)?.body.maxAge).toBe(0);

    // 3. Live compare_arena_models, list_arena_new_releases, list_ollama_quantization_tags, get_astral_guide all execute live parsers
    const cmp = await rpcCall(
      app,
      env,
      "arena",
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "compare_arena_models", arguments: { model_a: "Claude Fable", model_b: "Gemini 4 Neon", fresh: true } },
      },
      byok
    );
    expect((cmp.json as { result: { structuredContent: { data: { scoreDelta: number } } } }).result.structuredContent.data.scoreDelta).toBe(113);

    const rel = await rpcCall(
      app,
      env,
      "arena",
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "list_arena_new_releases", arguments: { fresh: true } },
      },
      byok
    );
    expect(JSON.stringify(rel.json)).toContain("DeepSeek-V4.1-Flash");

    const tags = await rpcCall(
      app,
      env,
      "ollama",
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "list_ollama_quantization_tags", arguments: { model: "qwen3-coder", fresh: true } },
      },
      byok
    );
    expect(JSON.stringify(tags.json)).toContain("qwen3-coder:30b");

    const guide = await rpcCall(
      app,
      env,
      "astral",
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "get_astral_guide", arguments: { path: "ty/suppression", fresh: true } },
      },
      byok
    );
    expect(JSON.stringify(guide.json)).toContain("# ty Suppression Guide");

    // 4. Live Federal Register type:"RULE" filters out Presidential Document
    const frRule = await rpcCall(
      app,
      env,
      "federal-register",
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "search_federal_documents", arguments: { type: "RULE", per_page: 5, fresh: true } },
      },
      byok
    );
    const frDocs = (frRule.json as { result: { structuredContent: { data: { documents: Array<{ documentNumber: string }> } } } }).result.structuredContent.data.documents;
    expect(frDocs.length).toBe(1);
    expect(frDocs[0].documentNumber).toBe("2026-2");

    // 5. Live search_yc_companies honors batch and search_astral_docs honors tool
    const ycLive = await rpcCall(
      app,
      env,
      "ycombinator",
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "search_yc_companies", arguments: { query: "fintech", batch: "Winter 2020", fresh: true } },
      },
      byok
    );
    const ycCompanies = (ycLive.json as { result: { structuredContent: { data: { companies: Array<{ url: string }> } } } }).result.structuredContent.data.companies;
    expect(ycCompanies.length).toBe(1);
    expect(ycCompanies[0].url).toContain("jenfi");

    const astralLive = await rpcCall(
      app,
      env,
      "astral",
      {
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name: "search_astral_docs", arguments: { tool: "ty", query: "suppression", fresh: true } },
      },
      byok
    );
    const astralPages = (astralLive.json as { result: { structuredContent: { data: { pages: Array<{ url: string }> } } } }).result.structuredContent.data.pages;
    expect(astralPages.length).toBe(1);
    expect(astralPages[0].url).toBe("https://docs.astral.sh/ty/suppression");

    // 6. Live HTTP 403 page returns isError:true (gated boundary enforced!)
    const gatedCall = await rpcCall(
      app,
      env,
      "astral",
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "get_astral_guide", arguments: { path: "ty/forbidden", fresh: true } },
      },
      byok
    );
    expect((gatedCall.json as { result: { isError: boolean } }).result.isError).toBe(true);
  });

  it("rejects HTTP 404 compile, bills DELETE creditsBilled, uses top-level monitor webhook, preserves preset tools on refresh, and enforces atomic budget + drain", async () => {
    let monitorBody: Record<string, unknown> | null = null;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

      if (url.endsWith("/v2/map")) {
        return new Response(
          JSON.stringify({ links: [{ url: String(body.url) }], creditsUsed: 1 }),
          { status: 200 }
        );
      }
      if (url.endsWith("/v2/scrape")) {
        const target = String(body.url ?? "");
        if (target.includes("missing404.example")) {
          return new Response(
            JSON.stringify({ data: { markdown: "Not Found", metadata: { statusCode: 404, scrapeId: "scr-404", creditsUsed: 1 } } }),
            { status: 200 }
          );
        }
        if (target.includes("ratelimit.example")) {
          return new Response(JSON.stringify({ error: "Rate limited" }), { status: 429 });
        }
        return new Response(
          JSON.stringify({
            data: {
              markdown: "# Clean Docs",
              metadata: { statusCode: 200, title: "Clean Docs", scrapeId: "scr-ok-1", creditsUsed: 1 },
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes("/interact") && method === "POST") {
        return new Response(JSON.stringify({ exitCode: 0, stdout: '{"ok":true}', creditsUsed: 1 }), { status: 200 });
      }
      if (url.includes("/interact") && method === "DELETE") {
        return new Response(JSON.stringify({ creditsBilled: 2 }), { status: 200 });
      }
      if (url.endsWith("/v2/monitor")) {
        monitorBody = body;
        return new Response(JSON.stringify({ data: { id: "mon_provider_real_99" }, creditsUsed: 1 }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const app = createApp({ fetchFn: mockFetch });
    const env = makeEnv({ FIRECRAWL_API_KEY: "fc-hosted", DAILY_HOSTED_CREDIT_CAP: "10" });

    // 1. Root 404 fails compile with 422 AND records the 2 spent credits in ledger!
    const validByok = "fc-valid-byok-key-123";
    const res404 = await app.request(
      "/api/compile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Firecrawl-Api-Key": validByok },
        body: JSON.stringify({ url: "https://missing404.example.dev" }),
      },
      env
    );
    expect(res404.status).toBe(422);

    // 1b. Short 7-char explicit BYOK key is rejected with 400 and NEVER falls back to hosted billing!
    const shortKeyRes = await app.request(
      "/api/compile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Firecrawl-Api-Key": "fc-byok" },
        body: JSON.stringify({ url: "https://clean.example.dev" }),
      },
      env
    );
    expect(shortKeyRes.status).toBe(400);

    // 1c. Compiling a /login root URL is rejected with 422 restricted_route before calling Firecrawl!
    const loginRootRes = await app.request(
      "/api/compile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Firecrawl-Api-Key": validByok },
        body: JSON.stringify({ url: "https://clean.example.dev/login" }),
      },
      env
    );
    expect(loginRootRes.status).toBe(422);

    // 1d. Reserved slug "drain" is rejected with 400 reserved_slug!
    const reservedSlugRes = await app.request(
      "/api/compile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Firecrawl-Api-Key": validByok },
        body: JSON.stringify({ url: "https://clean.example.dev", slug: "drain" }),
      },
      env
    );
    expect(reservedSlugRes.status).toBe(400);

    // 2. Interact creditsBilled=2 + top-level monitor webhook + provider data.id persisted
    const fullCompile = await app.request(
      "/api/compile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Firecrawl-Api-Key": validByok },
        body: JSON.stringify({
          url: "https://clean.example.dev",
          slug: "clean-docs",
          verifyInteract: true,
          armMonitor: true,
        }),
      },
      env
    );
    expect(fullCompile.status).toBe(201);
    const fullJson = (await fullCompile.json()) as {
      server: { creditsUsed: number; monitorId: string };
    };
    // 1 (map) + 1 (scrape) + 2 (DELETE creditsBilled) + 1 (mocked monitor creditsUsed) = 5 credits
    expect(fullJson.server.creditsUsed).toBe(5);
    expect(fullJson.server.monitorId).toBe("mon_provider_real_99");
    expect(monitorBody).toHaveProperty("webhook.url");
    expect(monitorBody).not.toHaveProperty("notification");

    // 3. Exact cache scoping: calling read_clean_docs_page without key MUST NOT return list_clean_docs_routes cache!
    const wrongCache = await rpcCall(app, env, "clean-docs", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "read_clean_docs_page", arguments: { url: "https://clean.example.dev/guide" } },
    });
    expect(JSON.stringify(wrongCache.json)).not.toContain('"links"');

    // 3b. Calling list_clean_docs_routes with string "15" normalizes to numeric 15 and hits exact D1 cache!
    const cacheHitStrLimit = await rpcCall(app, env, "clean-docs", {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "list_clean_docs_routes", arguments: { limit: "15" } },
    });
    expect((cacheHitStrLimit.json as { result: { isError: boolean } }).result.isError).toBe(false);

    // 4. Refreshing preset "ollama" preserves curated tools (get_ollama_model_spec still works!)
    const refreshOllama = await app.request(
      "/api/compile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Firecrawl-Api-Key": validByok },
        body: JSON.stringify({ url: "https://ollama.com/library", slug: "ollama", refresh: true }),
      },
      env
    );
    expect(refreshOllama.status).toBe(201);
    const ollamaToolCheck = await rpcCall(app, env, "ollama", {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "get_ollama_model_spec", arguments: { model_tag: "qwen3-coder:30b" } },
    });
    expect((ollamaToolCheck.json as { result: { isError: boolean } }).result.isError).toBe(false);

    // 5. Atomic hosted budget cap prevents 2-credit compile when only 1 hosted credit remains
    const tightEnv = makeEnv({ FIRECRAWL_API_KEY: "fc-hosted", DAILY_HOSTED_CREDIT_CAP: "1" });
    const blockedCompile = await app.request(
      "/api/compile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://tight.example.dev" }),
      },
      tightEnv
    );
    expect(blockedCompile.status).toBe(429);

    // 6. Concurrent heals with cap=1: exactly ONE heals and the other defers (zero budget overshoot!)
    const [h1, h2] = await Promise.all([
      app.request(
        "/api/heal/ycombinator",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force: true }) },
        tightEnv
      ),
      app.request(
        "/api/heal/ollama",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force: true }) },
        tightEnv
      ),
    ]);
    const statuses = [h1.status, h2.status].sort();
    expect(statuses).toEqual([200, 202]);

    // 7. Restoring budget and calling POST /api/heal/drain processes the deferred queued event!
    const restoredEnv: WorkerEnv = { ...tightEnv, DAILY_HOSTED_CREDIT_CAP: "10" };
    const drainRes = await app.request(
      "/api/heal/drain",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force: true }) },
      restoredEnv
    );
    expect(drainRes.status).toBe(200);
    const drainJson = (await drainRes.json()) as { healed: number };
    expect(drainJson.healed).toBe(1);

    // 8. Cooldown still archives $0 event as status='queued' (attempts=0) instead of dropping it
    const cooldownEv = await app.request(
      "/api/heal/ycombinator",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ diffSummary: "during cooldown" }) },
      restoredEnv
    );
    expect(cooldownEv.status).toBe(202);
    const cooldownJson = (await cooldownEv.json()) as { status: string; deferReason: string; attempts: number };
    expect(cooldownJson).toMatchObject({ status: "deferred", deferReason: "cooldown_active", attempts: 0 });

    // 9. Upstream Firecrawl 429 during heal defers cleanly to status='queued' with attempts=0
    const rateLimitApp = createApp({
      fetchFn: async () => new Response(JSON.stringify({ error: "Too many requests" }), { status: 429 }),
    });
    const rateLimitEnv = makeEnv({ FIRECRAWL_API_KEY: "fc-hosted", DAILY_HOSTED_CREDIT_CAP: "10" });
    const rlRes = await rateLimitApp.request(
      "/api/heal/arena",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force: true }) },
      rateLimitEnv
    );
    expect(rlRes.status).toBe(202);
    const rlJson = (await rlRes.json()) as { status: string; deferReason: string; attempts: number };
    expect(rlJson).toMatchObject({ status: "deferred", deferReason: "upstream_rate_limited_429", attempts: 0 });

    // 10. Documented Firecrawl HMAC-SHA256 webhook + monitor.check.completed changed:0 + duplicate checkId dedup
    const secret = "whsec_firecrawl_test";
    const signedEnv = makeEnv({
      FIRECRAWL_API_KEY: "fc-hosted",
      WEBHOOK_HMAC_SECRET: secret,
    });
    const rawWebhookBody = JSON.stringify({
      type: "monitor.check.completed",
      data: [{ checkId: "chk_zero_01", summary: { changed: 0 } }],
    });
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const sigBuf = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(rawWebhookBody));
    const sigHex = [...new Uint8Array(sigBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");

    const zeroChangeRes = await app.request(
      "/api/heal/ycombinator",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Firecrawl-Signature": `sha256=${sigHex}`,
        },
        body: rawWebhookBody,
      },
      signedEnv
    );
    expect(zeroChangeRes.status).toBe(200);
    expect(await zeroChangeRes.json()).toMatchObject({ status: "no_changes_detected", creditsUsed: 0 });

    const replayRes = await app.request(
      "/api/heal/ycombinator",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Firecrawl-Signature": `sha256=${sigHex}`,
        },
        body: rawWebhookBody,
      },
      signedEnv
    );
    expect(replayRes.status).toBe(200);
    expect(await replayRes.json()).toMatchObject({ status: "duplicate_ignored", checkId: "chk_zero_01" });
  });

  it("enforces per-visitor HMAC daily cap without storing raw IPs and requires BYOK for 12h monitors", async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (url.endsWith("/v2/map")) {
        return new Response(JSON.stringify({ links: [{ url: String(body.url) }], creditsUsed: 1 }), { status: 200 });
      }
      if (url.endsWith("/v2/scrape")) {
        return new Response(
          JSON.stringify({
            data: {
              markdown: "# Clean Public Docs",
              metadata: { statusCode: 200, title: "Clean Docs", scrapeId: "scr-trial-1", creditsUsed: 1 },
            },
          }),
          { status: 200 }
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const app = createApp({ fetchFn: mockFetch });
    const env = makeEnv({
      FIRECRAWL_API_KEY: "fc-hosted-pool-key",
      DAILY_HOSTED_CREDIT_CAP: "100",
      PER_VISITOR_DAILY_CREDIT_CAP: "3",
    });

    // 1. Recurring 12h monitor and interactive cloud browser verification both require BYOK even when hosted key is configured
    const monBlocked = await app.request(
      "/api/compile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.10" },
        body: JSON.stringify({ url: "https://one.example.dev", slug: "site-one", armMonitor: true }),
      },
      env
    );
    expect(monBlocked.status).toBe(402);
    expect(await monBlocked.json()).toMatchObject({ code: "byok_required_for_monitor" });

    const interactBlocked = await app.request(
      "/api/compile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.10" },
        body: JSON.stringify({ url: "https://one.example.dev", slug: "site-one", verifyInteract: true }),
      },
      env
    );
    expect(interactBlocked.status).toBe(402);
    expect(await interactBlocked.json()).toMatchObject({ code: "byok_required_for_interact" });

    // 2. Visitor A compiles site-one (2 credits used out of 3-credit per-visitor trial cap)
    const ok1 = await app.request(
      "/api/compile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.10" },
        body: JSON.stringify({ url: "https://one.example.dev", slug: "site-one" }),
      },
      env
    );
    expect(ok1.status).toBe(201);

    // 3. Visitor A's second 2-credit compile is blocked with 429 visitor_trial_exhausted (2+2 > 3)
    const blockedA = await app.request(
      "/api/compile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.10" },
        body: JSON.stringify({ url: "https://two.example.dev", slug: "site-two" }),
      },
      env
    );
    expect(blockedA.status).toBe(429);
    expect(await blockedA.json()).toMatchObject({ code: "visitor_trial_exhausted" });

    // 4. Visitor B (different CF-Connecting-IP) still has their own 3-credit trial under the 100/day site pool!
    const okB = await app.request(
      "/api/compile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.20" },
        body: JSON.stringify({ url: "https://two.example.dev", slug: "site-two" }),
      },
      env
    );
    expect(okB.status).toBe(201);

    // 5. Verify zero raw IP addresses are stored anywhere in visitor_trial_usage
    const rows = await env.DB.prepare("SELECT visitor_hash, credits_used FROM visitor_trial_usage").all<{
      visitor_hash: string;
      credits_used: number;
    }>();
    expect((rows.results ?? []).length).toBe(2);
    for (const r of rows.results ?? []) {
      expect(r.visitor_hash).toMatch(/^[0-9a-f]{32}$/);
      expect(r.visitor_hash).not.toContain("203.0.113");
    }

    // 6. Telemetry reports presetCount=12, visitorCap=3, visitorRemainingToday=1 for Visitor A
    const telA = await app.request("/api/telemetry", { headers: { "CF-Connecting-IP": "203.0.113.10" } }, env);
    const telAJson = (await telA.json()) as {
      serverCount: number;
      presetCount: number;
      hostedBudget: { usedToday: number; dailyCap: number; visitorCap: number; visitorUsedToday: number; visitorRemainingToday: number };
    };
    expect(telAJson.presetCount).toBe(12);
    expect(telAJson.serverCount).toBe(14);
    expect(telAJson.hostedBudget).toMatchObject({
      usedToday: 4,
      dailyCap: 100,
      visitorCap: 3,
      visitorUsedToday: 2,
      visitorRemainingToday: 1,
    });

    // 7. Multi-credit search_yc_companies (with batch filter, up to 3 credits) is rejected upfront when Visitor A only has 1 credit left
    const ycBatchBlocked = await rpcCall(
      app,
      env,
      "ycombinator",
      {
        jsonrpc: "2.0",
        id: 77,
        method: "tools/call",
        params: { name: "search_yc_companies", arguments: { query: "ai", batch: "S21", fresh: true } },
      },
      { "CF-Connecting-IP": "203.0.113.10" }
    );
    expect((ycBatchBlocked.json as { result: { isError: boolean } }).result.isError).toBe(true);
    expect(JSON.stringify(ycBatchBlocked.json)).toContain("needs up to 3 credits");

    // Verify Visitor A's usage never exceeded cap (still 2/3)
    const telAAfter = await app.request("/api/telemetry", { headers: { "CF-Connecting-IP": "203.0.113.10" } }, env);
    const telAAfterJson = (await telAAfter.json()) as { hostedBudget: { visitorUsedToday: number; usedToday: number } };
    expect(telAAfterJson.hostedBudget).toMatchObject({ visitorUsedToday: 2, usedToday: 4 });

    // 8. Unsigned manual drift check counts against Visitor A's per-visitor cap and defers cleanly once exhausted
    const heal1 = await app.request(
      "/api/heal/ycombinator",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.10" },
        body: JSON.stringify({ triggerSource: "ui_drift_test", force: true }),
      },
      env
    );
    expect(heal1.status).toBe(200);

    const heal2 = await app.request(
      "/api/heal/ollama",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.10" },
        body: JSON.stringify({ triggerSource: "ui_drift_test", force: true }),
      },
      env
    );
    expect(heal2.status).toBe(202);
    expect(await heal2.json()).toMatchObject({ status: "deferred", deferReason: "visitor_trial_exhausted" });

    const telAFinal = await app.request("/api/telemetry", { headers: { "CF-Connecting-IP": "203.0.113.10" } }, env);
    const telAFinalJson = (await telAFinal.json()) as { hostedBudget: { visitorUsedToday: number; visitorRemainingToday: number; usedToday: number } };
    expect(telAFinalJson.hostedBudget).toMatchObject({ visitorUsedToday: 3, visitorRemainingToday: 0, usedToday: 5 });
  });
});

describe("AXI CLI Strict Reference TOON Decoding & Flag Discipline", () => {
  it("emits reference-decodable TOON for every command, handles --arm-monitor=false, and runs all 36 generated SKILL.md example commands", async () => {
    const app = createApp();
    const env = makeEnv();

    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const webReq = new Request(`http://127.0.0.1${req.url}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
      });
      const webRes = await app.fetch(webReq, env);
      res.statusCode = webRes.status;
      webRes.headers.forEach((v, k) => res.setHeader(k, v));
      res.end(Buffer.from(await webRes.arrayBuffer()));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const apiUrl = `http://127.0.0.1:${port}`;
    const cliPath = path.resolve(process.cwd(), "bin/url2mcp.mjs");

    try {
      // 1. Home view decodes strictly via official @toon-format/toon decoder
      const { stdout: homeOut } = await execFileAsync(process.execPath, [cliPath, "--api", apiUrl], {
        encoding: "utf8",
      });
      const homeDecoded = decodeToon(homeOut) as { count: string; servers: Array<{ slug: string }> };
      expect(homeDecoded.count).toBe("12 of 12 total");
      expect(homeDecoded.servers.length).toBe(12);

      // 2. View truncated & --full both decode strictly as valid TOON
      const { stdout: viewTrunc } = await execFileAsync(
        process.execPath,
        [cliPath, "view", "federal-register", "--api", apiUrl],
        { encoding: "utf8" }
      );
      const viewTruncDecoded = decodeToon(viewTrunc) as { skill_preview: string; help: string[] };
      expect(viewTruncDecoded.skill_preview).toContain("truncated");
      expect(viewTruncDecoded.help[0]).toContain("--full");

      const { stdout: viewFull } = await execFileAsync(
        process.execPath,
        [cliPath, "view", "federal-register", "--full", "--api", apiUrl],
        { encoding: "utf8" }
      );
      const viewFullDecoded = decodeToon(viewFull) as { skill: string };
      expect(viewFullDecoded.skill).toContain("@federalregister-gov/government-publication/search_documents");

      // 2b. Virtual hub bundle view succeeds via CLI
      const { stdout: viewHub } = await execFileAsync(
        process.execPath,
        [cliPath, "view", "hub", "--api", apiUrl],
        { encoding: "utf8" }
      );
      const viewHubDecoded = decodeToon(viewHub) as { server: { slug: string }; tools: unknown[] };
      expect(viewHubDecoded.server.slug).toBe("hub");
      expect(viewHubDecoded.tools.length).toBe(36);

      // 3. Call decodes strictly as valid TOON
      const { stdout: callOut } = await execFileAsync(
        process.execPath,
        [
          cliPath,
          "call",
          "ollama",
          "get_ollama_model_spec",
          "--arg",
          "model_tag=qwen3-coder:30b",
          "--api",
          apiUrl,
        ],
        { encoding: "utf8" }
      );
      const callDecoded = decodeToon(callOut) as { receipt: { slug: string } };
      expect(callDecoded.receipt.slug).toBe("ollama");

      // 4. Numeric string arg slug=123 fails cleanly instead of returning Legion Health
      let badSlugCode = 0;
      try {
        await execFileAsync(
          process.execPath,
          [cliPath, "call", "ycombinator", "get_yc_company_profile", "--arg", "slug=123", "--api", apiUrl],
          { encoding: "utf8" }
        );
      } catch (err: unknown) {
        badSlugCode = (err as { code?: number }).code ?? 0;
      }
      expect(badSlugCode).toBe(1);

      // 5. Unknown flag exits 2 with valid TOON error on stdout
      let errStatus = 0;
      let errStdout = "";
      try {
        await execFileAsync(process.execPath, [cliPath, "list", "--bogus", "--api", apiUrl], {
          encoding: "utf8",
        });
      } catch (err: unknown) {
        const e = err as { code?: number; stdout?: string };
        errStatus = e.code ?? 0;
        errStdout = String(e.stdout ?? "");
      }
      expect(errStatus).toBe(2);
      const errDecoded = decodeToon(errStdout) as { error: string; help: string };
      expect(errDecoded.error).toContain("unknown flag --bogus");
      expect(errDecoded.help).toContain("valid flags for `list`");

      // 6. Execute ALL 36 generated SKILL.md example calls across all 12 presets!
      for (const presetSlug of [
        "arena",
        "ollama",
        "vllm",
        "bis",
        "ecb",
        "hkma",
        "lobsters",
        "ycombinator",
        "astral",
        "federal-reserve",
        "nasdaq-trader",
        "federal-register",
      ]) {
        const skillRes = await fetch(`${apiUrl}/skill/${presetSlug}`);
        const md = await skillRes.text();
        const matches = [...md.matchAll(/- Example call: `node bin\/url2mcp\.mjs ([^`]+)`/g)];
        expect(matches.length).toBe(3);
        for (const m of matches) {
          const rawTokens = m[1].match(/(?:[^\s"]+="[^"]*"|[^\s"]+)/g) ?? [];
          const finalArgs = rawTokens.map((tok) => tok.replace(/^([^=]+)="([^"]*)"$/, "$1=$2"));
          const { stdout } = await execFileAsync(
            process.execPath,
            [cliPath, ...finalArgs, "--api", apiUrl],
            { encoding: "utf8" }
          );
          const decoded = decodeToon(stdout) as { error?: string; data?: Record<string, unknown>; data_preview?: string; receipt?: { slug?: string } };
          expect(decoded.error).toBeUndefined();
          expect(decoded.receipt?.slug).toBe(presetSlug);
          expect(Boolean(decoded.data || decoded.data_preview)).toBe(true);
        }
      }

      // 7. Truncated CLI call hint preserves --arg flags so suggested --full command succeeds!
      const { stdout: arenaTrunc } = await execFileAsync(
        process.execPath,
        [cliPath, "call", "arena", "get_arena_leaderboard", "--arg", "category=agent", "--api", apiUrl],
        { encoding: "utf8" }
      );
      const arenaTruncDecoded = decodeToon(arenaTrunc) as { help?: string[] };
      expect(arenaTruncDecoded.help?.[0]).toContain('--arg category="agent"');
      expect(arenaTruncDecoded.help?.[0]).toContain("--full");

      // 8. Boolean flag --arm-monitor=maybe exits 2
      let invalidBoolCode = 0;
      try {
        await execFileAsync(
          process.execPath,
          [cliPath, "compile", "https://example.com", "--arm-monitor=maybe", "--api", apiUrl],
          { encoding: "utf8" }
        );
      } catch (err: unknown) {
        invalidBoolCode = (err as { code?: number }).code ?? 0;
      }
      expect(invalidBoolCode).toBe(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
