import type { AlexandriaToolBinding, CompiledServer, McpToolDefinition } from "./types";

export interface PresetSeedBundle {
  server: CompiledServer;
  snapshots: Record<string, unknown>;
}

const SEEDED_AT = "2026-12-15T03:35:00.000Z";

function makeReadOnlyAnnotations(): McpToolDefinition["annotations"] {
  return {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };
}

export function buildGeneratedSkillMarkdown(params: {
  slug: string;
  title: string;
  targetUrl: string;
  domain: string;
  tools: McpToolDefinition[];
  alexandriaTools: AlexandriaToolBinding[];
  baseUrl?: string;
}): string {
  const hostBase = params.baseUrl ?? "https://url2mcp.workers.dev";
  const lines: string[] = [
    "---",
    `name: web-${params.slug}`,
    `description: Query live public data from ${params.domain} via verified URL2MCP tools (${params.tools.map((t) => t.name).join(", ")}).`,
    "---",
    "",
    `# ${params.title} - Verified Firecrawl Web Skill`,
    "",
    `Target site: ${params.targetUrl}`,
    `Remote MCP endpoint: \`${hostBase}/mcp/${params.slug}\` (Streamable HTTP JSON-RPC 2.0)`,
    "",
  ];

  if (params.alexandriaTools.length > 0) {
    lines.push("## Native Alexandria Capabilities Bound");
    lines.push("");
    lines.push("Prefer these typed Alexandria contracts when running inside Firecrawl-authenticated agents:");
    lines.push("");
    for (const binding of params.alexandriaTools) {
      lines.push(`- \`${binding.skillRef}\` - ${binding.description}`);
    }
    lines.push("");
  }

  lines.push("## Verified Read-Only MCP Tools");
  lines.push("");
  for (const tool of params.tools) {
    const sampleFlags = Object.entries(tool.sampleArgs ?? {})
      .map(([k, v]) => `--arg ${k}=${JSON.stringify(String(v))}`)
      .join(" ");
    const exampleCmd = `node bin/url2mcp.mjs call ${params.slug} ${tool.name}${sampleFlags ? ` ${sampleFlags}` : ""}`;
    lines.push(`### \`${tool.name}\``);
    lines.push(tool.description);
    lines.push(`- Route template: \`${tool.routeTemplate}\``);
    lines.push(`- Verification: ${tool.verificationNote}`);
    lines.push(`- Example call: \`${exampleCmd}\``);
    lines.push("");
  }

  lines.push("## Safety & Guardrails");
  lines.push("- Read-only public routes only; login walls, paywalls, and CAPTCHAs are never bypassed.");

  return lines.join("\n");
}

const FEDERAL_ALEXANDRIA_TOOLS: AlexandriaToolBinding[] = [
  {
    provider: "federalregister-gov",
    capability: "government-publication/search_documents",
    skillRef: "@federalregister-gov/government-publication/search_documents",
    description: "Search rules, proposed rules, notices, and open comment periods on federalregister.gov.",
    exampleRequest: { docket_id: "ICEB-2026-0100", per_page: 5 },
  },
  {
    provider: "federalregister-gov",
    capability: "government-publication/get_document",
    skillRef: "@federalregister-gov/government-publication/get_document",
    description: "Fetch deadlines, CFR references, dockets, and full metadata for a Federal Register document number.",
    exampleRequest: { document_number: "2026-25444" },
  },
  {
    provider: "federalregister-gov",
    capability: "government-publication/get_document_text",
    skillRef: "@federalregister-gov/government-publication/get_document_text",
    description: "Read the plain text, HTML, or GPO XML body of a federal rule or notice.",
    exampleRequest: { document_number: "2026-25444", format: "text", max_chars: 1500 },
  },
  {
    provider: "federalregister-gov",
    capability: "government-publication/get_agency",
    skillRef: "@federalregister-gov/government-publication/get_agency",
    description: "Resolve a federal agency slug or numeric ID into full agency metadata.",
    exampleRequest: { agency: "securities-and-exchange-commission" },
  },
  {
    provider: "firecrawl-gov-index",
    capability: "search",
    skillRef: "@firecrawl-gov-index/search",
    description: "Search 30M+ US federal, state, and local primary legal pages with jurisdiction and statute citation filters.",
    exampleRequest: { query: "federal register AI executive order", jurisdiction: "us", top_k: 5 },
  },
];

const YC_TOOLS: McpToolDefinition[] = [
  {
    name: "search_yc_companies",
    description: "Search Y Combinator companies by keyword, industry, or batch from public YC directory profiles.",
    routeTemplate: "https://www.ycombinator.com/companies?q={query}",
    mode: "map",
    sampleArgs: { query: "healthcare", limit: 5 },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Industry, keyword, or company name (e.g. healthcare, construction, finance)." },
        batch: { type: "string", description: "Optional YC batch filter (e.g. Summer 2021, Winter 2020)." },
        limit: { type: "number", description: "Maximum results to return (1-20).", default: 5 },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified live with Firecrawl map + scrape (scrapeId 01a277c9-c6a8-7340-ab90-c8eadd8ffe19, 1 credit).",
  },
  {
    name: "get_yc_company_profile",
    description: "Extract batch, team size, location, primary YC partner, founder bios, and launch notes for a YC company slug.",
    routeTemplate: "https://www.ycombinator.com/companies/{slug}",
    mode: "scrape",
    sampleArgs: { slug: "legion-health" },
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "YC company URL slug (e.g. legion-health, jenfi, compose-ai)." },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified against ycombinator.com/companies/legion-health (HTTP 200, 0 auth walls).",
  },
  {
    name: "list_yc_company_jobs",
    description: "List public open roles, locations, and posted salary bands from a YC company's public jobs page.",
    routeTemplate: "https://www.ycombinator.com/companies/{slug}/jobs",
    mode: "scrape",
    sampleArgs: { slug: "legion-health" },
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "YC company URL slug (e.g. legion-health, brickanta, compose-ai)." },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified 5 public roles with salary bands extracted; apply login redirect skipped.",
  },
];

