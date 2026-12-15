import type { AlexandriaToolBinding } from "./types";

const FIRECRAWL_BASE = "https://api.firecrawl.dev/v2";

export type FetchLike = typeof fetch;

export interface FirecrawlMapLink {
  url: string;
  title?: string;
  description?: string;
}

export interface FirecrawlMapResult {
  links: FirecrawlMapLink[];
  creditsUsed: number;
}

export interface FirecrawlScrapeResult {
  markdown: string;
  rawHtml: string;
  links: string[];
  statusCode: number;
  scrapeId: string | null;
  title: string | null;
  description: string | null;
  creditsUsed: number;
  alexandriaTools: AlexandriaToolBinding[];
}

export interface FirecrawlInteractResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  creditsUsed: number;
  stopSucceeded: boolean;
  error?: string;
}

export class FirecrawlApiError extends Error {
  readonly status: number;
  readonly creditsBilled: number;
  constructor(message: string, status: number, creditsBilled = 0) {
    super(message);
    this.name = "FirecrawlApiError";
    this.status = status;
    this.creditsBilled = creditsBilled;
  }
}

export class FirecrawlClient {
  private readonly apiKey: string;
  private readonly fetchFn: FetchLike;

  constructor(apiKey: string, fetchFn: FetchLike = globalThis.fetch.bind(globalThis)) {
    this.apiKey = apiKey;
    this.fetchFn = fetchFn;
  }

