import {
  reconcileCreditReservation,
  recordCreditUsage,
  reserveHostedCredits,
  resolveFirecrawlAuth,
  utcDayString,
} from "./compiler";
import {
  FirecrawlClient,
  parseArenaLeaderboardMarkdown,
  parseArenaNewReleasesMarkdown,
  parseAstralCliMarkdown,
  parseFederalRegisterResponse,
  parseOllamaModelMarkdown,
  parseOllamaTagsMarkdown,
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
        markdown: res.markdown.slice(0, 4000),
        totalChars: res.markdown.length,
        truncated: res.markdown.length > 4000,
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
      const executed = await executeToolCall({
        server,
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
