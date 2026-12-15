const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "instance-data",
]);

const BLOCKED_SUFFIXES = [".local", ".internal", ".localhost", ".arpa", ".lan"];

export const RESERVED_SLUGS = new Set([
  "drain",
  "healthz",
  "telemetry",
  "servers",
  "compile",
  "heal",
  "api",
  "mcp",
  "skill",
  "cli",
  "hub",
  "llms",
  "fintech",
  "tech-news",
  "markets",
]);

const AUTH_ROUTE_SEGMENTS = [
  "/login",
  "/log-in",
  "/signin",
  "/sign-in",
  "/signup",
  "/sign-up",
  "/register",
  "/auth",
  "/oauth",
  "/sso",
  "/account",
  "/settings",
  "/billing",
  "/checkout",
  "/cart",
  "/admin",
  "/wp-admin",
  "/dashboard/private",
];

const GATED_MARKERS = [
  "cf-turnstile",
  "challenges.cloudflare.com",
  "g-recaptcha",
  "hcaptcha.com",
  "verify you are human",
  "attention required! | cloudflare",
  "just a moment...",
  "checking your browser before accessing",
  "please complete the security check",
  "subscribe to continue reading",
  "sign in to continue",
];

export type UrlValidationResult =
  | {
      ok: true;
      url: URL;
      normalizedUrl: string;
      domain: string;
      suggestedSlug: string;
    }
  | {
      ok: false;
      error: string;
    };

function isIpLiteral(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (bare.includes(":")) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare)) return true;
  if (/^0x[0-9a-f]+$/i.test(bare)) return true;
  if (/^\d+$/.test(bare)) return true;
  return false;
}

export function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "site";
}

export function validatePublicTargetUrl(rawUrl: string): UrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: "Target URL is required." };
  }
  if (trimmed.length > 2048) {
    return { ok: false, error: "Target URL exceeds 2048 characters." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid URL format. Provide a full https:// URL." };
  }

  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      error: "Only public https:// URLs are supported (http, file, and custom schemes are rejected).",
    };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: "URLs with embedded credentials are not allowed." };
  }

  if (parsed.port && parsed.port !== "443") {
    return { ok: false, error: "Non-standard ports are blocked for SSRF safety." };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes(".")) {
    return { ok: false, error: "Hostname must be a fully qualified public domain." };
  }

  if (BLOCKED_HOSTNAMES.has(host)) {
    return { ok: false, error: `Hostname ${host} is blocked for SSRF protection.` };
  }

  for (const suffix of BLOCKED_SUFFIXES) {
    if (host.endsWith(suffix)) {
      return { ok: false, error: `Internal domain suffix ${suffix} is blocked.` };
    }
  }

  if (isIpLiteral(host)) {
    return {
      ok: false,
      error: "Raw IPv4/IPv6 literals are blocked. Provide a public HTTPS domain name.",
    };
  }

  const secretParamNameRe =
    /(?:^|[_-])(api[_-]?key|apikey|access[_-]?key|token|secret|password|passwd|pwd|auth|bearer|jwt|session|sig|signature)$/i;
  for (const [paramKey, paramVal] of parsed.searchParams.entries()) {
    if (secretParamNameRe.test(paramKey.trim()) || /^fc-[a-z0-9_-]{8,}$/i.test(paramVal.trim())) {
      return {
        ok: false,
        error: "URL query strings containing API keys, tokens, or secrets are blocked.",
      };
    }
  }

  parsed.hash = "";
  const normalizedUrl =
    parsed.toString().replace(/\/$/, "") === parsed.origin ? parsed.origin : parsed.toString();

  const rootLabel = host.replace(/^www\./, "").split(".")[0] ?? host;
  let suggestedSlug = sanitizeSlug(rootLabel);
  if (RESERVED_SLUGS.has(suggestedSlug)) {
    suggestedSlug = `${suggestedSlug}-site`;
  }

  return {
    ok: true,
    url: parsed,
    normalizedUrl,
    domain: host,
    suggestedSlug,
  };
}

export function isSameSiteUrl(candidateUrl: string, allowedDomain: string): boolean {
  try {
    const parsed = new URL(candidateUrl);
    if (parsed.protocol !== "https:") return false;
    const candidateHost = parsed.hostname.toLowerCase();
    const targetHost = allowedDomain.toLowerCase();
    const bareCandidate = candidateHost.replace(/^www\./, "");
    const bareTarget = targetHost.replace(/^www\./, "");
    return bareCandidate === bareTarget || bareCandidate.endsWith(`.${bareTarget}`);
  } catch {
    return false;
  }
}