  private async requestJson<T>(path: string, method: "POST" | "DELETE", body?: unknown): Promise<T> {
    const response = await this.fetchFn(`${FIRECRAWL_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        const decoded = JSON.parse(text) as unknown;
        if (!decoded || typeof decoded !== "object") {
          throw new Error("Non-object JSON payload");
        }
        parsed = decoded as Record<string, unknown>;
      } catch {
        if (response.ok) {
          throw new FirecrawlApiError(
            `Firecrawl API ${method} ${path} returned malformed non-JSON payload.`,
            502
          );
        }
        parsed = { error: text.slice(0, 300) };
      }
    }

    if (!response.ok) {
      const msg =
        typeof parsed.error === "string"
          ? parsed.error
          : `Firecrawl API ${method} ${path} failed with HTTP ${response.status}`;
      throw new FirecrawlApiError(msg, response.status);
    }

    return parsed as T;
  }

  async mapSite(
    url: string,
    options: { search?: string; limit?: number; includeSubdomains?: boolean; ignoreCache?: boolean } = {}
  ): Promise<FirecrawlMapResult> {
    const payload: Record<string, unknown> = {
      url,
      search: options.search,
      limit: options.limit ?? 30,
      sitemap: "include",
      ignoreQueryParameters: true,
      includeSubdomains: options.includeSubdomains ?? false,
    };
    if (options.ignoreCache === true) {
      payload.ignoreCache = true;
    }

    const res = await this.requestJson<{
      links?: Array<string | FirecrawlMapLink>;
      creditsUsed?: number;
    }>("/map", "POST", payload);

    const normalized: FirecrawlMapLink[] = (res.links ?? []).map((item) =>
      typeof item === "string" ? { url: item } : item
    );

    return {
      links: normalized,
      creditsUsed: typeof res.creditsUsed === "number" ? res.creditsUsed : 1,
    };
  }

  async scrapePage(
    url: string,
    options: {
      formats?: string[];
      onlyMainContent?: boolean;
      domainTools?: boolean;
      maxAge?: number;
      maxPdfPages?: number;
    } = {}
  ): Promise<FirecrawlScrapeResult> {
    const reqBody: Record<string, unknown> = {
      url,
      formats: options.formats ?? ["markdown", "links"],
      onlyMainContent: options.onlyMainContent ?? true,
      domainTools: options.domainTools ?? true,
      toolDetail: "summary",
    };
    if (options.maxAge !== undefined) {
      reqBody.maxAge = options.maxAge;
    }
    if (options.maxPdfPages !== undefined) {
      reqBody.parsers = ["pdf"];
      reqBody.pdfOptions = { maxPages: options.maxPdfPages };
    }

    const res = await this.requestJson<{
      data?: {
        markdown?: string;
        rawHtml?: string;
        links?: string[];
        metadata?: {
          statusCode?: number;
          scrapeId?: string;
          title?: string;
          description?: string;
          creditsUsed?: number;
        };
        tools?: Array<{
          provider?: string;
          capability?: string;
          description?: string;
          exampleRequest?: Record<string, unknown>;
        }>;
      };
      markdown?: string;
      rawHtml?: string;
      links?: string[];
      metadata?: {
        statusCode?: number;
        scrapeId?: string;
        title?: string;
        description?: string;
        creditsUsed?: number;
      };
      tools?: Array<{
        provider?: string;
        capability?: string;
        description?: string;
        exampleRequest?: Record<string, unknown>;
      }>;
    }>("/scrape", "POST", reqBody);

    const payload = res.data ?? res;
    if (!payload.metadata && typeof payload.markdown !== "string" && typeof payload.rawHtml !== "string") {
      throw new FirecrawlApiError("Firecrawl /v2/scrape response missing expected content/metadata.", 502);
    }
    const meta = payload.metadata ?? {};
    const rawTools = payload.tools ?? [];

    const alexandriaTools: AlexandriaToolBinding[] = rawTools
      .filter((t): t is Required<Pick<typeof t, "provider" | "capability">> & typeof t =>
        Boolean(t.provider && t.capability)
      )
      .map((t) => ({
        provider: t.provider,
        capability: t.capability,
        skillRef: `@${t.provider}/${t.capability}`,
        description: t.description ?? "Matched Alexandria structured data capability.",
        exampleRequest: t.exampleRequest,
      }));

    return {
      markdown: payload.markdown ?? "",
      rawHtml: payload.rawHtml ?? "",
      links: payload.links ?? [],
      statusCode: meta.statusCode ?? 200,
      scrapeId: meta.scrapeId ?? null,
      title: meta.title ?? null,
      description: meta.description ?? null,
      creditsUsed: typeof meta.creditsUsed === "number" ? meta.creditsUsed : 1,
      alexandriaTools,
    };
  }

  async interactVerify(
    scrapeId: string,
    code: string,
    timeout = 20
  ): Promise<FirecrawlInteractResult> {
    let postOk = false;
    let exitCode: number | null = null;
    let stdout = "";
    let postCredits = 0;
    let postErrorMsg: string | undefined;

    let deleteCreditsBilled: number | null = null;
    let stopSucceeded = false;

    try {
      const res = await this.requestJson<{
        success?: boolean;
        killed?: boolean;
        exitCode?: number | null;
        stdout?: string;
        output?: string;
        error?: string;
        creditsUsed?: number;
      }>(`/scrape/${encodeURIComponent(scrapeId)}/interact`, "POST", {
        language: "node",
        code,
        timeout,
      });

      stdout = res.stdout ?? res.output ?? "";
      postCredits = typeof res.creditsUsed === "number" ? res.creditsUsed : 0;
      exitCode = res.exitCode === undefined ? 0 : res.exitCode;

      if (res.success === false || res.killed === true || exitCode !== 0) {
        postOk = false;
        postErrorMsg =
          res.error ||
          (res.killed
            ? "Interact browser script was killed before completion."
            : `Interact smoke test failed (success=${String(res.success)}, exitCode=${String(exitCode)}).`);
      } else {
        postOk = true;
      }
    } catch (err) {
      postOk = false;
      postErrorMsg = err instanceof Error ? err.message : "Interact POST failed.";
    } finally {
      try {
        const stopRes = await this.requestJson<{
          creditsBilled?: number;
          creditsUsed?: number;
          data?: { creditsBilled?: number; creditsUsed?: number };
        }>(`/scrape/${encodeURIComponent(scrapeId)}/interact`, "DELETE");
        stopSucceeded = true;
        const billed =
          stopRes.creditsBilled ??
          stopRes.data?.creditsBilled ??
          stopRes.creditsUsed ??
          stopRes.data?.creditsUsed;
        if (typeof billed === "number" && Number.isFinite(billed) && billed >= 0) {
          deleteCreditsBilled = billed;
        }
      } catch {
        stopSucceeded = false;
      }
    }

    // Firecrawl browser sessions carry a documented 2-credit minimum when session billing is unreported.
    const effectiveCredits =
      deleteCreditsBilled !== null
        ? Math.max(deleteCreditsBilled, postCredits)
        : Math.max(2, postCredits);

    return {
      ok: postOk && stopSucceeded,
      exitCode,
      stdout,
      creditsUsed: effectiveCredits,
      stopSucceeded,
      error: !postOk
        ? postErrorMsg
        : !stopSucceeded
          ? "Interact browser session cleanup (DELETE) failed; refusing to report clean shutdown."
          : undefined,
    };
  }

  async createDriftMonitor(config: {
    name: string;
    urls: string[];
    goal: string;
    webhookUrl: string;
  }): Promise<{ monitorId: string; creditsUsed: number }> {
    const res = await this.requestJson<{
      id?: string;
      monitorId?: string;
      creditsUsed?: number;
      data?: { id?: string; monitorId?: string; creditsUsed?: number };
    }>("/monitor", "POST", {
      name: config.name,
      schedule: { text: "every 12 hours", timezone: "UTC" },
      goal: config.goal,
      targets: [{ type: "scrape", urls: config.urls }],
      webhook: {
        url: config.webhookUrl,
      },
    });

    const providerId = res.data?.id ?? res.data?.monitorId ?? res.id ?? res.monitorId;
    if (!providerId) {
      throw new FirecrawlApiError("Firecrawl /v2/monitor response did not include a monitor ID.", 502);
    }

    // Firecrawl bills recurring monitor checks, with no separate creation charge unless explicitly returned.
    const credits = res.data?.creditsUsed ?? res.creditsUsed;
    return {
      monitorId: providerId,
      creditsUsed: typeof credits === "number" ? credits : 0,
    };
  }
}

export function parseYcCompanyMarkdown(markdown: string, sourceUrl: string): Record<string, unknown> {
  const lines = markdown
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const foundedMatch = markdown.match(/Founded:\s*(\d{4})/i);
  const batchMatch = markdown.match(/Batch:\s*([A-Za-z0-9 ]+)/i);
  const teamMatch = markdown.match(/Team Size:\s*(\d+)/i);
  const locationMatch = markdown.match(/Location:\s*([^\n]+)/i);
  const partnerMatch = markdown.match(/Primary Partner:\s*\[([^\]]+)\]/i);
  const websiteMatch = markdown.match(/\[https?:\/\/([^\]]+)\]\((https?:\/\/[^)]+)\)/i);

  const founders: Array<{ name: string; profileUrl: string }> = [];
  const seenFounders = new Set<string>();
  const founderRegex =
    /\[([A-Z][a-z]+(?:\s+[A-Z][A-Za-z'-]+)+)\]\((https:\/\/www\.ycombinator\.com\/founders\/[^)]+)\)/g;
  for (const match of markdown.matchAll(founderRegex)) {
    const name = match[1].trim();
    const profileUrl = match[2].trim();
    if (!seenFounders.has(name)) {
      seenFounders.add(name);
      founders.push({ name, profileUrl });
    }
  }

  const jobs = parseYcJobsMarkdown(markdown);
  const headingLine =
    lines.find((line) => !line.startsWith("[") && !line.startsWith("!") && line.length > 2) ?? "";

  return {
    sourceUrl,
    name: headingLine,
    founded: foundedMatch?.[1] ?? null,
    batch: batchMatch?.[1]?.trim() ?? null,
    teamSize: teamMatch ? Number(teamMatch[1]) : null,
    location: locationMatch?.[1]?.trim() ?? null,
    primaryPartner: partnerMatch?.[1]?.trim() ?? null,
    website: websiteMatch?.[2] ?? null,
    founders,
    openJobsCount: jobs.length,
    sampleJobs: jobs.slice(0, 5),
  };
}

export function parseYcJobsMarkdown(markdown: string): Array<Record<string, string | null>> {
  const jobs: Array<Record<string, string | null>> = [];
  const jobRegex =
    /\[([^\]]+)\]\((https:\/\/www\.ycombinator\.com\/companies\/[^/]+\/jobs\/[^)]+)\)\s*\n+([^\n]+)\s*\n+([^\n]*\$[^\n]*)?/g;
  for (const match of markdown.matchAll(jobRegex)) {
    jobs.push({
      title: match[1].replace(/\\\|/g, "|").trim(),
      url: match[2].trim(),
      location: match[3]?.trim() ?? null,
      compensation: match[4]?.trim() ?? null,
    });
  }
  return jobs;
}

export function parseOllamaModelMarkdown(markdown: string, modelTag: string): Record<string, unknown> {
  const downloadsMatch = markdown.match(/([0-9.]+[KMB]?)\s+Downloads/i);
  const archMatch = markdown.match(/arch\s*([a-z0-9_-]+)/i);
  const paramsMatch = markdown.match(/parameters\s*([0-9.]+[BMK]?)/i);
  const quantMatch = markdown.match(/quantization\s*([A-Z0-9\\_]+)/i);
  const sizeMatch = markdown.match(/([0-9.]+(?:GB|MB))/i);
  const runMatch = markdown.match(/ollama run ([^\n`]+)/i);
  const licenseMatch = markdown.match(/(Apache License[^\n]*|MIT License|Llama[^\n]*License)/i);
  const summaryMatch = markdown.match(/^##\s+([^\n]+)/m);

  return {
    modelTag,
    summary: summaryMatch?.[1]?.trim() ?? null,
    downloads: downloadsMatch?.[1] ?? null,
    architecture: archMatch?.[1] ?? null,
    parameters: paramsMatch?.[1] ?? null,
    quantization: quantMatch?.[1]?.replace(/\\_/g, "_") ?? null,
    size: sizeMatch?.[1] ?? null,
    license: licenseMatch?.[1]?.trim() ?? null,
    runCommand: runMatch ? `ollama run ${runMatch[1].trim()}` : `ollama run ${modelTag}`,
  };
}

