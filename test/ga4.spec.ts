import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error Browser ESM helper without TypeScript declarations
import { extractSafeToolName, initUrl2McpAnalytics, isHostedProductionHost, sanitizeTargetHost, sanitizeText } from "../public/ga4.js";

type ListenerFn = (event: Record<string, unknown>) => void;

interface MockBrowserHarness {
  windowObj: Record<string, unknown> & {
    dataLayer: Array<unknown>;
    fetch: (input: string, init?: { method?: string; body?: string }) => Promise<Response>;
  };
  dispatchDocument: (type: string, event: Record<string, unknown>) => void;
  setFetchResult: (payload: unknown, status?: number) => void;
  getEvents: (eventName?: string) => Array<{ name: string; params: Record<string, unknown> }>;
  MockSelectElement: new (id: string, value: string, ariaLabel?: string) => unknown;
}

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
const patchedGlobals = [
  "window",
  "document",
  "location",
  "history",
  "navigator",
  "HTMLSelectElement",
  "HTMLInputElement",
  "Element",
];

function defineGlobal(key: string, value: unknown) {
  if (!savedDescriptors.has(key)) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
  });
}

function restoreGlobals() {
  for (const key of patchedGlobals) {
    if (!savedDescriptors.has(key)) continue;
    const desc = savedDescriptors.get(key);
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete (globalThis as unknown as Record<string, unknown>)[key];
    }
  }
  savedDescriptors.clear();
}

function setupMockBrowser(): MockBrowserHarness {
  const docListeners = new Map<string, ListenerFn[]>();
  let nextPayload: unknown = {
    jsonrpc: "2.0",
    id: 1,
    result: { isError: false, structuredContent: { ok: true } },
  };
  let nextStatus = 200;

  class MockElement {
    id = "";
    getAttribute(_name: string): string | null {
      return null;
    }
  }
  class MockSelectElement extends MockElement {
    value: string;
    private ariaLabel: string;
    constructor(id: string, value: string, ariaLabel = "") {
      super();
      this.id = id;
      this.value = value;
      this.ariaLabel = ariaLabel;
    }
    override getAttribute(name: string) {
      return name === "aria-label" ? this.ariaLabel : null;
    }
  }
  class MockInputElement extends MockElement {
    type = "text";
  }

  const baseFetch = async () =>
    new Response(JSON.stringify(nextPayload), {
      status: nextStatus,
      headers: { "content-type": "application/json" },
    });

  const windowObj: MockBrowserHarness["windowObj"] = {
    dataLayer: [],
    fetch: baseFetch,
    addEventListener: () => {},
  };

  const documentObj = {
    referrer: "",
    title: "URL2MCP - Turn a public URL into an MCP server",
    head: { append: () => {} },
    querySelector: () => null,
    createElement: () => ({ dataset: {} }),
    addEventListener: (type: string, fn: ListenerFn) => {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
  };

  const locationObj = {
    protocol: "https:",
    hostname: "url2mcp.devinpei.com",
    origin: "https://url2mcp.devinpei.com",
    search: "",
    hash: "",
    pathname: "/",
  };

  const historyObj = {
    pushState: () => {},
    replaceState: () => {},
  };

  const navigatorObj = {
    globalPrivacyControl: false,
    webdriver: true,
  };

  defineGlobal("window", windowObj);
  defineGlobal("document", documentObj);
  defineGlobal("location", locationObj);
  defineGlobal("history", historyObj);
  defineGlobal("navigator", navigatorObj);
  defineGlobal("Element", MockElement);
  defineGlobal("HTMLSelectElement", MockSelectElement);
  defineGlobal("HTMLInputElement", MockInputElement);

  initUrl2McpAnalytics();

  return {
    windowObj,
    dispatchDocument(type: string, event: Record<string, unknown>) {
      for (const fn of docListeners.get(type) ?? []) {
        fn(event);
      }
    },
    setFetchResult(payload: unknown, status = 200) {
      nextPayload = payload;
      nextStatus = status;
    },
    getEvents(eventName?: string) {
      const events: Array<{ name: string; params: Record<string, unknown> }> = [];
      for (const entry of windowObj.dataLayer) {
        const args = Array.from(entry as ArrayLike<unknown>);
        if (args[0] === "event" && typeof args[1] === "string") {
          const item = { name: args[1], params: (args[2] ?? {}) as Record<string, unknown> };
          if (!eventName || item.name === eventName) events.push(item);
        }
      }
      return events;
    },
    MockSelectElement,
  };
}

async function flushAsync() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
}