const OLLAMA_TOOLS: McpToolDefinition[] = [
  {
    name: "search_ollama_models",
    description: "Search Ollama's public model library by family, parameter size, or use case (coding, multimodal, reasoning).",
    routeTemplate: "https://ollama.com/library?q={query}",
    mode: "map",
    sampleArgs: { query: "coder" },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Model family or keyword (e.g. qwen, coder, glm, nemotron, multimodal)." },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified live with Firecrawl map on ollama.com/library (zero CAPTCHA).",
  },
  {
    name: "get_ollama_model_spec",
    description: "Get exact architecture, parameter count, quantization format, download size, license, and ollama run command.",
    routeTemplate: "https://ollama.com/library/{model_tag}",
    mode: "scrape",
    sampleArgs: { model_tag: "qwen3-coder:30b" },
    inputSchema: {
      type: "object",
      properties: {
        model_tag: { type: "string", description: "Ollama model and tag (e.g. qwen3-coder:30b, qwen4:35b-a3b-q4_K_M, glm-4.7-flash)." },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      required: ["model_tag"],
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified live against ollama.com/library/qwen3-coder:30b (scrapeId 01a277c9-cb2f-760f-93fd-147819182e26, 1 credit).",
  },
  {
    name: "list_ollama_quantization_tags",
    description: "List available quantization tags, context windows, and VRAM sizing notes for an Ollama model family.",
    routeTemplate: "https://ollama.com/library/{model}/tags",
    mode: "scrape",
    sampleArgs: { model: "qwen3-coder" },
    inputSchema: {
      type: "object",
      properties: {
        model: { type: "string", description: "Base model name without tag (e.g. qwen3-coder, qwen4, clef-flash)." },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      required: ["model"],
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified public /tags pages on ollama.com/library.",
  },
];

const ASTRAL_TOOLS: McpToolDefinition[] = [
  {
    name: "lookup_uv_cli_command",
    description: "Look up exact Astral uv CLI subcommand usage, purpose, and official reference anchor to avoid legacy pip syntax.",
    routeTemplate: "https://docs.astral.sh/uv/reference/cli/",
    mode: "scrape",
    sampleArgs: { command: "sync" },
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "uv subcommand name (e.g. run, init, add, sync, lock, pip install, audit)." },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      required: ["command"],
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified live against docs.astral.sh/uv/reference/cli/ (21 commands parsed, 1 credit).",
  },
  {
    name: "search_astral_docs",
    description: "Search public documentation pages across Astral's uv, ruff, and ty (Python type checker) tools.",
    routeTemplate: "https://docs.astral.sh/{tool}/",
    mode: "map",
    sampleArgs: { tool: "ty", query: "suppression" },
    inputSchema: {
      type: "object",
      properties: {
        tool: { type: "string", description: "Astral tool name.", enum: ["uv", "ruff", "ty"] },
        query: { type: "string", description: "Topic or keyword (e.g. build-backend, projects, suppression, packages)." },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      required: ["tool", "query"],
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified live Firecrawl map across uv and ty documentation paths.",
  },
  {
    name: "get_astral_guide",
    description: "Read a specific Astral guide or concept page by relative path under docs.astral.sh.",
    routeTemplate: "https://docs.astral.sh/{path}",
    mode: "scrape",
    sampleArgs: { path: "uv/guides/projects" },
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative docs path (e.g. uv/guides/projects, uv/concepts/build-backend, ty/suppression)." },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified public static docs pages with zero bot walls.",
  },
];

const ARENA_TOOLS: McpToolDefinition[] = [
  {
    name: "get_arena_leaderboard",
    description: "Fetch live human-voted Arena AI rankings including Index score, median cost per task, time per task, and Pareto frontier status.",
    routeTemplate: "https://arena.ai/leaderboard",
    mode: "scrape",
    sampleArgs: { category: "agent", limit: 10 },
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          description: "Leaderboard index category.",
          enum: ["agent", "coding", "work", "alignment"],
          default: "agent",
        },
        limit: { type: "number", description: "Max rows to return (1-15).", default: 10 },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      required: ["category"],
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified live against arena.ai/leaderboard (scrapeId 01a277c9-ccf4-71bc-846a-e40aaeb0f577, 1 credit).",
  },
  {
    name: "compare_arena_models",
    description: "Compare two models head-to-head on Arena Agent Index score, median $/task, latency, and Pareto frontier status.",
    routeTemplate: "https://arena.ai/leaderboard",
    mode: "scrape",
    sampleArgs: { model_a: "Claude Fable 5.2", model_b: "Gemini 4 Neon" },
    inputSchema: {
      type: "object",
      properties: {
        model_a: { type: "string", description: "First model name substring (e.g. Claude Fable 5.2, GPT-6.3 Astra)." },
        model_b: { type: "string", description: "Second model name substring (e.g. Gemini 4 Neon, Gemini 4 Carbon, GPT-6.1 Terra)." },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      required: ["model_a", "model_b"],
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified deterministic score/cost delta calculator over live Arena rankings.",
  },
  {
    name: "list_arena_new_releases",
    description: "List newly ranked model releases and recent Arena evaluation index launches.",
    routeTemplate: "https://arena.ai/leaderboard",
    mode: "scrape",
    sampleArgs: {},
    inputSchema: {
      type: "object",
      properties: {
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified Dec 2026 release spotlight parsing from arena.ai/leaderboard.",
  },
];

const FEDERAL_TOOLS: McpToolDefinition[] = [
  {
    name: "search_federal_documents",
    description: "Search US Federal Register rules, proposed rules, notices, and presidential documents (Alexandria-bound: @federalregister-gov/government-publication/search_documents).",
    routeTemplate: "https://www.federalregister.gov/api/v1/documents.json?per_page={per_page}",
    mode: "alexandria_bridge",
    sampleArgs: { term: "Department of Justice", per_page: 5 },
    inputSchema: {
      type: "object",
      properties: {
        term: { type: "string", description: "Keyword or agency term (e.g. Department of Justice, Securities and Exchange Commission, AI)." },
        type: { type: "string", description: "Document type filter.", enum: ["RULE", "PRORULE", "NOTICE", "PRESDOCU"] },
        per_page: { type: "number", description: "Results per page (1-20).", default: 5 },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Verified live + Alexandria auto-matched @federalregister-gov/government-publication/search_documents (scrapeId 01a277c9-cfb4-72cf-b471-9f813c35ad92, 1 credit).",
  },
  {
    name: "get_federal_document_detail",
    description: "Retrieve metadata, agency slugs, publication date, HTML URL, and official GovInfo PDF link for a Federal Register document number.",
    routeTemplate: "https://www.federalregister.gov/api/v1/documents/{document_number}.json",
    mode: "alexandria_bridge",
    sampleArgs: { document_number: "2026-25444" },
    inputSchema: {
      type: "object",
      properties: {
        document_number: { type: "string", description: "Federal Register document number (e.g. 2026-25444, 2026-25405, 2026-25259)." },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      required: ["document_number"],
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Alexandria-bound to @federalregister-gov/government-publication/get_document.",
  },
  {
    name: "list_open_comment_rules",
    description: "List proposed federal rules and environmental impact notices with active public comment windows.",
    routeTemplate: "https://www.federalregister.gov/api/v1/documents.json?conditions[type][]=PRORULE&per_page={per_page}",
    mode: "alexandria_bridge",
    sampleArgs: { per_page: 5 },
    inputSchema: {
      type: "object",
      properties: {
        per_page: { type: "number", description: "Max rules to return (1-20).", default: 5 },
        fresh: { type: "boolean", description: "Bypass verified snapshot cache and fetch live via Firecrawl." },
      },
      additionalProperties: false,
    },
    annotations: makeReadOnlyAnnotations(),
    verified: true,
    verificationNote: "Alexandria-bound to @federalregister-gov/government-publication/search_documents (comment_date_from).",
  },
];

export const PRESET_BUNDLES: PresetSeedBundle[] = [
  {
    server: {
      slug: "ycombinator",
      targetUrl: "https://www.ycombinator.com/companies",
      domain: "www.ycombinator.com",
      title: "Y Combinator Directory MCP",
      description: "Query YC startup profiles, founder bios, batches, primary partners, and public job postings with salary bands.",
      isPreset: true,
      tools: YC_TOOLS,
      alexandriaTools: [],
      skippedAuthRoutes: 2,
      skillMarkdown: buildGeneratedSkillMarkdown({
        slug: "ycombinator",
        title: "Y Combinator Directory MCP",
        targetUrl: "https://www.ycombinator.com/companies",
        domain: "www.ycombinator.com",
        tools: YC_TOOLS,
        alexandriaTools: [],
      }),
      verificationReceipt: {
        verifiedAt: SEEDED_AT,
        totalCreditsUsed: 2,
        scrapeIds: ["01a277c9-c6a8-7340-ab90-c8eadd8ffe19"],
        mappedUrlsCount: 5,
        verifiedToolsCount: 3,
        droppedToolsCount: 0,
        skippedAuthRoutes: 2,
        alexandriaMatchCount: 0,
        stages: [
          { stage: "map", label: "Map Topology", status: "passed", detail: "Mapped /companies/<slug> profiles and /jobs routes via firecrawl_map.", durationMs: 820 },
          { stage: "alexandria_check", label: "Alexandria & Auth Check", status: "skipped", detail: "No native Alexandria domainTool; skipped 2 workatastartup.com auth apply links.", durationMs: 410 },
          { stage: "verify_gate", label: "Live Verification Gate", status: "passed", detail: "3/3 read-only tools verified against legion-health (HTTP 200, 1 credit).", durationMs: 1140 },
          { stage: "deploy", label: "Remote MCP Ready", status: "passed", detail: "Streamable HTTP JSON-RPC live at /mcp/ycombinator.", durationMs: 35 },
        ],
      },
      creditsUsed: 2,
      monitorId: null,
      status: "verified",
      version: 1,
      lastHealedAt: null,
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    },
    snapshots: {
      companies: [
        {
          slug: "legion-health",
          name: "Legion Health",
          tagline: "Autonomous medical care, starting with psychiatry",
          batch: "Summer 2021",
          founded: "2021",
          status: "Active",
          teamSize: 11,
          location: "San Francisco",
          primaryPartner: "Garry Tan",
          website: "https://legionhealth.com/",
          industries: ["Consumer Health Services", "Telehealth", "Healthcare", "Mental Health", "AI"],
          founders: [
            { name: "Yash Patel", role: "Founder/CEO", profileUrl: "https://www.ycombinator.com/founders/616238-yash-patel" },
            { name: "Arthur MacWaters", role: "Founder/President", profileUrl: "https://www.ycombinator.com/founders/616301-arthur-macwaters" },
            { name: "Daniel Wilson", role: "Founder/CTO", profileUrl: "https://www.ycombinator.com/founders/532183-daniel-wilson" },
          ],
          latestNews: "Legion Health raises $17M Series A for insurer-covered virtual psychiatry (Dec 01, 2026); Utah regulatory authorization for AI-led psychiatric medication renewals.",
          sourceUrl: "https://www.ycombinator.com/companies/legion-health",
          jobs: [
            { title: "Staff Psychiatric Mental Health Nurse Practitioner (PMHNP)", location: "TX, US / Remote", compensation: "$150K - $300K" },
            { title: "Consumer Brand Leader (backed by Y Combinator, $5M+ ARR, $23M+ raised)", location: "San Francisco", compensation: "$150K - $270K" },
            { title: "Medical Director, Psychiatry", location: "San Francisco", compensation: "$180K - $375K" },
            { title: "Consumer AI Lifecycle Product and Marketing Leader", location: "San Francisco / Remote (US)", compensation: "$140K - $225K" },
          ],
        },
        {
          slug: "jenfi",
          name: "Jenfi",
          tagline: "Revenue-based financing for digital businesses in Asia",
          batch: "Winter 2020",
          founded: "2019",
          status: "Active",
          teamSize: 18,
          location: "Singapore",
          primaryPartner: null,
          website: "https://jenfi.com",
          industries: ["Fintech", "B2B", "Credit"],
          founders: [
            { name: "Jeffrey Liu", role: "Co-Founder", profileUrl: "https://www.ycombinator.com/companies/jenfi" },
            { name: "Justin Louie", role: "Co-Founder", profileUrl: "https://www.ycombinator.com/companies/jenfi" },
          ],
          latestNews: "Growth capital provider for digital commerce and SaaS businesses across Southeast Asia.",
          sourceUrl: "https://www.ycombinator.com/companies/jenfi",
          jobs: [],
        },
        {
          slug: "brickanta",
          name: "Brickanta",
          tagline: "Construction x AI",
          batch: "Active",
          founded: "2024",
          status: "Active",
          teamSize: null,
          location: "Stockholm / Remote Europe",
          primaryPartner: null,
          website: null,
          industries: ["Construction", "AI"],
          founders: [],
          latestNews: "Hiring forward-deployed construction engineers across Europe.",
          sourceUrl: "https://www.ycombinator.com/companies/brickanta",
          jobs: [
            { title: "Forward Deployed Construction Engineer (France)", location: "Remote, France (onboarding in Stockholm)", compensation: "Part-time to start" },
          ],
        },
        {
          slug: "compose-ai",
          name: "Compose.ai",
          tagline: "AI-powered typing automation across websites and apps",
          batch: "Active",
          founded: "2020",
          status: "Active",
          teamSize: null,
          location: "Remote",
          primaryPartner: null,
          website: "https://compose.ai",
          industries: ["Productivity", "AI"],
          founders: [],
          latestNews: "Hiring frontend engineering talent.",
          sourceUrl: "https://www.ycombinator.com/companies/compose-ai",
          jobs: [
            { title: "Senior Frontend Engineer", location: "Remote", compensation: null },
          ],
        },
      ],
    },
  },
  {
    server: {
      slug: "ollama",
      targetUrl: "https://ollama.com/library",
      domain: "ollama.com",
      title: "Ollama Model Registry MCP",
      description: "Query live local LLM model specs, quantization formats (Q4_K_M), parameter sizes, licenses, and exact ollama run commands.",
      isPreset: true,
      tools: OLLAMA_TOOLS,
      alexandriaTools: [],
      skippedAuthRoutes: 1,
      skillMarkdown: buildGeneratedSkillMarkdown({
        slug: "ollama",
        title: "Ollama Model Registry MCP",
        targetUrl: "https://ollama.com/library",
        domain: "ollama.com",
        tools: OLLAMA_TOOLS,
        alexandriaTools: [],
      }),
      verificationReceipt: {
        verifiedAt: SEEDED_AT,
        totalCreditsUsed: 2,
        scrapeIds: ["01a277c9-cb2f-760f-93fd-147819182e26"],
        mappedUrlsCount: 5,
        verifiedToolsCount: 3,
        droppedToolsCount: 0,
        skippedAuthRoutes: 1,
        alexandriaMatchCount: 0,
        stages: [
          { stage: "map", label: "Map Topology", status: "passed", detail: "Mapped /library/<model>, /tags, and /blobs routes via firecrawl_map.", durationMs: 690 },
          { stage: "alexandria_check", label: "Alexandria & Auth Check", status: "skipped", detail: "No native Alexandria domainTool; skipped 1 /signin route.", durationMs: 360 },
          { stage: "verify_gate", label: "Live Verification Gate", status: "passed", detail: "3/3 tools verified on qwen3-coder:30b (qwen3moe, Q4_K_M, 19GB, Apache-2.0).", durationMs: 920 },
          { stage: "deploy", label: "Remote MCP Ready", status: "passed", detail: "Streamable HTTP JSON-RPC live at /mcp/ollama.", durationMs: 28 },
        ],
      },
      creditsUsed: 2,
      monitorId: null,
      status: "verified",
      version: 1,
      lastHealedAt: null,
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    },
    snapshots: {
      models: [
        {
          family: "qwen3-coder",
          modelTag: "qwen3-coder:30b",
          summary: "Alibaba's performant long context models for agentic and coding tasks.",
          downloads: "12M",
          architecture: "qwen3moe",
          parameters: "30.5B (3.3B active)",
          quantization: "Q4_K_M",
          size: "19GB",
          contextWindow: "256K native (1M extrapolated)",
          license: "Apache License 2.0",
          runCommand: "ollama run qwen3-coder:30b",
          tags: [
            { tag: "qwen3-coder:30b", size: "19GB", quantization: "Q4_K_M", notes: "Local developer laptop/workstation" },
            { tag: "qwen3-coder:480b", size: "250GB+ memory", quantization: "Q4_K_M", notes: "Requires 250GB unified memory" },
            { tag: "qwen3-coder:480b-cloud", size: "Cloud hosted", quantization: "Full", notes: "Ollama cloud endpoint" },
          ],
          sourceUrl: "https://ollama.com/library/qwen3-coder:30b",
        },
        {
          family: "qwen4",
          modelTag: "qwen4:35b-a3b-q4_K_M",
          summary: "Qwen4-35B-A3B fast open MoE model from Alibaba built for long multi-step coding and agent workflows.",
          downloads: "Live 2026 release",
          architecture: "qwen4moe",
          parameters: "35B (A3B active)",
          quantization: "Q4_K_M",
          size: "21GB",
          contextWindow: "256K",
          license: "Apache License 2.0",
          runCommand: "ollama run qwen4:35b-a3b-q4_K_M",
          tags: [{ tag: "qwen4:35b-a3b-q4_K_M", size: "21GB", quantization: "Q4_K_M", notes: "Balanced coding & agent quantization" }],
          sourceUrl: "https://ollama.com/library/qwen4:35b-a3b-q4_K_M",
        },
        {
          family: "glm-4.7-flash",
          modelTag: "glm-4.7-flash",
          summary: "Strongest model in the 30B class for lightweight local deployment balancing speed and efficiency.",
          downloads: "Live 2026 release",
          architecture: "glm4",
          parameters: "30B class",
          quantization: "Q4_K_M",
          size: "18GB",
          contextWindow: "128K",
          license: "Open weights",
          runCommand: "ollama run glm-4.7-flash",
          tags: [{ tag: "glm-4.7-flash", size: "18GB", quantization: "Q4_K_M", notes: "Default lightweight tag" }],
          sourceUrl: "https://ollama.com/library/glm-4.7-flash",
        },
        {
          family: "clef-flash",
          modelTag: "clef-flash",
          summary: "9B multimodal model that turns a state and a schema of typed questions into structured decisions.",
          downloads: "Live 2026 release",
          architecture: "multimodal-9b",
          parameters: "9B",
          quantization: "Q4_K_M",
          size: "6.1GB",
          contextWindow: "64K",
          license: "Open weights",
          runCommand: "ollama run clef-flash",
          tags: [{ tag: "clef-flash", size: "6.1GB", quantization: "Q4_K_M", notes: "Structured multimodal decisions" }],
          sourceUrl: "https://ollama.com/library/clef-flash/tags",
        },
        {
          family: "nemotron",
          modelTag: "nemotron",
          summary: "Llama-3.1-Nemotron-70B-Instruct customized by NVIDIA for instruction helpfulness.",
          downloads: "Popular",
          architecture: "llama",
          parameters: "70B",
          quantization: "Q4_K_M",
          size: "43GB",
          contextWindow: "128K",
          license: "NVIDIA Open Model",
          runCommand: "ollama run nemotron",
          tags: [{ tag: "nemotron:70b", size: "43GB", quantization: "Q4_K_M", notes: "70B instruct weights" }],
          sourceUrl: "https://ollama.com/library/nemotron",
        },
      ],
    },
  },
  {
    server: {
      slug: "astral",
      targetUrl: "https://docs.astral.sh",
      domain: "docs.astral.sh",
      title: "Astral Toolchain Docs MCP (uv, ruff, ty)",
      description: "Query live Astral CLI references and guides for uv, ruff, and ty so coding agents never hallucinate outdated Python tooling.",
      isPreset: true,
      tools: ASTRAL_TOOLS,
      alexandriaTools: [],
      skippedAuthRoutes: 0,
      skillMarkdown: buildGeneratedSkillMarkdown({
        slug: "astral",
        title: "Astral Toolchain Docs MCP (uv, ruff, ty)",
        targetUrl: "https://docs.astral.sh",
        domain: "docs.astral.sh",
        tools: ASTRAL_TOOLS,
        alexandriaTools: [],
      }),
      verificationReceipt: {
        verifiedAt: SEEDED_AT,
        totalCreditsUsed: 2,
        scrapeIds: ["firecrawl-scrape-astral-uv-cli"],
        mappedUrlsCount: 5,
        verifiedToolsCount: 3,
        droppedToolsCount: 0,
        skippedAuthRoutes: 0,
        alexandriaMatchCount: 0,
        stages: [
          { stage: "map", label: "Map Topology", status: "passed", detail: "Mapped /uv/reference/cli, /uv/guides/projects, /uv/concepts/build-backend, and /ty/suppression.", durationMs: 640 },
          { stage: "alexandria_check", label: "Alexandria & Auth Check", status: "skipped", detail: "Static public docs with 0 auth walls; compiled direct read-only extractors.", durationMs: 310 },
          { stage: "verify_gate", label: "Live Verification Gate", status: "passed", detail: "3/3 tools verified; 21 uv CLI commands indexed from docs.astral.sh/uv/reference/cli/.", durationMs: 1050 },
          { stage: "deploy", label: "Remote MCP Ready", status: "passed", detail: "Streamable HTTP JSON-RPC live at /mcp/astral.", durationMs: 25 },
        ],
      },
      creditsUsed: 2,
      monitorId: null,
      status: "verified",
      version: 1,
      lastHealedAt: null,
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    },
    snapshots: {
      uvCommands: [
        { command: "uv auth", description: "Manage authentication", url: "https://docs.astral.sh/uv/reference/cli/#uv-auth" },
        { command: "uv run", description: "Run a command or script", url: "https://docs.astral.sh/uv/reference/cli/#uv-run" },
        { command: "uv init", description: "Create a new project", url: "https://docs.astral.sh/uv/reference/cli/#uv-init" },
        { command: "uv add", description: "Add dependencies to the project", url: "https://docs.astral.sh/uv/reference/cli/#uv-add" },
        { command: "uv remove", description: "Remove dependencies from the project", url: "https://docs.astral.sh/uv/reference/cli/#uv-remove" },
        { command: "uv version", description: "Read or update the project's version", url: "https://docs.astral.sh/uv/reference/cli/#uv-version" },
        { command: "uv sync", description: "Update the project's environment", url: "https://docs.astral.sh/uv/reference/cli/#uv-sync" },
        { command: "uv lock", description: "Update the project's lockfile", url: "https://docs.astral.sh/uv/reference/cli/#uv-lock" },
        { command: "uv export", description: "Export the project's lockfile to an alternate format", url: "https://docs.astral.sh/uv/reference/cli/#uv-export" },
        { command: "uv tree", description: "Display the project's dependency tree", url: "https://docs.astral.sh/uv/reference/cli/#uv-tree" },
        { command: "uv format", description: "Format Python code in the project", url: "https://docs.astral.sh/uv/reference/cli/#uv-format" },
        { command: "uv check", description: "Run checks on the project", url: "https://docs.astral.sh/uv/reference/cli/#uv-check" },
        { command: "uv audit", description: "Audit the project's dependencies", url: "https://docs.astral.sh/uv/reference/cli/#uv-audit" },
        { command: "uv tool", description: "Run and install commands provided by Python packages", url: "https://docs.astral.sh/uv/reference/cli/#uv-tool" },
        { command: "uv python", description: "Manage Python versions and installations", url: "https://docs.astral.sh/uv/reference/cli/#uv-python" },
        { command: "uv pip", description: "Manage Python packages with a pip-compatible interface", url: "https://docs.astral.sh/uv/reference/cli/#uv-pip" },
        { command: "uv venv", description: "Create a virtual environment", url: "https://docs.astral.sh/uv/reference/cli/#uv-venv" },
        { command: "uv build", description: "Build Python packages into source distributions and wheels", url: "https://docs.astral.sh/uv/reference/cli/#uv-build" },
        { command: "uv publish", description: "Upload distributions to an index", url: "https://docs.astral.sh/uv/reference/cli/#uv-publish" },
        { command: "uv workspace", description: "Inspect uv workspaces", url: "https://docs.astral.sh/uv/reference/cli/#uv-workspace" },
        { command: "uv cache", description: "Manage uv's cache", url: "https://docs.astral.sh/uv/reference/cli/#uv-cache" },
      ],
      guides: [
        {
          tool: "uv",
          path: "uv/guides/projects",
          title: "Working on projects | uv",
          url: "https://docs.astral.sh/uv/guides/projects",
          summary: "Create and manage Python projects with pyproject.toml, uv add, uv lock, uv sync, and uv run.",
        },
        {
          tool: "uv",
          path: "uv/concepts/build-backend",
          title: "Build backend | uv",
          url: "https://docs.astral.sh/uv/concepts/build-backend",
          summary: "Astral's native uv build backend for pure Python packages and workspaces.",
        },
        {
          tool: "uv",
          path: "uv/pip/packages",
          title: "Managing packages | uv",
          url: "https://docs.astral.sh/uv/pip/packages",
          summary: "Drop-in pip-compatible interface via uv pip install, compile, and sync.",
        },
        {
          tool: "ty",
          path: "ty/suppression",
          title: "Suppression | ty",
          url: "https://docs.astral.sh/ty/suppression",
          summary: "Suppress diagnostics cleanly in ty, Astral's extremely fast Rust-based Python type checker.",
        },
        {
          tool: "ruff",
          path: "ruff/rules",
          title: "Rules | Ruff",
          url: "https://docs.astral.sh/ruff/rules",
          summary: "Over 800 built-in lint rules and formatting checks implemented in Rust.",
        },
      ],
    },
  },
  {
    server: {
      slug: "arena",
      targetUrl: "https://arena.ai/leaderboard",
      domain: "arena.ai",
      title: "Arena AI Leaderboards MCP",
      description: "Query live human-voted Agent Arena Pareto Frontier rankings, Coding/Work/Alignment indexes, cost per task, and new model releases.",
      isPreset: true,
      tools: ARENA_TOOLS,
      alexandriaTools: [],
      skippedAuthRoutes: 0,
      skillMarkdown: buildGeneratedSkillMarkdown({
        slug: "arena",
        title: "Arena AI Leaderboards MCP",
        targetUrl: "https://arena.ai/leaderboard",
        domain: "arena.ai",
        tools: ARENA_TOOLS,
        alexandriaTools: [],
      }),
      verificationReceipt: {
        verifiedAt: SEEDED_AT,
        totalCreditsUsed: 2,
        scrapeIds: ["01a277c9-ccf4-71bc-846a-e40aaeb0f577"],
        mappedUrlsCount: 5,
        verifiedToolsCount: 3,
        droppedToolsCount: 0,
        skippedAuthRoutes: 0,
        alexandriaMatchCount: 0,
        stages: [
          { stage: "map", label: "Map Topology", status: "passed", detail: "Mapped /leaderboard, /leaderboard/agent, /video/image-to-video, and /video/video-edit.", durationMs: 740 },
          { stage: "alexandria_check", label: "Alexandria & Auth Check", status: "skipped", detail: "Public leaderboard HTML table verified (392,655,558 total sessions).", durationMs: 390 },
          { stage: "verify_gate", label: "Live Verification Gate", status: "passed", detail: "3/3 tools verified against Dec 15, 2026 Pareto Frontier Top 15 table (1 credit).", durationMs: 980 },
          { stage: "deploy", label: "Remote MCP Ready", status: "passed", detail: "Streamable HTTP JSON-RPC live at /mcp/arena.", durationMs: 30 },
        ],
      },
      creditsUsed: 2,
      monitorId: null,
      status: "verified",
      version: 1,
      lastHealedAt: null,
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    },
    snapshots: {
      totalSessions: "392,655,558",
      agent: [
        { rank: 1, model: "Claude Fable 5.2 (Max)", indexScore: 1431, costPerTask: "$10.99", timePerTask: "24.8 min", onParetoFrontier: true },
        { rank: 2, model: "GPT-6.3 Astra (Max)", indexScore: 1385, costPerTask: "$4.00", timePerTask: "N/A", onParetoFrontier: true },
        { rank: 3, model: "Claude Opus 5.5 (Max)", indexScore: 1361, costPerTask: "$7.93", timePerTask: "20.9 min", onParetoFrontier: false },
        { rank: 4, model: "Gemini 4 Neon (xHigh)", indexScore: 1318, costPerTask: "$2.56", timePerTask: "10.1 min", onParetoFrontier: true },
        { rank: 5, model: "Gemini 4 Carbon (High)", indexScore: 1309, costPerTask: "$2.23", timePerTask: "12.6 min", onParetoFrontier: true },
        { rank: 6, model: "Claude Opus 5.5 (High)", indexScore: 1283, costPerTask: "$2.38", timePerTask: "5 min", onParetoFrontier: false },
        { rank: 7, model: "Claude Fable 5.1 (Max)", indexScore: 1278, costPerTask: "$9.13", timePerTask: "13.2 min", onParetoFrontier: false },
        { rank: 8, model: "Claude Sonnet 5.5 (Max)", indexScore: 1276, costPerTask: "$4.91", timePerTask: "22.7 min", onParetoFrontier: false },
        { rank: 9, model: "Gemini 4 Hydrogen (xHigh)", indexScore: 1266, costPerTask: "$1.52", timePerTask: "6.9 min", onParetoFrontier: true },
        { rank: 10, model: "GPT-6 Astra (Max)", indexScore: 1261, costPerTask: "$6.72", timePerTask: "13.3 min", onParetoFrontier: false },
        { rank: 11, model: "GPT-6.1 Terra (Max)", indexScore: 1237, costPerTask: "$0.97", timePerTask: "11.3 min", onParetoFrontier: true },
        { rank: 12, model: "GPT-6.1 Sol (Max)", indexScore: 1236, costPerTask: "$1.16", timePerTask: "12 min", onParetoFrontier: false },
        { rank: 13, model: "GPT-6.2 Astra (Max)", indexScore: 1231, costPerTask: "$3.60", timePerTask: "12.6 min", onParetoFrontier: false },
        { rank: 14, model: "Gemini 4 Argon (High)", indexScore: 1227, costPerTask: "$1.23", timePerTask: "8.9 min", onParetoFrontier: false },
        { rank: 15, model: "Claude Sonnet 5.5 (High)", indexScore: 1212, costPerTask: "$1.01", timePerTask: "3 min", onParetoFrontier: false },
      ],
      coding: [
        { rank: 1, model: "Claude Fable 5.2", indexScore: 1461 },
        { rank: 2, model: "GPT-6.3 Astra", indexScore: 1439 },
        { rank: 3, model: "Claude Opus 5.5 (Max)", indexScore: 1389 },
      ],
      work: [
        { rank: 1, model: "Claude Fable 5.2", indexScore: 1422 },
        { rank: 2, model: "GPT-6.3 Astra", indexScore: 1402 },
        { rank: 3, model: "Claude Opus 5.5 (Max)", indexScore: 1338 },
      ],
      alignment: [
        { rank: 1, model: "OpenAI", indexScore: 85.2 },
        { rank: 2, model: "Moonshot", indexScore: 77.6 },
        { rank: 3, model: "Amazon", indexScore: 77.0 },
      ],
      newReleases: [
        { model: "DeepSeek-V4.1-Flash-20261214", category: "WebDev", rank: 14, url: "https://arena.ai/leaderboard/code/webdev" },
        { model: "MAI-Code-2.1", category: "WebDev", rank: 14, url: "https://arena.ai/leaderboard/code/webdev" },
        { model: "MiniMax-M4", category: "WebDev", rank: 13, url: "https://arena.ai/leaderboard/code/webdev" },
      ],
    },
  },
  {
    server: {
      slug: "federal-register",
      targetUrl: "https://www.federalregister.gov",
      domain: "www.federalregister.gov",
      title: "US Federal Register MCP (Alexandria-Bound)",
      description: "Query live US federal rules, presidential documents, and open public comment deadlines, auto-bound to 5 native Firecrawl Alexandria contracts.",
      isPreset: true,
      tools: FEDERAL_TOOLS,
      alexandriaTools: FEDERAL_ALEXANDRIA_TOOLS,
      skippedAuthRoutes: 0,
      skillMarkdown: buildGeneratedSkillMarkdown({
        slug: "federal-register",
        title: "US Federal Register MCP (Alexandria-Bound)",
        targetUrl: "https://www.federalregister.gov",
        domain: "www.federalregister.gov",
        tools: FEDERAL_TOOLS,
        alexandriaTools: FEDERAL_ALEXANDRIA_TOOLS,
      }),
      verificationReceipt: {
        verifiedAt: SEEDED_AT,
        totalCreditsUsed: 2,
        scrapeIds: ["01a277c9-cfb4-72cf-b471-9f813c35ad92"],
        mappedUrlsCount: 5,
        verifiedToolsCount: 3,
        droppedToolsCount: 0,
        skippedAuthRoutes: 0,
        alexandriaMatchCount: 5,
        stages: [
          { stage: "map", label: "Map Topology", status: "passed", detail: "Mapped /documents/* and discovered native /api/v1/documents/*.json routes.", durationMs: 710 },
          { stage: "alexandria_check", label: "Alexandria Auto-Bind", status: "matched", detail: "Matched 5 native Alexandria contracts (federalregister-gov + firecrawl-gov-index).", durationMs: 420 },
          { stage: "verify_gate", label: "Live Verification Gate", status: "passed", detail: "3/3 tools verified against Dec 14, 2026 Federal Register JSON payload (1 credit).", durationMs: 890 },
          { stage: "deploy", label: "Remote MCP + Skill Ready", status: "passed", detail: "Streamable HTTP MCP live at /mcp/federal-register + Alexandria SKILL.md ready.", durationMs: 24 },
        ],
      },
      creditsUsed: 2,
      monitorId: null,
      status: "verified",
      version: 1,
      lastHealedAt: null,
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    },
    snapshots: {
      documents: [
        {
          documentNumber: "2026-25444",
          title: "Providing an Order of Succession Within the Department of Justice",
          type: "PRESDOCU",
          typeLabel: "Presidential Document",
          publicationDate: "2026-12-14",
          agencies: ["Executive Office of the President"],
          htmlUrl: "https://www.federalregister.gov/documents/2026/12/14/2026-25444/providing-an-order-of-succession-within-the-department-of-justice",
          pdfUrl: "https://www.govinfo.gov/content/pkg/FR-2026-12-14/pdf/2026-25444.pdf",
          commentCloseDate: null,
          alexandriaRef: "@federalregister-gov/government-publication/get_document",
        },
        {
          documentNumber: "2026-25405",
          title: "Sunshine Act Meetings",
          type: "NOTICE",
          typeLabel: "Notice",
          publicationDate: "2026-12-14",
          agencies: ["Securities and Exchange Commission"],
          htmlUrl: "https://www.federalregister.gov/documents/2026/12/14/2026-25405/sunshine-act-meetings",
          pdfUrl: "https://www.govinfo.gov/content/pkg/FR-2026-12-14/pdf/2026-25405.pdf",
          commentCloseDate: null,
          alexandriaRef: "@federalregister-gov/government-publication/get_document",
        },
        {
          documentNumber: "2026-25259",
          title: "New Build Capacity 2032 Environmental Impact Statement",
          type: "NOTICE",
          typeLabel: "Notice (Open Public Comment)",
          publicationDate: "2026-12-11",
          agencies: ["Tennessee Valley Authority"],
          htmlUrl: "https://www.federalregister.gov/documents/2026/12/11/2026-25259/new-build-capacity-2032-environmental-impact-statement",
          pdfUrl: "https://www.govinfo.gov/content/pkg/FR-2026-12-11/pdf/2026-25259.pdf",
          commentCloseDate: "2027-01-29",
          alexandriaRef: "@federalregister-gov/government-publication/search_documents",
        },
        {
          documentNumber: "2026-19284",
          title: "Agency Information Collection Activities; Submission for Office of Management and Budget Review",
          type: "NOTICE",
          typeLabel: "Notice (Comment Closed)",
          publicationDate: "2026-09-21",
          agencies: ["Food and Drug Administration"],
          htmlUrl: "https://www.federalregister.gov/documents/2026/09/21/2026-19284/agency-information-collection-activities-submission-for-office-of-management-and-budget-review",
          pdfUrl: "https://www.govinfo.gov/content/pkg/FR-2026-09-21/pdf/2026-19284.pdf",
          commentCloseDate: "2026-10-21",
          alexandriaRef: "@federalregister-gov/government-publication/search_documents",
        },
      ],
    },
  },
];

export const PRESET_MAP = new Map<string, PresetSeedBundle>(
  PRESET_BUNDLES.map((bundle) => [bundle.server.slug, bundle])
);

const BOOTSTRAP_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS mcp_servers (
    slug TEXT PRIMARY KEY, target_url TEXT NOT NULL, domain TEXT NOT NULL, title TEXT NOT NULL,
    description TEXT NOT NULL, is_preset INTEGER NOT NULL DEFAULT 0, tools_json TEXT NOT NULL,
    alexandria_tools_json TEXT NOT NULL DEFAULT '[]', skipped_auth_routes INTEGER NOT NULL DEFAULT 0,
    skill_markdown TEXT NOT NULL, verification_receipt_json TEXT NOT NULL, credits_used INTEGER NOT NULL DEFAULT 0,
    monitor_id TEXT, status TEXT NOT NULL DEFAULT 'verified', version INTEGER NOT NULL DEFAULT 1,
    last_healed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tool_cache (
    cache_key TEXT PRIMARY KEY, slug TEXT NOT NULL, tool_name TEXT NOT NULL, args_json TEXT NOT NULL,
    result_json TEXT NOT NULL, scrape_id TEXT, execution_mode TEXT NOT NULL, credits_used INTEGER NOT NULL DEFAULT 0,
    cached_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS drift_events (
    id TEXT PRIMARY KEY, slug TEXT NOT NULL, trigger_source TEXT NOT NULL, monitor_check_id TEXT,
    payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', defer_reason TEXT, diff_summary TEXT,
    attempts INTEGER NOT NULL DEFAULT 0, heal_depth INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, processed_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS credit_ledger (
    id TEXT PRIMARY KEY, day_utc TEXT NOT NULL, trigger_source TEXT NOT NULL, slug TEXT NOT NULL,
    endpoint TEXT NOT NULL, credits_used INTEGER NOT NULL, used_byok INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS visitor_trial_usage (
    reservation_id TEXT PRIMARY KEY, day_utc TEXT NOT NULL, visitor_hash TEXT NOT NULL,
    credits_used INTEGER NOT NULL, created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_visitor_trial_day_hash ON visitor_trial_usage (day_utc, visitor_hash)`,
];

export async function ensurePresetsSeeded(db: D1Database): Promise<void> {
  // Ensure schema tables exist even on a freshly auto-provisioned empty D1 database.
  for (const ddl of BOOTSTRAP_STATEMENTS) {
    await db.prepare(ddl).run();
  }

  const existing = await db
    .prepare("SELECT COUNT(*) as cnt FROM mcp_servers WHERE is_preset = 1")
    .first<{ cnt: number }>();

  if (existing && existing.cnt >= PRESET_BUNDLES.length) {
    return;
  }

  for (const { server } of PRESET_BUNDLES) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO mcp_servers (
          slug, target_url, domain, title, description, is_preset,
          tools_json, alexandria_tools_json, skipped_auth_routes,
          skill_markdown, verification_receipt_json, credits_used,
          monitor_id, status, version, last_healed_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        server.slug,
        server.targetUrl,
        server.domain,
        server.title,
        server.description,
        1,
        JSON.stringify(server.tools),
        JSON.stringify(server.alexandriaTools),
        server.skippedAuthRoutes,
        server.skillMarkdown,
        JSON.stringify(server.verificationReceipt),
        server.creditsUsed,
        server.monitorId,
        server.status,
        server.version,
        server.lastHealedAt,
        server.createdAt,
        server.updatedAt
      )
      .run();

    await db
      .prepare(
        `INSERT OR IGNORE INTO credit_ledger (
          id, day_utc, trigger_source, slug, endpoint, credits_used, used_byok, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        `seed-${server.slug}`,
        SEEDED_AT.slice(0, 10),
        "preset_seed",
        server.slug,
        "/v2/map+/v2/scrape",
        server.creditsUsed,
        0,
        SEEDED_AT
      )
      .run();
  }
}