export function parseOllamaTagsMarkdown(markdown: string, model: string): Record<string, unknown> {
  const tags: Array<{ tag: string; size: string | null; url: string }> = [];
  const seen = new Set<string>();
  const escapedModel = model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tagRegex = new RegExp(
    `\\[(${escapedModel}:[^\\]]+)\\]\\((https:\\/\\/ollama\\.com\\/library\\/[^)]+)\\)([^\\n]*)`,
    "gi"
  );

  for (const match of markdown.matchAll(tagRegex)) {
    const tag = match[1].trim();
    if (seen.has(tag)) continue;
    seen.add(tag);
    const sizeMatch = match[3]?.match(/([0-9.]+(?:GB|MB))/i);
    tags.push({
      tag,
      size: sizeMatch?.[1] ?? null,
      url: match[2].trim(),
    });
  }

  return {
    model,
    count: tags.length,
    tags,
  };
}

export function parseAstralCliMarkdown(markdown: string, command: string): Record<string, unknown> {
  const normalized = command.trim().toLowerCase().replace(/^uv\s+/, "").replace(/\s+/g, " ");
  const entries: Array<{ command: string; description: string; url: string }> = [];
  const cmdRegex =
    /\[`uv\s+([a-z0-9][a-z0-9 -]*)`\]\((https:\/\/docs\.astral\.sh\/uv\/reference\/cli\/#[^)]+)\)\s*\n+([^\n]+)/gi;
  for (const match of markdown.matchAll(cmdRegex)) {
    entries.push({
      command: `uv ${match[1].trim().replace(/\s+/g, " ")}`,
      url: match[2],
      description: match[3].trim(),
    });
  }
  const exact = entries.find((entry) => entry.command.toLowerCase() === `uv ${normalized}`);
  const matches = normalized
    ? entries.filter(
        (entry) =>
          entry.command.toLowerCase().includes(normalized) ||
          entry.description.toLowerCase().includes(normalized)
      )
    : entries.slice(0, 12);

  return {
    query: command,
    exactMatch: exact ?? null,
    matches,
    totalIndexedCommands: entries.length,
  };
}

export function parseArenaLeaderboardMarkdown(
  markdown: string,
  category: string
): Record<string, unknown> {
  const rows: Array<{
    rank: number;
    model: string;
    indexScore: number;
    costPerTask?: string;
    timePerTask?: string;
    onParetoFrontier?: boolean;
  }> = [];

  // 1. Full 4-column Pareto Frontier markdown table (supports integer and decimal scores)
  const fullTableRegex =
    /\|\s*(\d+)\s+\[([^\]]+)\]\([^)]+\)([^|]*)\|\s*([0-9,]+(?:\.[0-9]+)?)\s*\|\s*([^|]+)\|\s*([^|]+)\|/g;
  for (const match of markdown.matchAll(fullTableRegex)) {
    rows.push({
      rank: Number(match[1]),
      model: match[2].trim(),
      onParetoFrontier: match[3].toLowerCase().includes("pareto"),
      indexScore: Number(match[4].replace(/,/g, "")),
      costPerTask: match[5].trim(),
      timePerTask: match[6].trim(),
    });
  }

  // 2. Simpler 2-column / 3-column markdown table (e.g. Alignment / Coding / Work tables with decimal scores)
  if (rows.length === 0) {
    const compactTableRegex =
      /\|\s*(\d+)\s*\|\s*(?:\[([^\]]+)\]\([^)]+\)|([^|]+?))\s*\|\s*([0-9,]+(?:\.[0-9]+)?)\s*\|/g;
    for (const match of markdown.matchAll(compactTableRegex)) {
      const modelName = (match[2] ?? match[3] ?? "").trim();
      if (!modelName || /^model|provider|top\s+\d+/i.test(modelName)) continue;
      rows.push({
        rank: Number(match[1]),
        model: modelName,
        indexScore: Number(match[4].replace(/,/g, "")),
      });
    }
  }

  // 3. Ordered list rows (e.g. Alignment index "1. 1 OpenAI 85.2" or "1. 1 [Claude Fable 5.2](...) 1,461")
  if (rows.length === 0) {
    const listRegex =
      /^\s*\d+\.\s+(\d+)\s*(?:\[([^\]]+)\]\([^)]+\)|([A-Za-z][A-Za-z0-9 ._-]*?))\s+([0-9,]+(?:\.[0-9]+)?)\s*$/gm;
    for (const match of markdown.matchAll(listRegex)) {
      rows.push({
        rank: Number(match[1]),
        model: (match[2] ?? match[3] ?? "").trim(),
        indexScore: Number(match[4].replace(/,/g, "")),
      });
    }
  }

  const sessionsMatch = markdown.match(/([0-9,]+)\s*Total Sessions/i);
  return {
    category,
    totalSessions: sessionsMatch?.[1] ?? null,
    count: rows.length,
    leaderboard: rows,
  };
}

