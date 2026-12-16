import {
  reconcileCreditReservation,
  recordCreditUsage,
  reserveHostedCredits,
  resolveFirecrawlAuth,
  utcDayString,
} from "./compiler";
import {
  FirecrawlClient,
  NASDAQ_HALT_REASON_CODES,
  parseArenaLeaderboardMarkdown,
  parseArenaNewReleasesMarkdown,
  parseAstralCliMarkdown,
  parseEcbFxRates,
  parseFederalRegisterResponse,
  parseLobstersStories,
  parseLobstersThread,
  parseNasdaqTradeHalts,
  parseOllamaModelMarkdown,
  parseOllamaTagsMarkdown,
  parseRssItems,
  parseVllmSupportedModels,
  parseYcCompanyMarkdown,
  parseYcJobsMarkdown,
  type FetchLike,
  type FirecrawlScrapeResult,
} from "./firecrawl";
import { PRESET_MAP } from "./presets";
import {
  detectGatedBoundary,
  isAuthOrRestrictedRoute,
  isSameSiteUrl,
  validatePublicTargetUrl,
} from "./security";
import type { CompiledServer, McpToolDefinition, ToolExecutionPayload, WorkerEnv } from "./types";

const MCP_PROTOCOL_VERSION = "2025-03-26";

export type WaitUntilCtx = { waitUntil(promise: Promise<unknown>): void };

function strArg(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return "";
}

