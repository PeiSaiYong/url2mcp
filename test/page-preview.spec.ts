import { describe, expect, it } from "vitest";
import { previewPublicPage } from "../src/mcp";

describe("Generic page previews", () => {
  const nav = "[Reference](https://docs.example.com/reference)\n".repeat(100);
  const manual = "## NAME\n\nexample - print a value\n\n## SYNOPSIS\n\nexample [--short]\n";

  it("starts long, navigation-heavy manuals at the command documentation", () => {
    const page = nav + manual + "x".repeat(5000);
    const preview = previewPublicPage(page);
    expect(preview.markdown).toBe(page.slice(nav.length, nav.length + 4000));
    expect(preview.totalChars).toBe(page.length);
    expect(preview.truncated).toBe(true);
  });

  it("preserves short pages, link directories and ordinary prose", () => {
    expect(previewPublicPage(manual)).toEqual({
      markdown: manual, totalChars: manual.length, truncated: false,
    });
    for (const page of [nav, nav + "## NAME\n\nPeople", "z".repeat(5000) + "\n" + manual]) {
      expect(previewPublicPage(page).markdown).toBe(page.slice(0, 4000));
    }
  });
});