export function parseArenaNewReleasesMarkdown(markdown: string): Record<string, unknown> {
  const releases: Array<{ model: string; rank: number | null; category: string; url: string }> = [];
  const releaseRegex =
    /([A-Za-z0-9._-]+)\s*\n+is\s*#?(\d+)\s*in\s*\[([^\]]+)\]\((https:\/\/arena\.ai\/[^)]+)\)/gi;
  for (const match of markdown.matchAll(releaseRegex)) {
    releases.push({
      model: match[1].trim(),
      rank: Number(match[2]),
      category: match[3].trim(),
      url: match[4].trim(),
    });
  }

  const sessionsMatch = markdown.match(/([0-9,]+)\s*Total Sessions/i);
  return {
    totalSessions: sessionsMatch?.[1] ?? null,
    count: releases.length,
    newReleases: releases,
  };
}

export function parseFederalRegisterResponse(markdownOrJson: string): Record<string, unknown> {
  const stripped = markdownOrJson
    .replace(/^```json\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  try {
    const parsed = JSON.parse(stripped) as {
      count?: number;
      description?: string;
      results?: Array<{
        document_number?: string;
        title?: string;
        type?: string;
        publication_date?: string;
        comments_close_on?: string | null;
        html_url?: string;
        pdf_url?: string;
        agencies?: Array<{ name?: string; slug?: string }>;
      }>;
    };
    if (Array.isArray(parsed.results)) {
      return {
        description: parsed.description ?? "Federal Register Documents",
        totalMatches: parsed.count ?? parsed.results.length,
        documents: parsed.results.map((doc) => ({
          documentNumber: doc.document_number ?? null,
          title: doc.title ?? null,
          type: doc.type ?? null,
          publicationDate: doc.publication_date ?? null,
          commentCloseDate: doc.comments_close_on ?? null,
          agencies: (doc.agencies ?? []).map((a) => a.name ?? a.slug ?? "Unknown"),
          htmlUrl: doc.html_url ?? null,
          pdfUrl: doc.pdf_url ?? null,
        })),
      };
    }
    return parsed as Record<string, unknown>;
  } catch {
    return {
      excerpt: stripped.slice(0, 1500),
      totalChars: stripped.length,
    };
  }
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, "$1")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeUrlSlashes(url: string): string {
  return url.trim().replace(/^(https?:\/\/[^/]+)\/{2,}/i, "$1/");
}

export function parseVllmSupportedModels(
  rawOrMd: string,
  query: string,
  limit = 10
): Array<{ architecture: string; models: string; exampleRepo: string }> {
  const results: Array<{ architecture: string; models: string; exampleRepo: string }> = [];
  const seen = new Set<string>();
  const qLower = query.trim().toLowerCase();

  // 1. Parse HTML <tr> rows first (preserves complete supported_models.html table)
  for (const rowMatch of rawOrMd.matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
    const cells = [...rowMatch[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
      decodeXmlEntities(m[1])
    );
    if (cells.length >= 2) {
      const architecture = cells[0];
      const models = cells[1];
      const exampleRepo = cells[2] ?? "";
      if (!architecture || /^architecture$/i.test(architecture)) continue;
      const key = `${architecture}|${models}`;
      if (seen.has(key)) continue;
      if (!qLower || `${architecture} ${models} ${exampleRepo}`.toLowerCase().includes(qLower)) {
        seen.add(key);
        results.push({ architecture, models, exampleRepo });
      }
    }
  }

  // 2. Fallback to Markdown pipe table rows if rawHtml was not provided
  if (results.length === 0) {
    for (const line of rawOrMd.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("|") || /^\|[\s:-]+\|/.test(trimmed)) continue;
      const cells = trimmed
        .split("|")
        .slice(1, -1)
        .map((c) => c.replace(/`/g, "").trim());
      if (cells.length >= 2) {
        const architecture = cells[0];
        const models = cells[1];
        const exampleRepo = cells[2] ?? "";
        if (!architecture || /^architecture$/i.test(architecture)) continue;
        const key = `${architecture}|${models}`;
        if (seen.has(key)) continue;
        if (!qLower || `${architecture} ${models} ${exampleRepo}`.toLowerCase().includes(qLower)) {
          seen.add(key);
          results.push({ architecture, models, exampleRepo });
        }
      }
    }
  }

  return results.slice(0, limit);
}

