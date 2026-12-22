import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error Browser ESM helper without TypeScript declarations
import { isHostedProductionHost, sanitizeTargetHost, sanitizeText } from "../public/ga4.js";

describe("URL2MCP GA4 instrumentation", () => {
  it("loads /ga4.js from public/index.html with the unified Measurement ID", () => {
    const html = readFileSync(resolve(process.cwd(), "public/index.html"), "utf8");
    const ga4 = readFileSync(resolve(process.cwd(), "public/ga4.js"), "utf8");
    expect(html).toContain('<script type="module" src="/ga4.js"></script>');
    expect(ga4).toContain("G-JKEV22J6J2");
    expect(ga4).toContain("devinpei.com");
  });

  it("redacts Firecrawl API keys, rejects IP literals, and gates remote loading to url2mcp.devinpei.com", () => {
    expect(sanitizeText("using fc-1234567890abcdef token")).not.toContain("fc-1234567890abcdef");
    expect(sanitizeText("https://example.org/?contact=alice%40example.org")).not.toContain("alice");
    expect(sanitizeTargetHost("https://docs.astral.sh/uv/?secret=123#hash")).toBe("docs.astral.sh");
    expect(sanitizeTargetHost("https://203.0.113.42/")).toBe("invalid");
    expect(sanitizeTargetHost("https://[::1]/")).toBe("invalid");
    expect(sanitizeTargetHost("https://user:pass@example.com/private")).toBe("invalid");
    expect(sanitizeTargetHost("http://insecure.example.com")).toBe("invalid");
    expect(isHostedProductionHost("url2mcp.devinpei.com", "https:")).toBe(true);
    expect(isHostedProductionHost("mcp.example.org", "https:")).toBe(false);
    expect(isHostedProductionHost("url2mcp.devinpei.com", "http:")).toBe(false);
  });
});
