export interface WorkerEnv
  extends Omit<Env, "DAILY_HOSTED_CREDIT_CAP" | "PER_VISITOR_DAILY_CREDIT_CAP" | "PUBLIC_BASE_URL"> {
  DAILY_HOSTED_CREDIT_CAP?: string;
  PER_VISITOR_DAILY_CREDIT_CAP?: string;
  PUBLIC_BASE_URL?: string;
  FIRECRAWL_API_KEY?: string;
  WEBHOOK_HMAC_SECRET?: string;
}

export interface JsonSchemaProperty {
  type: "string" | "number" | "boolean" | "array";
  description: string;
  enum?: string[];
  default?: string | number | boolean;
  items?: { type: string };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  routeTemplate: string;
  mode: "scrape" | "map" | "json_api" | "alexandria_bridge";
  sampleArgs: Record<string, unknown>;
  inputSchema: {
    type: "object";
    properties: Record<string, JsonSchemaProperty>;
    required?: string[];
    additionalProperties: false;
  };
  annotations: {
    readOnlyHint: true;
    destructiveHint: false;
    idempotentHint: true;
    openWorldHint: true;
  };
  verified: boolean;
  verificationNote: string;
}

export interface AlexandriaToolBinding {
  provider: string;
  capability: string;
  skillRef: string;
  description: string;
  exampleRequest?: Record<string, unknown>;
}

export interface VerificationStage {
  stage: "map" | "alexandria_check" | "verify_gate" | "deploy";
  label: string;
  status: "passed" | "matched" | "skipped" | "gated";
  detail: string;
  durationMs: number;
}

export interface VerificationReceipt {
  verifiedAt: string;
  totalCreditsUsed: number;
  scrapeIds: string[];
  mappedUrlsCount: number;
  verifiedToolsCount: number;
  droppedToolsCount: number;
  skippedAuthRoutes: number;
  alexandriaMatchCount: number;
  stages: VerificationStage[];
}

export type PresetCategory = "llms" | "fintech" | "tech-news" | "markets";

export const CATEGORY_LABELS: Record<PresetCategory, string> = {
  llms: "LLMs & Benchmarks",
  fintech: "Fintech & Regulation",
  "tech-news": "AI & Tech News",
  markets: "Global Markets & Macro",
};

export const PRESET_CATEGORY_BY_SLUG: Record<string, PresetCategory> = {
  arena: "llms",
  ollama: "llms",
  vllm: "llms",
  bis: "fintech",
  ecb: "fintech",
  hkma: "fintech",
  lobsters: "tech-news",
  ycombinator: "tech-news",
  astral: "tech-news",
  "federal-reserve": "markets",
  "nasdaq-trader": "markets",
  "federal-register": "markets",
};

export interface CompiledServer {
  slug: string;
  targetUrl: string;
  domain: string;
  title: string;
  description: string;
  isPreset: boolean;
  category?: PresetCategory | null;
  tools: McpToolDefinition[];
  alexandriaTools: AlexandriaToolBinding[];
  skippedAuthRoutes: number;
  skillMarkdown: string;
  verificationReceipt: VerificationReceipt;
  creditsUsed: number;
  monitorId: string | null;
  status: "verified" | "gated_boundary" | "drifted";
  version: number;
  lastHealedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ServerRow {
  slug: string;
  target_url: string;
  domain: string;
  title: string;
  description: string;
  is_preset: number;
  tools_json: string;
  alexandria_tools_json: string;
  skipped_auth_routes: number;
  skill_markdown: string;
  verification_receipt_json: string;
  credits_used: number;
  monitor_id: string | null;
  status: string;
  version: number;
  last_healed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ToolCallReceipt {
  slug: string;
  tool: string;
  executionMode: "live_firecrawl" | "verified_snapshot_cache";
  creditsUsed: number;
  scrapeId: string | null;
  sourceUrl: string;
  fetchedAt: string;
  alexandriaRef: string | null;
  hint?: string;
}

export interface ToolExecutionPayload {
  ok: boolean;
  data: Record<string, unknown>;
  receipt: ToolCallReceipt;
}

export interface DriftEventRow {
  id: string;
  slug: string;
  trigger_source: string;
  monitor_check_id: string | null;
  payload_json: string;
  status: string;
  defer_reason: string | null;
  diff_summary: string | null;
  attempts: number;
  heal_depth: number;
  created_at: string;
  processed_at: string | null;
}

export function rowToCompiledServer(row: ServerRow): CompiledServer {
  return {
    slug: row.slug,
    targetUrl: row.target_url,
    domain: row.domain,
    title: row.title,
    description: row.description,
    isPreset: row.is_preset === 1,
    category: PRESET_CATEGORY_BY_SLUG[row.slug] ?? null,
    tools: JSON.parse(row.tools_json) as McpToolDefinition[],
    alexandriaTools: JSON.parse(row.alexandria_tools_json) as AlexandriaToolBinding[],
    skippedAuthRoutes: row.skipped_auth_routes,
    skillMarkdown: row.skill_markdown,
    verificationReceipt: JSON.parse(row.verification_receipt_json) as VerificationReceipt,
    creditsUsed: row.credits_used,
    monitorId: row.monitor_id,
    status: row.status as CompiledServer["status"],
    version: row.version,
    lastHealedAt: row.last_healed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