export interface ParsedRssItem {
  title: string;
  url: string;
  publishedAt: string | null;
  category: string | null;
  summary: string | null;
}

export function parseRssItems(xmlOrMd: string, query: string, limit = 8): ParsedRssItem[] {
  if (!/<(?:rss|rdf:RDF|feed|channel)\b/i.test(xmlOrMd) || !/<\/(?:rss|rdf:RDF|feed|channel)>/i.test(xmlOrMd)) {
    throw new Error("Upstream feed response did not contain complete RSS/Atom XML.");
  }
  const items: ParsedRssItem[] = [];
  const qLower = query.trim().toLowerCase();

  for (const itemMatch of xmlOrMd.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = itemMatch[1];
    const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "";
    const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? "";
    const dateRaw =
      block.match(/<dc:date>([\s\S]*?)<\/dc:date>/i)?.[1] ??
      block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] ??
      "";
    const catRaw = block.match(/<category>([\s\S]*?)<\/category>/i)?.[1] ?? "";
    const descRaw = block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ?? "";

    const title = decodeXmlEntities(titleRaw);
    const url = normalizeUrlSlashes(decodeXmlEntities(linkRaw));
    if (!title || !url) continue;

    const publishedAt = decodeXmlEntities(dateRaw) || null;
    const category = decodeXmlEntities(catRaw) || null;
    const summary = decodeXmlEntities(descRaw).slice(0, 320) || null;

    if (
      qLower &&
      !`${title} ${category ?? ""} ${summary ?? ""} ${url}`.toLowerCase().includes(qLower)
    ) {
      continue;
    }

    items.push({ title, url, publishedAt, category, summary });
    if (items.length >= limit) break;
  }

  return items;
}