export function isAuthOrRestrictedRoute(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const lowerPath = parsed.pathname.toLowerCase();
    return AUTH_ROUTE_SEGMENTS.some(
      (seg) => lowerPath === seg || lowerPath.startsWith(`${seg}/`) || lowerPath.includes(`${seg}.`)
    );
  } catch {
    return true;
  }
}

export function detectGatedBoundary(
  statusCode: number | undefined,
  body: string
): { gated: boolean; reason: string | null } {
  if (statusCode === 401 || statusCode === 403 || statusCode === 429 || statusCode === 451) {
    return {
      gated: true,
      reason: `Upstream returned HTTP ${statusCode} (protected or rate-limited boundary; URL2MCP never bypasses access controls).`,
    };
  }

  const lower = body.slice(0, 8000).toLowerCase();
  for (const marker of GATED_MARKERS) {
    if (lower.includes(marker)) {
      return {
        gated: true,
        reason: `Detected gated/CAPTCHA boundary ("${marker}"). URL2MCP halts cleanly instead of bypassing verification walls.`,
      };
    }
  }

  return { gated: false, reason: null };
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export async function verifyWebhookAuth(params: {
  secret: string;
  rawBody: string;
  firecrawlSignature: string | null;
  directToken: string | null;
}): Promise<boolean> {
  const { secret, rawBody, firecrawlSignature, directToken } = params;
  if (!secret) return true;

  const encoder = new TextEncoder();

  // 1. Firecrawl documented HMAC-SHA256 signing contract: X-Firecrawl-Signature: sha256=<hex>
  if (firecrawlSignature) {
    const trimmed = firecrawlSignature.trim();
    const providedHex = trimmed.toLowerCase().startsWith("sha256=")
      ? trimmed.slice(7).toLowerCase()
      : trimmed.toLowerCase();

    if (/^[0-9a-f]{64}$/.test(providedHex)) {
      const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody));
      const expectedHex = bytesToHex(new Uint8Array(mac));
      if (constantTimeEqualBytes(encoder.encode(expectedHex), encoder.encode(providedHex))) {
        return true;
      }
    }
  }

  // 2. Direct shared-secret header (X-URL2MCP-Webhook-Token) using SHA-256 constant-time comparison
  if (directToken) {
    const [expectedHash, providedHash] = await Promise.all([
      crypto.subtle.digest("SHA-256", encoder.encode(secret)),
      crypto.subtle.digest("SHA-256", encoder.encode(directToken)),
    ]);
    return constantTimeEqualBytes(new Uint8Array(expectedHash), new Uint8Array(providedHash));
  }

  return false;
}

export interface CallerKeyExtraction {
  provided: boolean;
  valid: boolean;
  key: string | null;
}

export function extractCallerFirecrawlKey(headers: Headers): CallerKeyExtraction {
  const explicitRaw = headers.get("x-firecrawl-api-key");
  if (explicitRaw !== null) {
    const trimmed = explicitRaw.trim();
    if (trimmed.length >= 8) {
      return { provided: true, valid: true, key: trimmed };
    }
    return { provided: true, valid: false, key: null };
  }

  const authRaw = headers.get("authorization");
  if (authRaw !== null && authRaw.trim().toLowerCase().startsWith("bearer ")) {
    const token = authRaw.trim().slice(7).trim();
    if (token.startsWith("fc-")) {
      if (token.length >= 8) {
        return { provided: true, valid: true, key: token };
      }
      return { provided: true, valid: false, key: null };
    }
  }

  return { provided: false, valid: false, key: null };
}

export async function computeAnonymousVisitorHash(
  headers: Headers,
  env: { WEBHOOK_HMAC_SECRET?: string; FIRECRAWL_API_KEY?: string },
  dayUtc: string
): Promise<string> {
  // Trust only Cloudflare's unforgeable CF-Connecting-IP header; never trust client-spoofable X-Forwarded-For.
  const rawIp = headers.get("cf-connecting-ip")?.trim() || "unidentified-client";
  const secretSeed = `${env.WEBHOOK_HMAC_SECRET || env.FIRECRAWL_API_KEY || "url2mcp-anon-trial"}:visitor:${dayUtc}`;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secretSeed),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(rawIp));
  return bytesToHex(new Uint8Array(mac).slice(0, 16));
}