afterEach(() => {
  restoreGlobals();
});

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

  it("extracts safe MCP tool names and skips non-tools/call methods or sensitive prefixes", () => {
    expect(
      extractSafeToolName(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_yc_companies" } }),
      ),
    ).toBe("search_yc_companies");
    expect(
      extractSafeToolName(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fc-secret123456" } }),
      ),
    ).toBe("");
    expect(
      extractSafeToolName(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "bad tool! name" } }),
      ),
    ).toBe("");
    expect(
      extractSafeToolName(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })),
    ).toBeNull();
  });

  it("does not emit tool_try on initial automatic page-load preview fetches", async () => {
    const harness = setupMockBrowser();
    await harness.windowObj.fetch("/mcp/ycombinator", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_yc_companies" } }),
    });
    await flushAsync();

    expect(harness.getEvents("page_view")).toHaveLength(1);
    expect(harness.getEvents("app_core_action")).toHaveLength(0);
  });

  it("emits tool_try on trusted #tool-call-form submit across per-listener microtask checkpoints and expires when no fetch fires", async () => {
    const harness = setupMockBrowser();

    harness.dispatchDocument("submit", { isTrusted: true, target: { id: "tool-call-form" } });
    // Simulate Chromium's WHATWG microtask checkpoint between capture (ga4.js) and target (app.js) listeners
    await Promise.resolve();
    await Promise.resolve();
    const req = harness.windowObj.fetch("/mcp/ycombinator", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_yc_companies" } }),
    });
    await req;
    await flushAsync();

    const coreActions = harness.getEvents("app_core_action");
    expect(coreActions).toHaveLength(1);
    expect(coreActions[0].params.element_id).toBe("tool_try");
    expect(coreActions[0].params.interaction_detail).toBe("search_yc_companies");

    // Simulate a submit blocked by #key-dialog (no fetch fires), then a later auto-preview fetch
    harness.dispatchDocument("submit", { isTrusted: true, target: { id: "tool-call-form" } });
    await flushAsync();
    await harness.windowObj.fetch("/mcp/arena", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_arena_leaderboard" } }),
    });
    await flushAsync();

    expect(harness.getEvents("app_core_action")).toHaveLength(1);
  });

  it("emits tool_try when #key-form trusted submit resumes #tool-call-form via requestSubmit across microtask checkpoints", async () => {
    const harness = setupMockBrowser();

    harness.dispatchDocument("submit", { isTrusted: true, target: { id: "key-form" } });
    await Promise.resolve();
    await Promise.resolve();
    harness.dispatchDocument("submit", { isTrusted: false, target: { id: "tool-call-form" } });
    await Promise.resolve();
    await Promise.resolve();
    const req = harness.windowObj.fetch("/mcp/ycombinator", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_yc_companies" } }),
    });
    await req;
    await flushAsync();

    const coreActions = harness.getEvents("app_core_action");
    expect(coreActions).toHaveLength(1);
    expect(coreActions[0].params.element_id).toBe("tool_try");
    expect(coreActions[0].params.interaction_detail).toBe("search_yc_companies");
  });

  it("emits tool_try when a visitor explicitly changes #tool-selector across per-listener microtask checkpoints", async () => {
    const harness = setupMockBrowser();
    const select = new harness.MockSelectElement("tool-selector", "search_ollama_models", "Tool");

    harness.dispatchDocument("change", { isTrusted: true, target: select });
    await Promise.resolve();
    await Promise.resolve();
    const req = harness.windowObj.fetch("/mcp/ollama", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_ollama_models" } }),
    });
    await req;
    await flushAsync();

    const coreActions = harness.getEvents("app_core_action");
    expect(coreActions).toHaveLength(1);
    expect(coreActions[0].params.element_id).toBe("tool_try");
    expect(coreActions[0].params.interaction_detail).toBe("search_ollama_models");
  });

  it("suppresses tool_try on HTTP 200 JSON-RPC error or result.isError payloads", async () => {
    const harness = setupMockBrowser();

    harness.setFetchResult({
      jsonrpc: "2.0",
      id: 1,
      result: { isError: true, content: [{ type: "text", text: "Free trial used today" }] },
    });
    harness.dispatchDocument("submit", { isTrusted: true, target: { id: "tool-call-form" } });
    await harness.windowObj.fetch("/mcp/ycombinator", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_yc_companies" } }),
    });
    await flushAsync();

    harness.setFetchResult({
      jsonrpc: "2.0",
      id: 2,
      error: { code: -32601, message: "Method not found" },
    });
    harness.dispatchDocument("submit", { isTrusted: true, target: { id: "tool-call-form" } });
    await harness.windowObj.fetch("/mcp/ycombinator", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search_yc_companies" } }),
    });
    await flushAsync();

    expect(harness.getEvents("app_core_action")).toHaveLength(0);
  });
});