export function parseEcbFxRates(
  xmlOrMd: string,
  currencyFilter = ""
): {
  baseCurrency: string;
  referenceDate: string | null;
  count: number;
  rates: Record<string, number>;
} {
  if (!/<\/Cube>/i.test(xmlOrMd)) {
    throw new Error("Upstream ECB FX response was truncated or missing closing XML tags.");
  }
  const dateMatch = xmlOrMd.match(/time=['"](\d{4}-\d{2}-\d{2})['"]/i);
  const allRates: Record<string, number> = {};
  for (const m of xmlOrMd.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]/gi)) {
    const code = m[1].toUpperCase();
    const rate = Number(m[2]);
    if (Number.isFinite(rate)) {
      allRates[code] = rate;
    }
  }
  if (Object.keys(allRates).length === 0) {
    throw new Error("Upstream ECB FX response did not contain valid exchange-rate XML entries.");
  }

  const wanted = currencyFilter
    .split(/[,\s]+/)
    .map((c) => c.trim().toUpperCase())
    .filter((c) => /^[A-Z]{3}$/.test(c));

  const filtered: Record<string, number> = {};
  if (wanted.length > 0) {
    for (const code of wanted) {
      if (!Object.hasOwn(allRates, code)) {
        throw new Error(`Currency "${code}" is not published in ECB reference rates.`);
      }
      filtered[code] = allRates[code];
    }
  } else {
    Object.assign(filtered, allRates);
  }

  return {
    baseCurrency: "EUR",
    referenceDate: dateMatch?.[1] ?? null,
    count: Object.keys(filtered).length,
    rates: filtered,
  };
}

