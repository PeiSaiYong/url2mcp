import { describe, expect, it } from "vitest";
import { FirecrawlClient } from "../src/firecrawl";

describe("Firecrawl v2 scrape requests", () => {
  it("sets the hosted PDF page limit on the parser and leaves uncapped requests alone", async () => {
    const requests: Record<string, unknown>[] = [];
    const client = new FirecrawlClient("test-only", async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ success: true, data: { markdown: "Example" } });
    });

    const url = "https://example.com/report.pdf";
    await client.scrapePage(url, { maxPdfPages: 1 });
    await client.scrapePage(url);

    expect(requests[0].parsers).toEqual([{ type: "pdf", maxPages: 1 }]);
    expect(requests[1]).not.toHaveProperty("parsers");
    for (const request of requests) expect(request).not.toHaveProperty("pdfOptions");
  });
});