function numArg(
  args: Record<string, unknown>,
  key: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeArgsBySchema(
  rawArgs: Record<string, unknown>,
  tool: McpToolDefinition
): Record<string, unknown> {
  const props = tool.inputSchema.properties;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(rawArgs)) {
    if (val === undefined || val === null) continue;
    const spec = props[key];
    if (spec?.type === "number" && typeof val === "string" && val.trim() !== "") {
      const parsed = Number(val);
      out[key] = Number.isFinite(parsed) ? parsed : val;
    } else if (spec?.type === "boolean" && typeof val === "string") {
      if (val.toLowerCase() === "true") out[key] = true;
      else if (val.toLowerCase() === "false") out[key] = false;
      else out[key] = val;
    } else if (spec?.type === "string" && (typeof val === "number" || typeof val === "boolean")) {
      out[key] = String(val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

export function previewPublicPage(markdown: string) {
  const limit = 4000;
  let start = 0;
  // Some command manuals put thousands of characters of linked navigation
  // before the standard NAME and SYNOPSIS sections. Keep the same output cap.
  if (markdown.length > limit) {
    const manual = /^#{1,6}[ \t]+NAME[ \t]*\r?$[\s\S]{0,1000}?^#{1,6}[ \t]+SYNOPSIS[ \t]*\r?$/im.exec(markdown);
    if (manual) {
      const prefix = markdown.slice(0, Math.min(manual.index, limit));
      if ((prefix.match(/\]\(/g)?.length ?? 0) >= 10) start = manual.index;
    }
  }
  return {
    markdown: markdown.slice(start, start + limit),
    totalChars: markdown.length,
    truncated: markdown.length > limit,
  };
}

function stableArgsKey(args: Record<string, unknown>): string {
  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(args).sort()) {
    if (key === "fresh") continue;
    if (args[key] !== undefined && args[key] !== "") {
      clean[key] = args[key];
    }
  }
  return JSON.stringify(clean);
}

function assertPublicLiveScrape(res: FirecrawlScrapeResult, url: string): void {
  const gated = detectGatedBoundary(res.statusCode, res.markdown);
  if (gated.gated) {
    throw new Error(gated.reason ?? `Gated boundary detected at ${url}.`);
  }
  if (res.statusCode >= 400) {
    throw new Error(`Upstream page ${url} returned HTTP ${res.statusCode}.`);
  }
}

function executePresetSnapshotTool(
  slug: string,
  toolName: string,
  args: Record<string, unknown>
): { data: Record<string, unknown>; sourceUrl: string; alexandriaRef: string | null } | null {
  const bundle = PRESET_MAP.get(slug);
  if (!bundle) return null;
  const snap = bundle.snapshots;

  if (slug === "ycombinator") {
    const companies = snap.companies as Array<Record<string, unknown>>;
    if (toolName === "search_yc_companies") {
      const q = strArg(args, "query").toLowerCase();
      const batch = strArg(args, "batch").toLowerCase();
      const limit = numArg(args, "limit", 5, 1, 20);
      const filtered = companies.filter((c) => {
        const hay = JSON.stringify(c).toLowerCase();
        const matchesQuery = !q || hay.includes(q);
        const matchesBatch = !batch || String(c.batch ?? "").toLowerCase().includes(batch);
        return matchesQuery && matchesBatch;
      });
      return {
        sourceUrl: `https://www.ycombinator.com/companies?q=${encodeURIComponent(q)}`,
        alexandriaRef: null,
        data: {
          query: q,
          batch: batch || null,
          count: Math.min(filtered.length, limit),
          totalMatched: filtered.length,
          companies: filtered.slice(0, limit).map((c) => ({
            slug: c.slug,
            name: c.name,
            tagline: c.tagline,
            batch: c.batch,
            teamSize: c.teamSize,
            location: c.location,
            sourceUrl: c.sourceUrl,
          })),
        },
      };
    }
    if (toolName === "get_yc_company_profile") {
      const companySlug = strArg(args, "slug").toLowerCase();
      if (!companySlug) return null;
      const match = companies.find((c) => String(c.slug).toLowerCase() === companySlug);
      if (!match) return null;
      return {
        sourceUrl: String(match.sourceUrl),
        alexandriaRef: null,
        data: match,
      };
    }
    if (toolName === "list_yc_company_jobs") {
      const companySlug = strArg(args, "slug").toLowerCase();
      if (!companySlug) return null;
      const match = companies.find((c) => String(c.slug).toLowerCase() === companySlug);
      if (!match) return null;
      const jobs = (match.jobs as Array<Record<string, unknown>>) ?? [];
      return {
        sourceUrl: `https://www.ycombinator.com/companies/${companySlug}/jobs`,
        alexandriaRef: null,
        data: {
          company: match.name,
          slug: companySlug,
          openRolesCount: jobs.length,
          jobs,
        },
      };
    }
  }

  if (slug === "ollama") {
    const models = snap.models as Array<Record<string, unknown>>;
    if (toolName === "search_ollama_models") {
      const q = strArg(args, "query").toLowerCase();
      const matched = models.filter((m) => JSON.stringify(m).toLowerCase().includes(q));
      return {
        sourceUrl: `https://ollama.com/library?q=${encodeURIComponent(q)}`,
        alexandriaRef: null,
        data: {
          query: q,
          count: matched.length,
          models: matched.map((m) => ({
            modelTag: m.modelTag,
            parameters: m.parameters,
            quantization: m.quantization,
            size: m.size,
            summary: m.summary,
            runCommand: m.runCommand,
          })),
        },
      };
    }
    if (toolName === "get_ollama_model_spec") {
      const tag = strArg(args, "model_tag").toLowerCase();
      if (!tag) return null;
      const exact = models.find(
        (m) => String(m.modelTag).toLowerCase() === tag || String(m.family).toLowerCase() === tag
      );
      if (!exact) return null;
      return {
        sourceUrl: String(exact.sourceUrl),
        alexandriaRef: null,
        data: exact,
      };
    }
    if (toolName === "list_ollama_quantization_tags") {
      const family = strArg(args, "model").toLowerCase();
      if (!family) return null;
      // Strict family match (never match qwen3 to qwen3-coder via prefix!)
      const match = models.find((m) => {
        const mFamily = String(m.family ?? "").toLowerCase();
        const mBase = String(m.modelTag ?? "").toLowerCase().split(":")[0];
        return mFamily === family || mBase === family;
      });
      if (!match) return null;
      return {
        sourceUrl: `https://ollama.com/library/${family}/tags`,
        alexandriaRef: null,
        data: {
          model: match.family,
          tags: match.tags,
        },
      };
    }
  }

  if (slug === "astral") {
    const uvCommands = snap.uvCommands as Array<{ command: string; description: string; url: string }>;
    const guides = snap.guides as Array<Record<string, string>>;
    if (toolName === "lookup_uv_cli_command") {
      const cmd = strArg(args, "command").toLowerCase().replace(/^uv\s+/, "").replace(/\s+/g, " ");
      if (!cmd) return null;
      const exact = uvCommands.find((c) => c.command.toLowerCase() === `uv ${cmd}`);
      const related = uvCommands.filter(
        (c) => c.command.toLowerCase().includes(cmd) || c.description.toLowerCase().includes(cmd)
      );
      return {
        sourceUrl: exact?.url ?? "https://docs.astral.sh/uv/reference/cli/",
        alexandriaRef: null,
        data: {
          query: cmd,
          exactMatch: exact ?? null,
          matches: related,
          totalIndexedCommands: uvCommands.length,
        },
      };
    }
    if (toolName === "search_astral_docs") {
      const tool = strArg(args, "tool").toLowerCase();
      const q = strArg(args, "query").toLowerCase();
      const matched = guides.filter(
        (g) =>
          (!tool || g.tool === tool) &&
          (!q ||
            g.path.toLowerCase().includes(q) ||
            g.title.toLowerCase().includes(q) ||
            g.summary.toLowerCase().includes(q))
      );
      return {
        sourceUrl: `https://docs.astral.sh/${tool || "uv"}/`,
        alexandriaRef: null,
        data: {
          tool,
          query: q,
          count: matched.length,
          pages: matched,
        },
      };
    }
    if (toolName === "get_astral_guide") {
      const path = strArg(args, "path").replace(/^\/+/, "");
      if (!path) return null;
      const found = guides.find((g) => g.path.toLowerCase() === path.toLowerCase());
      if (!found) return null;
      return {
        sourceUrl: found.url,
        alexandriaRef: null,
        data: found,
      };
    }
  }

  if (slug === "arena") {
    const agentRows = snap.agent as Array<Record<string, unknown>>;
    if (toolName === "get_arena_leaderboard") {
      const category = strArg(args, "category").toLowerCase() || "agent";
      const limit = numArg(args, "limit", 10, 1, 15);
      const rows = (snap[category] as Array<Record<string, unknown>> | undefined) ?? agentRows;
      return {
        sourceUrl:
          category === "agent"
            ? "https://arena.ai/leaderboard"
            : `https://arena.ai/leaderboard/agent/${category === "coding" ? "code" : category}`,
        alexandriaRef: null,
        data: {
          category,
          totalSessions: snap.totalSessions,
          count: Math.min(rows.length, limit),
          leaderboard: rows.slice(0, limit),
        },
      };
    }
    if (toolName === "compare_arena_models") {
      const aQuery = strArg(args, "model_a").toLowerCase();
      const bQuery = strArg(args, "model_b").toLowerCase();
      if (!aQuery || !bQuery) return null;
      const modelA = agentRows.find((r) => String(r.model).toLowerCase().includes(aQuery)) ?? null;
      const modelB = agentRows.find((r) => String(r.model).toLowerCase().includes(bQuery)) ?? null;
      const scoreDelta =
        modelA && modelB ? Number(modelA.indexScore) - Number(modelB.indexScore) : null;
      return {
        sourceUrl: "https://arena.ai/leaderboard",
        alexandriaRef: null,
        data: {
          modelA,
          modelB,
          scoreDelta,
          leader:
            scoreDelta === null ? null : scoreDelta >= 0 ? modelA?.model ?? null : modelB?.model ?? null,
        },
      };
    }
    if (toolName === "list_arena_new_releases") {
      return {
        sourceUrl: "https://arena.ai/leaderboard",
        alexandriaRef: null,
        data: {
          totalSessions: snap.totalSessions,
          newReleases: snap.newReleases,
        },
      };
    }
  }

  if (slug === "federal-register") {
    const docs = snap.documents as Array<Record<string, unknown>>;
    if (toolName === "search_federal_documents") {
      const term = strArg(args, "term").toLowerCase();
      const docType = strArg(args, "type").toUpperCase();
      const perPage = numArg(args, "per_page", 5, 1, 20);
      const matched = docs.filter((d) => {
        const matchesTerm = !term || JSON.stringify(d).toLowerCase().includes(term);
        const matchesType = !docType || String(d.type).toUpperCase() === docType;
        return matchesTerm && matchesType;
      });
      return {
        sourceUrl: "https://www.federalregister.gov/api/v1/documents.json",
        alexandriaRef: "@federalregister-gov/government-publication/search_documents",
        data: {
          term: term || null,
          type: docType || null,
          count: Math.min(matched.length, perPage),
          documents: matched.slice(0, perPage),
        },
      };
    }
    if (toolName === "get_federal_document_detail") {
      const docNum = strArg(args, "document_number");
      if (!docNum) return null;
      const found = docs.find((d) => String(d.documentNumber) === docNum);
      if (!found) return null;
      return {
        sourceUrl: `https://www.federalregister.gov/api/v1/documents/${docNum}.json`,
        alexandriaRef: "@federalregister-gov/government-publication/get_document",
        data: found,
      };
    }
    if (toolName === "list_open_comment_rules") {
      const perPage = numArg(args, "per_page", 5, 1, 20);
      const today = utcDayString();
      const openRules = docs.filter((d) => {
        const closeDate = typeof d.commentCloseDate === "string" ? d.commentCloseDate : null;
        return Boolean(closeDate && closeDate >= today);
      });
      return {
        sourceUrl: "https://www.federalregister.gov/api/v1/documents.json?conditions[type][]=PRORULE&conditions[type][]=NOTICE",
        alexandriaRef: "@federalregister-gov/government-publication/search_documents",
        data: {
          asOf: today,
          count: Math.min(openRules.length, perPage),
          openCommentRules: openRules.slice(0, perPage),
        },
      };
    }
  }

  // 6. vLLM preset
  if (slug === "vllm") {
    const models = (snap.supportedModels as Array<Record<string, unknown>>) ?? [];
    const docs = (snap.docs as Array<Record<string, unknown>>) ?? [];
    if (toolName === "search_vllm_supported_models") {
      const q = strArg(args, "query").toLowerCase();
      const limit = numArg(args, "limit", 8, 1, 25);
      const matches = models.filter(
        (m) => !q || `${m.architecture} ${m.models} ${m.exampleRepo}`.toLowerCase().includes(q)
      );
      return {
        sourceUrl: "https://docs.vllm.ai/en/latest/models/supported_models.html",
        alexandriaRef: null,
        data: { query: q || null, count: Math.min(matches.length, limit), models: matches.slice(0, limit) },
      };
    }
    if (toolName === "search_vllm_docs") {
      const q = strArg(args, "query").toLowerCase();
      const limit = numArg(args, "limit", 8, 1, 20);
      const matches = docs.filter(
        (d) => !q || `${d.path} ${d.title} ${d.summary}`.toLowerCase().includes(q)
      );
      return {
        sourceUrl: "https://docs.vllm.ai/en/latest/",
        alexandriaRef: null,
        data: { query: q || null, count: Math.min(matches.length, limit), pages: matches.slice(0, limit) },
      };
    }
    if (toolName === "get_vllm_guide") {
      const relPath = strArg(args, "path").replace(/^\/+/, "");
      const found = docs.find((d) => String(d.path) === relPath && typeof d.markdown === "string");
      if (!found) return null;
      return {
        sourceUrl: String(found.url),
        alexandriaRef: null,
        data: { ...found, snapshotScope: "cached_excerpt" },
      };
    }
  }

  // 7. BIS preset
  if (slug === "bis") {
    const pressReleases = (snap.pressReleases as Array<Record<string, unknown>>) ?? [];
    const speeches = (snap.speeches as Array<Record<string, unknown>>) ?? [];
    if (toolName === "list_bis_press_releases") {
      const q = strArg(args, "query").toLowerCase();
      const limit = numArg(args, "limit", 5, 1, 20);
      const matches = pressReleases.filter(
        (r) => !q || `${r.title} ${r.category ?? ""} ${r.summary ?? ""}`.toLowerCase().includes(q)
      );
      return {
        sourceUrl: "https://www.bis.org/doclist/all_pressrels.rss",
        alexandriaRef: null,
        data: { query: q || null, count: Math.min(matches.length, limit), releases: matches.slice(0, limit) },
      };
    }
    if (toolName === "list_central_banker_speeches") {
      const q = strArg(args, "query").toLowerCase();
      const limit = numArg(args, "limit", 5, 1, 20);
      const matches = speeches.filter(
        (s) => !q || `${s.title} ${s.summary ?? ""}`.toLowerCase().includes(q)
      );
      return {
        sourceUrl: "https://www.bis.org/doclist/cbspeeches.rss",
        alexandriaRef: null,
        data: { query: q || null, count: Math.min(matches.length, limit), speeches: matches.slice(0, limit) },
      };
    }
    if (toolName === "read_bis_publication") {
      const targetUrl = strArg(args, "url").replace(/\/$/, "");
      const found = [...pressReleases, ...speeches].find(
        (item) => String(item.url).replace(/\/$/, "") === targetUrl && typeof item.markdown === "string"
      );
      if (!found) return null;
      return {
        sourceUrl: String(found.url),
        alexandriaRef: null,
        data: { ...found, snapshotScope: "cached_excerpt" },
      };
    }
  }

  // 8. ECB preset
  if (slug === "ecb") {
    const pressReleases = (snap.pressReleases as Array<Record<string, unknown>>) ?? [];
    const fxRates = (snap.fxRates as Record<string, number>) ?? {};
    if (toolName === "list_ecb_press_releases") {
      const q = strArg(args, "query").toLowerCase();
      const limit = numArg(args, "limit", 5, 1, 20);
      const matches = pressReleases.filter(
        (r) => !q || `${r.title} ${r.category ?? ""} ${r.summary ?? ""}`.toLowerCase().includes(q)
      );
      return {
        sourceUrl: "https://www.ecb.europa.eu/rss/press.html",
        alexandriaRef: null,
        data: { query: q || null, count: Math.min(matches.length, limit), releases: matches.slice(0, limit) },
      };
    }
    if (toolName === "get_ecb_fx_reference_rates") {
      const currencyArg = strArg(args, "currency");
      const wanted = currencyArg
        .split(/[,\s]+/)
        .map((c) => c.trim().toUpperCase())
        .filter((c) => /^[A-Z]{3}$/.test(c));
      const rates: Record<string, number> = {};
      if (wanted.length > 0) {
        for (const code of wanted) {
          if (!Object.hasOwn(fxRates, code)) return null;
          rates[code] = fxRates[code];
        }
      } else {
        Object.assign(rates, fxRates);
      }
      return {
        sourceUrl: "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml",
        alexandriaRef: null,
        data: {
          baseCurrency: "EUR",
          referenceDate: snap.fxReferenceDate ?? "2026-12-14",
          count: Object.keys(rates).length,
          rates,
        },
      };
    }
    if (toolName === "read_ecb_release") {
      const targetUrl = strArg(args, "url").replace(/\/$/, "");
      const found = pressReleases.find(
        (item) => String(item.url).replace(/\/$/, "") === targetUrl && typeof item.markdown === "string"
      );
      if (!found) return null;
      return {
        sourceUrl: String(found.url),
        alexandriaRef: null,
        data: { ...found, snapshotScope: "cached_excerpt" },
      };
    }
  }

  // 9. HKMA preset
  if (slug === "hkma") {
    const pressReleases = (snap.pressReleases as Array<Record<string, unknown>>) ?? [];
    if (toolName === "list_hkma_press_releases") {
      const q = strArg(args, "query").toLowerCase();
      const limit = numArg(args, "limit", 5, 1, 20);
      const matches = pressReleases.filter(
        (r) => !q || `${r.title} ${r.category ?? ""} ${r.summary ?? ""}`.toLowerCase().includes(q)
      );
      return {
        sourceUrl: "https://www.hkma.gov.hk/eng/other-information/rss/rss_press-release.xml",
        alexandriaRef: null,
        data: { query: q || null, count: Math.min(matches.length, limit), releases: matches.slice(0, limit) },
      };
    }
    if (toolName === "list_hkma_circulars_and_speeches") {
      const feed = strArg(args, "feed").toLowerCase() === "insight" ? "insight" : "speeches";
      const limit = numArg(args, "limit", 5, 1, 20);
      const list = (snap[feed] as Array<Record<string, unknown>>) ?? [];
      return {
        sourceUrl: `https://www.hkma.gov.hk/eng/other-information/rss/rss_${feed}.xml`,
        alexandriaRef: null,
        data: { feed, count: Math.min(list.length, limit), items: list.slice(0, limit) },
      };
    }
    if (toolName === "read_hkma_release") {
      const targetUrl = strArg(args, "url").replace(/\/$/, "");
      const found = pressReleases.find(
        (item) => String(item.url).replace(/\/$/, "") === targetUrl && typeof item.markdown === "string"
      );
      if (!found) return null;
      return {
        sourceUrl: String(found.url),
        alexandriaRef: null,
        data: { ...found, snapshotScope: "cached_excerpt" },
      };
    }
  }

  // 10. Lobsters preset
  if (slug === "lobsters") {
    const hottest = (snap.hottest as Array<Record<string, unknown>>) ?? [];
    const newest = (snap.newest as Array<Record<string, unknown>>) ?? [];
    const byTag = (snap.byTag as Record<string, Array<Record<string, unknown>>>) ?? {};
    const threads = (snap.threads as Record<string, Record<string, unknown>>) ?? {};
    if (toolName === "list_lobsters_frontpage") {
      const feed = strArg(args, "feed").toLowerCase() === "newest" ? "newest" : "hottest";
      const list = feed === "newest" ? newest : hottest;
      if (list.length === 0) return null;
      const limit = numArg(args, "limit", 5, 1, 20);
      return {
        sourceUrl: `https://lobste.rs/${feed}.json`,
        alexandriaRef: null,
        data: { feed, count: Math.min(list.length, limit), stories: list.slice(0, limit) },
      };
    }
    if (toolName === "list_lobsters_by_tag") {
      const tag = strArg(args, "tag").toLowerCase() || "ai";
      const limit = numArg(args, "limit", 5, 1, 20);
      const tagged = byTag[tag] ?? hottest.filter((s) => Array.isArray(s.tags) && (s.tags as string[]).includes(tag));
      if (!tagged || tagged.length === 0) return null;
      return {
        sourceUrl: `https://lobste.rs/t/${encodeURIComponent(tag)}.json`,
        alexandriaRef: null,
        data: { tag, count: Math.min(tagged.length, limit), stories: tagged.slice(0, limit) },
      };
    }
    if (toolName === "get_lobsters_story_thread") {
      const shortId = strArg(args, "short_id");
      const found = threads[shortId];
      if (!found) return null;
      return {
        sourceUrl: `https://lobste.rs/s/${shortId}.json`,
        alexandriaRef: null,
        data: found,
      };
    }
  }

  // 11. Federal Reserve preset
  if (slug === "federal-reserve") {
    const releases = (snap.releases as Array<Record<string, unknown>>) ?? [];
    const bodies = (snap.releaseBodies as Record<string, Record<string, unknown>>) ?? {};
    if (toolName === "list_fed_press_releases") {
      const cat = strArg(args, "category").toLowerCase();
      const limit = numArg(args, "limit", 5, 1, 20);
      const matches = releases.filter((r) => !cat || String(r.category ?? "").toLowerCase().includes(cat));
      return {
        sourceUrl: "https://www.federalreserve.gov/feeds/press_all.xml",
        alexandriaRef: null,
        data: { category: cat || null, count: Math.min(matches.length, limit), releases: matches.slice(0, limit) },
      };
    }
    if (toolName === "search_fed_announcements") {
      const q = strArg(args, "query").toLowerCase();
      const limit = numArg(args, "limit", 5, 1, 20);
      const matches = releases.filter(
        (r) => !q || `${r.title} ${r.category ?? ""} ${r.releaseId ?? ""}`.toLowerCase().includes(q)
      );
      return {
        sourceUrl: "https://www.federalreserve.gov/feeds/press_all.xml",
        alexandriaRef: null,
        data: { query: q || null, count: Math.min(matches.length, limit), releases: matches.slice(0, limit) },
      };
    }
    if (toolName === "read_fed_release") {
      const releaseId = strArg(args, "release_id").replace(/\.htm$/i, "");
      const found = bodies[releaseId];
      if (!found) return null;
      return {
        sourceUrl: `https://www.federalreserve.gov/newsevents/pressreleases/${releaseId}.htm`,
        alexandriaRef: null,
        data: found,
      };
    }
  }

  // 12. Nasdaq Trader preset
  if (slug === "nasdaq-trader") {
    const halts = (snap.halts as Array<Record<string, unknown>>) ?? [];
    const feedDateEt = typeof snap.asOfDateEt === "string" ? snap.asOfDateEt : "12/15/2026";
    if (toolName === "list_equity_trade_halts") {
      const market = strArg(args, "market").toLowerCase();
      const activeOnly = args.active_only === true;
      const limit = numArg(args, "limit", 10, 1, 25);
      const matches = halts.filter((h) => {
        if (market && String(h.market ?? "").trim().toLowerCase() !== market) return false;
        if (activeOnly && h.active !== true) return false;
        return true;
      });
      return {
        sourceUrl: "https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts",
        alexandriaRef: null,
        data: {
          asOfUtc: snap.asOfUtc ?? null,
          feedDateEt,
          market: market || null,
          activeOnly,
          count: Math.min(matches.length, limit),
          halts: matches.slice(0, limit),
        },
      };
    }
    if (toolName === "get_ticker_halt_status") {
      const symbol = strArg(args, "symbol").toUpperCase();
      if (!symbol) return null;
      const matches = halts.filter((h) => String(h.symbol ?? "").toUpperCase() === symbol);
      if (matches.length === 0) return null;
      const sameDay = matches.filter((h) => String(h.haltDate ?? "") === feedDateEt);
      return {
        sourceUrl: "https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts",
        alexandriaRef: null,
        data: {
          symbol,
          feedDateEt,
          hasHaltRecordInFeed: true,
          haltedOnFeedDate: sameDay.length > 0,
          currentlyHalted: matches.some((h) => h.active === true),
          records: matches,
        },
      };
    }
    if (toolName === "explain_halt_reason_code") {
      const code = strArg(args, "code").toUpperCase();
      if (!code || !Object.hasOwn(NASDAQ_HALT_REASON_CODES, code)) return null;
      const matchingHalts = halts.filter((h) => String(h.reasonCode ?? "").toUpperCase() === code);
      return {
        sourceUrl: "https://www.nasdaqtrader.com/Trader.aspx?id=TradeHalts",
        alexandriaRef: null,
        data: {
          code,
          description: NASDAQ_HALT_REASON_CODES[code],
          feedDateEt,
          matchingHaltsInFeed: matchingHalts,
        },
      };
    }
  }

  return null;
}

async function executeLiveToolViaFirecrawl(params: {
  server: CompiledServer;
  toolName: string;
  args: Record<string, unknown>;
  apiKey: string;
  forceFresh: boolean;
  usedByok: boolean;
  onCredits: (credits: number) => void;
  fetchFn?: FetchLike;
}): Promise<{
  data: Record<string, unknown>;
  sourceUrl: string;
  scrapeId: string | null;
  creditsUsed: number;
  alexandriaRef: string | null;
}> {
  const client = new FirecrawlClient(params.apiKey, params.fetchFn);
  const { server, toolName, args, forceFresh, usedByok, onCredits } = params;
  const maxAge = forceFresh ? 0 : undefined;
  const maxPdfPages = usedByok ? undefined : 1;

  // 1. Y Combinator preset
  if (server.slug === "ycombinator") {
    if (toolName === "search_yc_companies") {
      const q = strArg(args, "query");
      const batch = strArg(args, "batch");
      const limit = numArg(args, "limit", 5, 1, 20);
      const mapRes = await client.mapSite("https://www.ycombinator.com/companies", {
        search: q || batch || undefined,
        limit: Math.min(30, limit * 3),
        ignoreCache: forceFresh,
      });
      let credits = mapRes.creditsUsed;
      onCredits(mapRes.creditsUsed);

      const candidates = mapRes.links.filter(
        (l) =>
          isSameSiteUrl(l.url, "www.ycombinator.com") &&
          /\/companies\/[a-z0-9-]+$/i.test(new URL(l.url).pathname) &&
          !isAuthOrRestrictedRoute(l.url)
      );

      const batchLower = batch.toLowerCase();
      let matched = candidates.filter((l) => {
        if (!batchLower) return true;
        const hay = `${l.title ?? ""} ${l.description ?? ""} ${l.url}`.toLowerCase();
        return hay.includes(batchLower);
      });

      // Real YC company map titles omit batch strings; verify top 2 candidate profiles when batch filter matched 0 by title.
      if (batchLower && matched.length === 0 && candidates.length > 0) {
        const verifiedByProfile: Array<{ url: string; title?: string; description?: string; batch?: string | null }> = [];
        for (const cand of candidates.slice(0, 2)) {
          try {
            const profRes = await client.scrapePage(cand.url, {
              formats: ["markdown"],
              onlyMainContent: true,
              maxAge,
              maxPdfPages,
            });
            credits += profRes.creditsUsed;
            onCredits(profRes.creditsUsed);
            if (profRes.statusCode < 400 && !detectGatedBoundary(profRes.statusCode, profRes.markdown).gated) {
              const parsed = parseYcCompanyMarkdown(profRes.markdown, cand.url);
              const actualBatch = String(parsed.batch ?? "").toLowerCase();
              if (actualBatch.includes(batchLower)) {
                verifiedByProfile.push({ ...cand, batch: String(parsed.batch ?? "") });
              }
            }
          } catch {
            // Skip failed individual profile probe
          }
        }
        matched = verifiedByProfile;
      }

      const finalCompanies = matched.slice(0, limit);
      return {
        data: { query: q, batch: batch || null, count: finalCompanies.length, companies: finalCompanies },
        sourceUrl: `https://www.ycombinator.com/companies?q=${encodeURIComponent(q)}`,
        scrapeId: null,
        creditsUsed: credits,
        alexandriaRef: null,
      };
    }

    if (toolName === "get_yc_company_profile" || toolName === "list_yc_company_jobs") {
      const companySlug = strArg(args, "slug").replace(/[^a-z0-9-]/gi, "");
      if (!companySlug) throw new Error("Valid YC company slug is required.");
      const target =
        toolName === "list_yc_company_jobs"
          ? `https://www.ycombinator.com/companies/${companySlug}/jobs`
          : `https://www.ycombinator.com/companies/${companySlug}`;
      const res = await client.scrapePage(target, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const data =
        toolName === "list_yc_company_jobs"
          ? { slug: companySlug, jobs: parseYcJobsMarkdown(res.markdown) }
          : parseYcCompanyMarkdown(res.markdown, target);
      return { data, sourceUrl: target, scrapeId: res.scrapeId, creditsUsed: res.creditsUsed, alexandriaRef: null };
    }
  }

  // 2. Ollama preset
  if (server.slug === "ollama") {
    if (toolName === "search_ollama_models") {
      const q = strArg(args, "query");
      const mapRes = await client.mapSite("https://ollama.com/library", {
        search: q || undefined,
        limit: 20,
        ignoreCache: forceFresh,
      });
      onCredits(mapRes.creditsUsed);
      const links = mapRes.links.filter(
        (l) => isSameSiteUrl(l.url, "ollama.com") && l.url.includes("/library/") && !isAuthOrRestrictedRoute(l.url)
      );
      return {
        data: { query: q, count: links.length, models: links },
        sourceUrl: `https://ollama.com/library?q=${encodeURIComponent(q)}`,
        scrapeId: null,
        creditsUsed: mapRes.creditsUsed,
        alexandriaRef: null,
      };
    }

    if (toolName === "get_ollama_model_spec") {
      const tag = strArg(args, "model_tag").replace(/[^a-z0-9._:-]/gi, "");
      if (!tag) throw new Error("Valid Ollama model_tag is required.");
      const target = `https://ollama.com/library/${tag}`;
      const res = await client.scrapePage(target, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      return {
        data: parseOllamaModelMarkdown(res.markdown, tag),
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }

    if (toolName === "list_ollama_quantization_tags") {
      const model = strArg(args, "model").replace(/[^a-z0-9._-]/gi, "");
      if (!model) throw new Error("Valid Ollama model family name is required.");
      const target = `https://ollama.com/library/${model}/tags`;
      const res = await client.scrapePage(target, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      return {
        data: parseOllamaTagsMarkdown(res.markdown, model),
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
  }

  // 3. Astral preset
  if (server.slug === "astral") {
    if (toolName === "lookup_uv_cli_command") {
      const cmd = strArg(args, "command");
      const target = "https://docs.astral.sh/uv/reference/cli/";
      const res = await client.scrapePage(target, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      return {
        data: parseAstralCliMarkdown(res.markdown, cmd),
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }

    if (toolName === "search_astral_docs") {
      const tool = strArg(args, "tool").toLowerCase();
      if (!["uv", "ruff", "ty"].includes(tool)) {
        throw new Error('Argument "tool" must be one of: uv, ruff, ty.');
      }
      const query = strArg(args, "query");
      const base = `https://docs.astral.sh/${tool}/`;
      const mapRes = await client.mapSite(base, {
        search: query || undefined,
        limit: 20,
        ignoreCache: forceFresh,
      });
      onCredits(mapRes.creditsUsed);
      const qLower = query.toLowerCase();
      const pages = mapRes.links
        .filter((l) => l.url.startsWith(base) && !isAuthOrRestrictedRoute(l.url))
        .filter((l) => !qLower || `${l.url} ${l.title ?? ""} ${l.description ?? ""}`.toLowerCase().includes(qLower));
      return {
        data: { tool, query, count: pages.length, pages },
        sourceUrl: base,
        scrapeId: null,
        creditsUsed: mapRes.creditsUsed,
        alexandriaRef: null,
      };
    }

    if (toolName === "get_astral_guide") {
      const relPath = strArg(args, "path").replace(/^\/+/, "");
      if (!relPath || relPath.includes("..") || !/^[a-z0-9/_-]+$/i.test(relPath)) {
        throw new Error('Argument "path" must be a safe relative path under docs.astral.sh.');
      }
      const target = `https://docs.astral.sh/${relPath}`;
      const res = await client.scrapePage(target, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      return {
        data: {
          path: relPath,
          title: res.title,
          url: target,
          markdown: res.markdown.slice(0, 4000),
          totalChars: res.markdown.length,
          truncated: res.markdown.length > 4000,
        },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
  }

  // 4. Arena preset
  if (server.slug === "arena") {
    if (toolName === "get_arena_leaderboard") {
      const category = strArg(args, "category").toLowerCase() || "agent";
      const limit = numArg(args, "limit", 10, 1, 15);
      const categoryPaths: Record<string, string> = {
        agent: "https://arena.ai/leaderboard",
        coding: "https://arena.ai/leaderboard/agent/code",
        work: "https://arena.ai/leaderboard/agent/work",
        alignment: "https://arena.ai/leaderboard/agent/alignment",
      };
      const target = categoryPaths[category];
      if (!target) {
        throw new Error('Argument "category" must be one of: agent, coding, work, alignment.');
      }
      const res = await client.scrapePage(target, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const parsed = parseArenaLeaderboardMarkdown(res.markdown, category);
      const rows = (parsed.leaderboard as Array<Record<string, unknown>>).slice(0, limit);
      return {
        data: { ...parsed, count: rows.length, leaderboard: rows },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }

    if (toolName === "compare_arena_models") {
      const aQuery = strArg(args, "model_a").toLowerCase();
      const bQuery = strArg(args, "model_b").toLowerCase();
      const target = "https://arena.ai/leaderboard";
      const res = await client.scrapePage(target, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const parsed = parseArenaLeaderboardMarkdown(res.markdown, "agent");
      const rows = parsed.leaderboard as Array<{ model: string; indexScore: number }>;
      const modelA = rows.find((r) => r.model.toLowerCase().includes(aQuery)) ?? null;
      const modelB = rows.find((r) => r.model.toLowerCase().includes(bQuery)) ?? null;
      const scoreDelta = modelA && modelB ? modelA.indexScore - modelB.indexScore : null;
      return {
        data: {
          modelA,
          modelB,
          scoreDelta,
          leader: scoreDelta === null ? null : scoreDelta >= 0 ? modelA?.model ?? null : modelB?.model ?? null,
        },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }

    if (toolName === "list_arena_new_releases") {
      const target = "https://arena.ai/leaderboard";
      const res = await client.scrapePage(target, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      return {
        data: parseArenaNewReleasesMarkdown(res.markdown),
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
  }

  // 5. Federal Register preset
  if (server.slug === "federal-register") {
    if (toolName === "get_federal_document_detail") {
      const docNum = strArg(args, "document_number").replace(/[^a-z0-9-]/gi, "");
      if (!docNum) throw new Error("Valid document_number is required.");
      const target = `https://www.federalregister.gov/api/v1/documents/${encodeURIComponent(docNum)}.json`;
      const res = await client.scrapePage(target, { formats: ["markdown"], domainTools: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      return {
        data: parseFederalRegisterResponse(res.markdown),
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: "@federalregister-gov/government-publication/get_document",
      };
    }

    if (toolName === "list_open_comment_rules") {
      const perPage = numArg(args, "per_page", 5, 1, 20);
      const today = utcDayString();
      const target = `https://www.federalregister.gov/api/v1/documents.json?conditions[type][]=PRORULE&conditions[type][]=NOTICE&conditions[comment_date][gte]=${today}&per_page=${perPage}`;
      const res = await client.scrapePage(target, { formats: ["markdown"], domainTools: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const parsed = parseFederalRegisterResponse(res.markdown);
      const docs = Array.isArray(parsed.documents)
        ? (parsed.documents as Array<Record<string, unknown>>)
            .filter((d) => {
              const t = String(d.type ?? "").toLowerCase();
              const closeDate = typeof d.commentCloseDate === "string" ? d.commentCloseDate : null;
              const isEligibleType = t.includes("proposed") || t === "prorule" || t === "notice";
              const isOpen = !closeDate || closeDate >= today;
              return isEligibleType && isOpen;
            })
            .slice(0, perPage)
        : [];
      return {
        data: { asOf: today, count: docs.length, openCommentRules: docs },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: "@federalregister-gov/government-publication/search_documents",
      };
    }

    if (toolName === "search_federal_documents") {
      const term = strArg(args, "term");
      const docType = strArg(args, "type").toUpperCase();
      const perPage = numArg(args, "per_page", 5, 1, 20);
      const qs = new URLSearchParams({ per_page: String(perPage) });
      if (term) qs.set("conditions[term]", term);
      if (docType) qs.append("conditions[type][]", docType);
      const target = `https://www.federalregister.gov/api/v1/documents.json?${qs.toString()}`;
      const res = await client.scrapePage(target, { formats: ["markdown"], domainTools: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const parsed = parseFederalRegisterResponse(res.markdown);
      const typeMap: Record<string, string> = {
        RULE: "rule",
        PRORULE: "proposed rule",
        NOTICE: "notice",
        PRESDOCU: "presidential document",
      };
      const expectedType = docType ? typeMap[docType] ?? docType.toLowerCase() : null;
      const docs = Array.isArray(parsed.documents)
        ? (parsed.documents as Array<Record<string, unknown>>)
            .filter((d) => {
              if (!expectedType) return true;
              const actual = String(d.type ?? "").toLowerCase();
              return actual === expectedType || actual === docType.toLowerCase();
            })
            .slice(0, perPage)
        : [];
      return {
        data: { term: term || null, type: docType || null, count: docs.length, documents: docs },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: "@federalregister-gov/government-publication/search_documents",
      };
    }
  }

  // 6. vLLM preset
  if (server.slug === "vllm") {
    if (toolName === "search_vllm_supported_models") {
      const q = strArg(args, "query");
      const limit = numArg(args, "limit", 8, 1, 25);
      const target = "https://docs.vllm.ai/en/latest/models/supported_models.html";
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const models = parseVllmSupportedModels(res.rawHtml || res.markdown, q, limit);
      return {
        data: { query: q || null, count: models.length, models },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
    if (toolName === "search_vllm_docs") {
      const q = strArg(args, "query");
      const limit = numArg(args, "limit", 8, 1, 20);
      const target = "https://docs.vllm.ai/en/latest/";
      const mapRes = await client.mapSite(target, {
        search: q || undefined,
        limit: 20,
        ignoreCache: forceFresh,
      });
      onCredits(mapRes.creditsUsed);
      const qLower = q.toLowerCase();
      const pages = mapRes.links
        .filter((l) => isSameSiteUrl(l.url, "docs.vllm.ai") && !isAuthOrRestrictedRoute(l.url))
        .filter((l) => !qLower || `${l.url} ${l.title ?? ""} ${l.description ?? ""}`.toLowerCase().includes(qLower))
        .slice(0, limit);
      return {
        data: { query: q || null, count: pages.length, pages },
        sourceUrl: target,
        scrapeId: null,
        creditsUsed: mapRes.creditsUsed,
        alexandriaRef: null,
      };
    }
    if (toolName === "get_vllm_guide") {
      const relPath = strArg(args, "path").replace(/^\/+/, "");
      if (!relPath || relPath.includes("..") || !/^[a-z0-9/._-]+$/i.test(relPath)) {
        throw new Error('Argument "path" must be a safe relative path under docs.vllm.ai.');
      }
      const target = `https://docs.vllm.ai/${relPath}`;
      const res = await client.scrapePage(target, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      return {
        data: {
          path: relPath,
          title: res.title,
          url: target,
          markdown: res.markdown.slice(0, 4000),
          totalChars: res.markdown.length,
          truncated: res.markdown.length > 4000,
        },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
  }

  // 7. BIS preset
  if (server.slug === "bis") {
    if (toolName === "list_bis_press_releases" || toolName === "list_central_banker_speeches") {
      const q = strArg(args, "query");
      const limit = numArg(args, "limit", 5, 1, 20);
      const isSpeeches = toolName === "list_central_banker_speeches";
      const target = isSpeeches
        ? "https://www.bis.org/doclist/cbspeeches.rss"
        : "https://www.bis.org/doclist/all_pressrels.rss";
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const items = parseRssItems(res.rawHtml || res.markdown, q, limit);
      return {
        data: isSpeeches
          ? { query: q || null, count: items.length, speeches: items }
          : { query: q || null, count: items.length, releases: items },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
    if (toolName === "read_bis_publication") {
      const checked = validatePublicTargetUrl(strArg(args, "url"));
      if (!checked.ok || !isSameSiteUrl(checked.normalizedUrl, "www.bis.org") || isAuthOrRestrictedRoute(checked.normalizedUrl)) {
        throw new Error("Argument \"url\" must be a public non-auth https://www.bis.org/... page.");
      }
      const res = await client.scrapePage(checked.normalizedUrl, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, checked.normalizedUrl);
      return {
        data: {
          url: checked.normalizedUrl,
          title: res.title,
          markdown: res.markdown.slice(0, 4000),
          totalChars: res.markdown.length,
          truncated: res.markdown.length > 4000,
        },
        sourceUrl: checked.normalizedUrl,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
  }

  // 8. ECB preset
  if (server.slug === "ecb") {
    if (toolName === "list_ecb_press_releases") {
      const q = strArg(args, "query");
      const limit = numArg(args, "limit", 5, 1, 20);
      const target = "https://www.ecb.europa.eu/rss/press.html";
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const releases = parseRssItems(res.rawHtml || res.markdown, q, limit);
      return {
        data: { query: q || null, count: releases.length, releases },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
    if (toolName === "get_ecb_fx_reference_rates") {
      const currency = strArg(args, "currency");
      const target = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const parsed = parseEcbFxRates(res.rawHtml || res.markdown, currency);
      return {
        data: parsed,
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
    if (toolName === "read_ecb_release") {
      const checked = validatePublicTargetUrl(strArg(args, "url"));
      if (!checked.ok || !isSameSiteUrl(checked.normalizedUrl, "www.ecb.europa.eu") || isAuthOrRestrictedRoute(checked.normalizedUrl)) {
        throw new Error("Argument \"url\" must be a public non-auth https://www.ecb.europa.eu/... page.");
      }
      const res = await client.scrapePage(checked.normalizedUrl, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, checked.normalizedUrl);
      return {
        data: {
          url: checked.normalizedUrl,
          title: res.title,
          markdown: res.markdown.slice(0, 4000),
          totalChars: res.markdown.length,
          truncated: res.markdown.length > 4000,
        },
        sourceUrl: checked.normalizedUrl,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
  }

  // 9. HKMA preset
  if (server.slug === "hkma") {
    if (toolName === "list_hkma_press_releases") {
      const q = strArg(args, "query");
      const limit = numArg(args, "limit", 5, 1, 20);
      const target = "https://www.hkma.gov.hk/eng/other-information/rss/rss_press-release.xml";
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const releases = parseRssItems(res.rawHtml || res.markdown, q, limit);
      return {
        data: { query: q || null, count: releases.length, releases },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
    if (toolName === "list_hkma_circulars_and_speeches") {
      const feed = strArg(args, "feed").toLowerCase() === "insight" ? "insight" : "speeches";
      const limit = numArg(args, "limit", 5, 1, 20);
      const target = `https://www.hkma.gov.hk/eng/other-information/rss/rss_${feed}.xml`;
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const items = parseRssItems(res.rawHtml || res.markdown, "", limit);
      return {
        data: { feed, count: items.length, items },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
    if (toolName === "read_hkma_release") {
      const checked = validatePublicTargetUrl(strArg(args, "url"));
      if (!checked.ok || !isSameSiteUrl(checked.normalizedUrl, "www.hkma.gov.hk") || isAuthOrRestrictedRoute(checked.normalizedUrl)) {
        throw new Error("Argument \"url\" must be a public non-auth https://www.hkma.gov.hk/... page.");
      }
      const res = await client.scrapePage(checked.normalizedUrl, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, checked.normalizedUrl);
      return {
        data: {
          url: checked.normalizedUrl,
          title: res.title,
          markdown: res.markdown.slice(0, 4000),
          totalChars: res.markdown.length,
          truncated: res.markdown.length > 4000,
        },
        sourceUrl: checked.normalizedUrl,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
  }

  // 10. Lobsters preset
  if (server.slug === "lobsters") {
    if (toolName === "list_lobsters_frontpage") {
      const feed = strArg(args, "feed").toLowerCase() === "newest" ? "newest" : "hottest";
      const limit = numArg(args, "limit", 5, 1, 20);
      const target = `https://lobste.rs/${feed}.json`;
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const stories = parseLobstersStories(res.rawHtml || res.markdown, limit);
      return {
        data: { feed, count: stories.length, stories },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
    if (toolName === "list_lobsters_by_tag") {
      const tag = strArg(args, "tag").toLowerCase().replace(/[^a-z0-9_-]/g, "");
      if (!tag) throw new Error('Valid Lobsters "tag" is required.');
      const limit = numArg(args, "limit", 5, 1, 20);
      const target = `https://lobste.rs/t/${encodeURIComponent(tag)}.json`;
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const stories = parseLobstersStories(res.rawHtml || res.markdown, limit);
      return {
        data: { tag, count: stories.length, stories },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
    if (toolName === "get_lobsters_story_thread") {
      const shortId = strArg(args, "short_id").replace(/[^a-z0-9]/gi, "");
      if (!shortId) throw new Error('Valid Lobsters "short_id" is required.');
      const target = `https://lobste.rs/s/${encodeURIComponent(shortId)}.json`;
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      return {
        data: parseLobstersThread(res.rawHtml || res.markdown),
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
  }

  // 11. Federal Reserve preset
  if (server.slug === "federal-reserve") {
    if (toolName === "list_fed_press_releases" || toolName === "search_fed_announcements") {
      const filterText = toolName === "list_fed_press_releases" ? strArg(args, "category") : strArg(args, "query");
      const limit = numArg(args, "limit", 5, 1, 20);
      const target = "https://www.federalreserve.gov/feeds/press_all.xml";
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const rawXml = res.rawHtml || res.markdown;
      const releases =
        toolName === "list_fed_press_releases"
          ? parseRssItems(rawXml, "", 200)
              .filter((item) => {
                const catLower = filterText.trim().toLowerCase();
                return !catLower || (item.category ?? "").toLowerCase().includes(catLower);
              })
              .slice(0, limit)
          : parseRssItems(rawXml, filterText, limit);
      return {
        data:
          toolName === "list_fed_press_releases"
            ? { category: filterText || null, count: releases.length, releases }
            : { query: filterText || null, count: releases.length, releases },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
    if (toolName === "read_fed_release") {
      const releaseId = strArg(args, "release_id").replace(/\.htm$/i, "").replace(/[^a-z0-9_-]/gi, "");
      if (!releaseId) throw new Error('Valid "release_id" is required (e.g. monetary20261209a).');
      const target = `https://www.federalreserve.gov/newsevents/pressreleases/${releaseId}.htm`;
      const res = await client.scrapePage(target, { formats: ["markdown"], onlyMainContent: true, maxAge, maxPdfPages });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      return {
        data: {
          releaseId,
          url: target,
          title: res.title,
          markdown: res.markdown.slice(0, 4000),
          totalChars: res.markdown.length,
          truncated: res.markdown.length > 4000,
        },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
  }

  // 12. Nasdaq Trader preset
  if (server.slug === "nasdaq-trader") {
    const target = "https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts";
    if (toolName === "list_equity_trade_halts") {
      const market = strArg(args, "market");
      const activeOnly = args.active_only === true;
      const limit = numArg(args, "limit", 10, 1, 25);
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const halts = parseNasdaqTradeHalts(res.rawHtml || res.markdown, market, activeOnly, limit);
      return {
        data: { market: market || null, activeOnly, count: halts.length, halts },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
    if (toolName === "get_ticker_halt_status") {
      const symbol = strArg(args, "symbol").toUpperCase().replace(/[^A-Z0-9.-]/g, "");
      if (!symbol) throw new Error('Valid equity ticker "symbol" is required.');
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const rawXml = res.rawHtml || res.markdown;
      const allHalts = parseNasdaqTradeHalts(rawXml, "", false);
      const matches = allHalts.filter((h) => h.symbol.toUpperCase() === symbol);
      const pubDateMatch = rawXml.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1]?.trim() ?? "";
      const parsedPubMs = pubDateMatch ? Date.parse(pubDateMatch) : Number.NaN;
      const feedDateEt = Number.isNaN(parsedPubMs)
        ? null
        : new Intl.DateTimeFormat("en-US", {
            timeZone: "America/New_York",
            month: "2-digit",
            day: "2-digit",
            year: "numeric",
          }).format(new Date(parsedPubMs));
      const sameDay = feedDateEt ? matches.filter((h) => h.haltDate === feedDateEt) : [];
      return {
        data: {
          symbol,
          feedDateEt,
          hasHaltRecordInFeed: matches.length > 0,
          haltedOnFeedDate: feedDateEt ? sameDay.length > 0 : null,
          currentlyHalted: matches.some((h) => h.active === true),
          records: matches,
        },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
    if (toolName === "explain_halt_reason_code") {
      const code = strArg(args, "code").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (!code) throw new Error('Valid halt reason "code" is required.');
      const res = await client.scrapePage(target, {
        formats: ["rawHtml", "markdown"],
        onlyMainContent: false,
        maxAge,
        maxPdfPages,
      });
      onCredits(res.creditsUsed);
      assertPublicLiveScrape(res, target);
      const rawXml = res.rawHtml || res.markdown;
      const allHalts = parseNasdaqTradeHalts(rawXml, "", false);
      const matches = allHalts.filter((h) => h.reasonCode.toUpperCase() === code);
      return {
        data: {
          code,
          description: NASDAQ_HALT_REASON_CODES[code] ?? "Exchange-reported equity trading halt",
          matchingHaltsInFeed: matches,
        },
        sourceUrl: target,
        scrapeId: res.scrapeId,
        creditsUsed: res.creditsUsed,
        alexandriaRef: null,
      };
    }
  }

  // Generic compiled custom-site tools
  if (toolName.startsWith("read_") && toolName.endsWith("_page")) {
    const requestedUrl = strArg(args, "url") || server.targetUrl;
    const checked = validatePublicTargetUrl(requestedUrl);
    if (
      !checked.ok ||
      !isSameSiteUrl(checked.normalizedUrl, server.domain) ||
      isAuthOrRestrictedRoute(checked.normalizedUrl)
    ) {
      throw new Error(`Requested URL must be a public non-auth https:// page under ${server.domain}.`);
    }
    const res = await client.scrapePage(checked.normalizedUrl, {
      formats: ["markdown"],
      onlyMainContent: true,
      maxAge,
      maxPdfPages,
    });
    onCredits(res.creditsUsed);
    assertPublicLiveScrape(res, checked.normalizedUrl);
    return {
      data: {
        url: checked.normalizedUrl,
        title: res.title,
        ...previewPublicPage(res.markdown),
      },
      sourceUrl: checked.normalizedUrl,
      scrapeId: res.scrapeId,
      creditsUsed: res.creditsUsed,
      alexandriaRef: res.alexandriaTools[0]?.skillRef ?? null,
    };
  }

  const query = strArg(args, "query");
  const limit = numArg(args, "limit", 15, 1, 30);
  const mapRes = await client.mapSite(server.targetUrl, {
    search: query || undefined,
    limit,
    ignoreCache: forceFresh,
  });
  onCredits(mapRes.creditsUsed);
  const safeLinks = mapRes.links
    .filter((link) => isSameSiteUrl(link.url, server.domain) && !isAuthOrRestrictedRoute(link.url))
    .slice(0, limit);
  return {
    data: {
      domain: server.domain,
      query: query || null,
      count: safeLinks.length,
      links: safeLinks,
    },
    sourceUrl: server.targetUrl,
    scrapeId: null,
    creditsUsed: mapRes.creditsUsed,
    alexandriaRef: server.alexandriaTools[0]?.skillRef ?? null,
  };
}

export async function executeToolCall(params: {
  server: CompiledServer;
  toolName: string;
  args: Record<string, unknown>;
  env: WorkerEnv;
  headers: Headers;
  db: D1Database;
  ctx?: WaitUntilCtx;
  fetchFn?: FetchLike;
}): Promise<ToolExecutionPayload> {
  const tool = params.server.tools.find((t) => t.name === params.toolName);
  if (!tool) {
    throw new Error(`Unknown tool "${params.toolName}" on MCP server "${params.server.slug}".`);
  }

  const normalizedArgs = normalizeArgsBySchema(params.args, tool);

  for (const reqField of tool.inputSchema.required ?? []) {
    const val = normalizedArgs[reqField];
    if (val === undefined || val === null || (typeof val === "string" && val.trim() === "")) {
      throw new Error(`Missing required argument "${reqField}" for tool "${params.toolName}".`);
    }
  }

  const forceFresh = normalizedArgs.fresh === true;
  const estimatedToolCredits =
    params.server.slug === "ycombinator" &&
    params.toolName === "search_yc_companies" &&
    Boolean(strArg(normalizedArgs, "batch"))
      ? 3
      : 1;
  const auth = await resolveFirecrawlAuth(
    params.env,
    params.headers,
    params.db,
    estimatedToolCredits
  );

  if (auth.invalidCallerKey) {
    throw new Error(
      "Explicitly supplied Firecrawl API key is too short or malformed (minimum 8 characters); refusing to fall back to hosted billing."
    );
  }

  if (forceFresh && !auth.apiKey) {
    throw new Error(
      auth.visitorLimitReached
        ? `Free daily trial limit reached (${auth.visitorUsedToday}/${auth.visitorCap} credits today; this call needs up to ${estimatedToolCredits} credits). Supply X-Firecrawl-Api-Key header for additional live fetches.`
        : auth.budgetPaused
          ? `fresh=true denied: daily hosted Firecrawl budget (${auth.hostedUsedToday}/${auth.hostedCap} credits) cannot cover up to ${estimatedToolCredits} credits. Supply X-Firecrawl-Api-Key header.`
          : "fresh=true requires a live Firecrawl API key (pass X-Firecrawl-Api-Key header or configure FIRECRAWL_API_KEY)."
    );
  }

  const snapshotResult = !forceFresh
    ? executePresetSnapshotTool(params.server.slug, params.toolName, normalizedArgs)
    : null;

  const cacheKey = `${params.server.slug}:${params.toolName}:${stableArgsKey(normalizedArgs)}`;
  const cachedExact = !forceFresh
    ? await params.db
        .prepare("SELECT result_json, scrape_id, cached_at FROM tool_cache WHERE cache_key = ?")
        .bind(cacheKey)
        .first<{ result_json: string; scrape_id: string | null; cached_at: string }>()
    : null;

  const shouldCallLive = Boolean(auth.apiKey && (forceFresh || (!snapshotResult && !cachedExact)));

  if (shouldCallLive && auth.apiKey) {
    let reservationId: string | null = null;
    if (!auth.usedByok) {
      const resv = await reserveHostedCredits(params.db, {
        dayUtc: auth.dayUtc,
        dailyCap: auth.hostedCap,
        estimatedCredits: estimatedToolCredits,
        triggerSource: "tool_call",
        slug: params.server.slug,
        endpoint: tool.mode === "map" ? "/v2/map" : "/v2/scrape",
        visitorHash: auth.visitorHash,
        visitorCap: auth.visitorCap,
      });
      if (!resv.reserved) {
        throw new Error(
          resv.reason === "visitor_cap"
            ? `Free daily trial limit (${auth.visitorCap} credits/day per visitor) reached. Supply X-Firecrawl-Api-Key header.`
            : "Daily hosted Firecrawl budget reached. Supply X-Firecrawl-Api-Key header."
        );
      }
      reservationId = resv.reservationId;
    }

    let creditsCharged = 0;
    try {
      const live = await executeLiveToolViaFirecrawl({
        server: params.server,
        toolName: params.toolName,
        args: normalizedArgs,
        apiKey: auth.apiKey,
        forceFresh,
        usedByok: auth.usedByok,
        onCredits: (c) => {
          creditsCharged += c;
        },
        fetchFn: params.fetchFn,
      });

      const nowIso = new Date().toISOString();
      const cacheWrite = params.db
        .prepare(
          `INSERT OR REPLACE INTO tool_cache (
            cache_key, slug, tool_name, args_json, result_json, scrape_id, execution_mode, credits_used, cached_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'live_firecrawl', ?, ?)`
        )
        .bind(
          cacheKey,
          params.server.slug,
          params.toolName,
          stableArgsKey(normalizedArgs),
          JSON.stringify(live.data),
          live.scrapeId,
          live.creditsUsed,
          nowIso
        )
        .run();

      if (params.ctx) {
        params.ctx.waitUntil(cacheWrite);
      } else {
        await cacheWrite;
      }

      return {
        ok: true,
        data: live.data,
        receipt: {
          slug: params.server.slug,
          tool: params.toolName,
          executionMode: "live_firecrawl",
          creditsUsed: live.creditsUsed,
          scrapeId: live.scrapeId,
          sourceUrl: live.sourceUrl,
          fetchedAt: nowIso,
          alexandriaRef: live.alexandriaRef,
        },
      };
    } finally {
      if (auth.usedByok) {
        if (creditsCharged > 0) {
          await recordCreditUsage(params.db, {
            triggerSource: "tool_call",
            slug: params.server.slug,
            endpoint: tool.mode === "map" ? "/v2/map" : "/v2/scrape",
            creditsUsed: creditsCharged,
            usedByok: true,
          });
        }
      } else {
        await reconcileCreditReservation(params.db, reservationId, creditsCharged);
      }
    }
  }

  if (snapshotResult) {
    return {
      ok: true,
      data: snapshotResult.data,
      receipt: {
        slug: params.server.slug,
        tool: params.toolName,
        executionMode: "verified_snapshot_cache",
        creditsUsed: 0,
        scrapeId: params.server.verificationReceipt.scrapeIds[0] ?? null,
        sourceUrl: snapshotResult.sourceUrl,
        fetchedAt: params.server.verificationReceipt.verifiedAt,
        alexandriaRef: snapshotResult.alexandriaRef,
        hint: "Served from verified Dec 2026 Firecrawl snapshot cache ($0 burn). Pass fresh=true with X-Firecrawl-Api-Key for live uncached fetch.",
      },
    };
  }

  if (cachedExact) {
    return {
      ok: true,
      data: JSON.parse(cachedExact.result_json) as Record<string, unknown>,
      receipt: {
        slug: params.server.slug,
        tool: params.toolName,
        executionMode: "verified_snapshot_cache",
        creditsUsed: 0,
        scrapeId: cachedExact.scrape_id,
        sourceUrl: params.server.targetUrl,
        fetchedAt: cachedExact.cached_at,
        alexandriaRef: params.server.alexandriaTools[0]?.skillRef ?? null,
        hint: "Served from exact-argument D1 verification cache. Pass fresh=true with X-Firecrawl-Api-Key for live execution.",
      },
    };
  }

  if (auth.visitorLimitReached) {
    throw new Error(
      `No saved snapshot for ${params.server.slug}.${params.toolName} and your free daily trial (${auth.visitorUsedToday}/${auth.visitorCap} credits) is used. Pass X-Firecrawl-Api-Key header for live Firecrawl execution.`
    );
  }
  if (auth.budgetPaused) {
    throw new Error(
      `No saved snapshot for ${params.server.slug}.${params.toolName} and today's free community credit pool is paused. Pass X-Firecrawl-Api-Key header for live Firecrawl execution.`
    );
  }
  throw new Error(
    `No verified snapshot or exact cache entry for ${params.server.slug}.${params.toolName} with those arguments. Pass X-Firecrawl-Api-Key: fc-... header for live Firecrawl execution.`
  );
}

export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

export async function handleSingleMcpJsonRpc(params: {
  server: CompiledServer;
  toolServerByToolName?: Map<string, CompiledServer>;
  body: JsonRpcMessage;
  env: WorkerEnv;
  headers: Headers;
  db: D1Database;
  ctx?: WaitUntilCtx;
  fetchFn?: FetchLike;
}): Promise<{ isNotification: boolean; status: number; payload: Record<string, unknown> | null }> {
  const { server, body } = params;
  const isObj = body !== null && typeof body === "object";
  const hasId = isObj && Object.hasOwn(body, "id");
  const id = hasId ? (body.id ?? null) : null;

  if (!isObj || body.jsonrpc !== "2.0") {
    return {
      isNotification: false,
      status: 400,
      payload: {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 message." },
      },
    };
  }

  // Per MCP 2025-03-26 Streamable HTTP transport: JSON-RPC responses sent by the client return 202 Accepted with no body.
  if (typeof body.method !== "string") {
    if (hasId && (Object.hasOwn(body, "result") || Object.hasOwn(body, "error"))) {
      return { isNotification: true, status: 202, payload: null };
    }
    return {
      isNotification: false,
      status: 400,
      payload: {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request." },
      },
    };
  }

  // Any message with `method` and no `id` is a notification -> 202 Accepted with no body.
  if (!hasId) {
    return { isNotification: true, status: 202, payload: null };
  }

  if (body.method === "ping") {
    return { isNotification: false, status: 200, payload: { jsonrpc: "2.0", id, result: {} } };
  }

  if (body.method === "initialize") {
    return {
      isNotification: false,
      status: 200,
      payload: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: true },
          },
          serverInfo: {
            name: `url2mcp-${server.slug}`,
            version: `${server.version}.0.0`,
          },
          instructions: `Read-only Remote MCP server compiled from ${server.targetUrl} via Firecrawl v2.`,
        },
      },
    };
  }

  if (body.method === "tools/list") {
    return {
      isNotification: false,
      status: 200,
      payload: {
        jsonrpc: "2.0",
        id,
        result: {
          tools: server.tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: t.annotations,
          })),
        },
      },
    };
  }

  if (body.method === "tools/call") {
    const callParams = body.params ?? {};
    const toolName = typeof callParams.name === "string" ? callParams.name : "";
    const toolArgs =
      callParams.arguments && typeof callParams.arguments === "object"
        ? (callParams.arguments as Record<string, unknown>)
        : {};

    if (!toolName) {
      return {
        isNotification: false,
        status: 200,
        payload: {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "params.name is required for tools/call." },
        },
      };
    }

    try {
      const targetServer = params.toolServerByToolName?.get(toolName) ?? server;
      const executed = await executeToolCall({
        server: targetServer,
        toolName,
        args: toolArgs,
        env: params.env,
        headers: params.headers,
        db: params.db,
        ctx: params.ctx,
        fetchFn: params.fetchFn,
      });

      return {
        isNotification: false,
        status: 200,
        payload: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(executed, null, 2),
              },
            ],
            structuredContent: executed,
            isError: false,
          },
        },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : "Tool execution failed.";
      return {
        isNotification: false,
        status: 200,
        payload: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ ok: false, error: message }) }],
            isError: true,
          },
        },
      };
    }
  }

  return {
    isNotification: false,
    status: 200,
    payload: {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method "${body.method}" not found.` },
    },
  };
}

export async function handleMcpJsonRpc(params: {
  server: CompiledServer;
  toolServerByToolName?: Map<string, CompiledServer>;
  body: unknown;
  env: WorkerEnv;
  headers: Headers;
  db: D1Database;
  ctx?: WaitUntilCtx;
  fetchFn?: FetchLike;
}): Promise<{ status: number; payload: unknown }> {
  if (Array.isArray(params.body)) {
    if (params.body.length === 0 || params.body.length > 20) {
      return {
        status: 400,
        payload: {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "JSON-RPC batch must contain between 1 and 20 items." },
        },
      };
    }

    const responses: Array<Record<string, unknown>> = [];
    for (const item of params.body) {
      const res = await handleSingleMcpJsonRpc({
        ...params,
        body: item as JsonRpcMessage,
      });
      if (!res.isNotification && res.payload) {
        responses.push(res.payload);
      }
    }

    if (responses.length === 0) {
      return { status: 202, payload: null };
    }
    return { status: 200, payload: responses };
  }

  const single = await handleSingleMcpJsonRpc({
    ...params,
    body: params.body as JsonRpcMessage,
  });
  return { status: single.status, payload: single.payload };
}