function extractJsonPayload(rawOrMd: string): string {
  const trimmed = rawOrMd.trim();
  // Always prefer direct raw JSON first so <pre> or ``` inside string values (e.g. Lobsters comments) never corrupt parsing.
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      // Fall through to wrapper extraction
    }
  }
  if (trimmed.startsWith("```")) {
    const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```\s*$/i);
    if (fenced) return fenced[1].trim();
  }
  if (trimmed.startsWith("<")) {
    const bodyPre = trimmed.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
    if (bodyPre) {
      return bodyPre[1]
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .trim();
    }
  }
  return trimmed;
}

export function parseLobstersStories(
  rawOrMd: string,
  limit = 10
): Array<{
  shortId: string;
  title: string;
  sourceUrl: string;
  commentsUrl: string;
  score: number;
  commentCount: number;
  tags: string[];
  createdAt: string | null;
}> {
  const text = extractJsonPayload(rawOrMd);
  const parsed = JSON.parse(text) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error("Upstream Lobsters feed did not return a JSON story array.");
  }
  const validated: Array<Record<string, unknown>> = [];
  for (const rawItem of parsed) {
    if (
      !rawItem ||
      typeof rawItem !== "object" ||
      typeof (rawItem as Record<string, unknown>).short_id !== "string" ||
      !(rawItem as Record<string, unknown>).short_id ||
      typeof (rawItem as Record<string, unknown>).title !== "string" ||
      !(rawItem as Record<string, unknown>).title
    ) {
      throw new Error("Upstream Lobsters feed returned malformed story entries.");
    }
    validated.push(rawItem as Record<string, unknown>);
  }
  return validated.slice(0, limit).map((s) => ({
    shortId: String(s.short_id),
    title: String(s.title),
    sourceUrl: String(s.url || s.comments_url || ""),
    commentsUrl: String(s.comments_url ?? ""),
    score: Number(s.score ?? 0),
    commentCount: Number(s.comment_count ?? 0),
    tags: Array.isArray(s.tags) ? s.tags.map((t) => String(t)) : [],
    createdAt: typeof s.created_at === "string" ? s.created_at : null,
  }));
}

export function parseLobstersThread(rawOrMd: string): Record<string, unknown> {
  const text = extractJsonPayload(rawOrMd);
  const parsed = JSON.parse(text) as Record<string, unknown>;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !parsed.short_id) {
    throw new Error("Upstream Lobsters thread did not return a valid story JSON object.");
  }
  const rawComments = Array.isArray(parsed.comments)
    ? (parsed.comments as Array<Record<string, unknown>>)
    : [];
  return {
    shortId: String(parsed.short_id ?? ""),
    title: String(parsed.title ?? ""),
    sourceUrl: String(parsed.url || parsed.comments_url || ""),
    commentsUrl: String(parsed.comments_url ?? ""),
    score: Number(parsed.score ?? 0),
    commentCount: Number(parsed.comment_count ?? rawComments.length),
    tags: Array.isArray(parsed.tags) ? parsed.tags.map((t) => String(t)) : [],
    createdAt: typeof parsed.created_at === "string" ? parsed.created_at : null,
    topComments: rawComments.slice(0, 6).map((c) => ({
      author: String(c.commenting_user ?? "unknown"),
      score: Number(c.score ?? 0),
      excerpt: String(c.comment_plain ?? "").replace(/\s+/g, " ").trim().slice(0, 320),
    })),
  };
}

export const NASDAQ_HALT_REASON_CODES: Record<string, string> = {
  LUDP: "Volatility Trading Pause (Limit Up-Limit Down single-stock pause)",
  LUDS: "Volatility Trading Pause - Straddle State",
  M: "Volatility Trading Pause (NYSE / Non-Nasdaq Limit Up-Limit Down pause)",
  M1: "Corporate Action / Exchange Market-Wide or Security-Specific Halt",
  M2: "Quotation Only / Regulatory Market Event",
  T1: "Halt - News Pending",
  T2: "Halt - News Released",
  T5: "Single Stock Trading Pause in Effect",
  T6: "Halt - Extraordinary Market Activity",
  T12: "Halt - Additional Information Requested by Exchange",
  H4: "Halt - Non-Compliance with Listing Requirements",
  H9: "Halt - Not Current in Periodic SEC Filings",
  H10: "Halt - SEC Trading Suspension",
  IPO1: "IPO Issue Not Yet Trading",
  O1: "Operations Halt - Contact Market Operations",
  C11: "Trade Halt Concluded by Other Regulatory Authority",
};

export interface ParsedEquityHalt {
  symbol: string;
  issueName: string;
  market: string;
  reasonCode: string;
  reasonDescription: string;
  haltDate: string;
  haltTimeEt: string;
  resumptionTradeTimeEt: string | null;
  active: boolean;
}

export function parseNasdaqTradeHalts(
  xmlOrMd: string,
  marketFilter = "",
  activeOnly = false,
  limit?: number
): ParsedEquityHalt[] {
  if (
    !/<rss\b/i.test(xmlOrMd) ||
    !/<\/rss>/i.test(xmlOrMd) ||
    !/<channel\b/i.test(xmlOrMd) ||
    !/<\/channel>/i.test(xmlOrMd)
  ) {
    throw new Error("Upstream Nasdaq Trader response did not contain complete trade-halts RSS XML.");
  }
  const pubRaw = xmlOrMd.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1]?.trim() ?? "";
  const parsedPub = pubRaw ? new Date(pubRaw) : null;
  const refDate = parsedPub && !Number.isNaN(parsedPub.getTime()) ? parsedPub : new Date();
  const refDateEt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "2-digit",
    day: "2-digit",
    year: "numeric",
  }).format(refDate);
  const refTimeEt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/New_York",
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(refDate);

  const halts: ParsedEquityHalt[] = [];
  const mLower = marketFilter.trim().toLowerCase();

  for (const itemMatch of xmlOrMd.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = itemMatch[1];
    const readTag = (tag: string) =>
      decodeXmlEntities(block.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, "i"))?.[1] ?? "");

    const symbol = readTag("ndaq:IssueSymbol") || readTag("title");
    if (!symbol) continue;
    const issueName = readTag("ndaq:IssueName");
    const market = readTag("ndaq:Market");
    const reasonCode = readTag("ndaq:ReasonCode").toUpperCase();
    const haltDate = readTag("ndaq:HaltDate");
    const haltTimeEt = readTag("ndaq:HaltTime");
    const resumptionRaw = readTag("ndaq:ResumptionTradeTime");
    const resumptionTradeTimeEt = resumptionRaw || null;
    const active = !resumptionTradeTimeEt
      ? true
      : haltDate === refDateEt
        ? resumptionTradeTimeEt.slice(0, 8) > refTimeEt
        : false;

    if (mLower && market.trim().toLowerCase() !== mLower) continue;
    if (activeOnly && !active) continue;

    halts.push({
      symbol,
      issueName,
      market,
      reasonCode,
      reasonDescription:
        NASDAQ_HALT_REASON_CODES[reasonCode] ?? "Exchange-reported equity trading halt",
      haltDate,
      haltTimeEt,
      resumptionTradeTimeEt,
      active,
    });
    if (limit !== undefined && halts.length >= limit) break;
  }

  return halts;
}
