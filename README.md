# URL2MCP

**Turn any public HTTPS website into your own verified Remote MCP server, TOON Agent CLI, and Firecrawl Skill in seconds.**

URL2MCP lets you deploy your own free Cloudflare Worker + D1 compiler backed by Firecrawl v2 and Alexandria.
Paste any public documentation site, directory, or registry URL, and URL2MCP maps public routes, binds native Firecrawl Alexandria domain tools when available, runs live verification checks, and exposes a ready-to-connect Streamable HTTP MCP endpoint for Claude Code, Antigravity, and Cursor.

**Live playground:** [https://url2mcp.devinpei.com](https://url2mcp.devinpei.com)

---

## How it works

```mermaid
flowchart LR
    U["Any public HTTPS website"] --> F["Firecrawl /v2/map + /v2/scrape<br/>(with Alexandria domainTools)"]
    F --> G["SSRF & Gated-Route Filter<br/>(zero login/CAPTCHA bypass)"]
    G --> W["Your Cloudflare Worker + D1<br/>(free tier)"]
    W --> M["Streamable HTTP Remote MCP<br/>(/mcp/:slug)"]
    W --> C["AXI TOON CLI & SKILL.md<br/>(/skill/:slug)"]
    W --> H["Optional 12h Drift Queue<br/>(/api/heal/:slug)"]
```

1. **Compiler (`src/compiler.ts`, `src/firecrawl.ts`):** takes any public `https://` URL, maps public routes via Firecrawl `/v2/map`, checks for native Alexandria domain tools via `/v2/scrape`, skips login/checkout/private routes, and verifies live extraction before publishing.
2. **Worker (`src/index.ts`, `src/mcp.ts`, `public/`):** a single Cloudflare Worker with a D1 database (`migrations/0001_init.sql`, `migrations/0002_visitor_trial_cap.sql`) that hosts your `/mcp/:slug` Streamable HTTP servers, a browser playground, credit-by-trigger telemetry (`/api/telemetry`), and a bounded drift-heal cron queue.
3. **CLI & Skill (`bin/url2mcp.mjs`, `skills/url2mcp/SKILL.md`):** a token-efficient TOON command-line tool and portable Agent Skill so coding agents can inspect, compile, and call your verified MCP tools directly.

---

## 10-Second Local Quickstart

Try everything locally with zero API key required (Node.js 20+):

```bash
git clone https://github.com/PeiSaiYong/url2mcp.git
cd url2mcp
npm install
npm run db:migrate:local
npm run dev
```

Open `http://127.0.0.1:8788` in your browser to test the playground, or query it from your terminal with the AXI TOON CLI:

```bash
# Show compiled servers in TOON format
node bin/url2mcp.mjs

# Call a bundled starter preset tool
node bin/url2mcp.mjs call federal-register search_federal_documents --arg term="Department of Justice"
node bin/url2mcp.mjs call arena compare_arena_models --arg model_a="Claude Fable 5.2" --arg model_b="Gemini 4 Neon"
```

---

## Compile Any Website Into Your Own MCP

Once your local server or free Cloudflare Worker is running, you can turn any public HTTPS website into a verified Remote MCP server using your own Firecrawl API key:

1. **In the browser UI:** click **Firecrawl Key** in the top bar (kept in memory only, never saved), paste any public `https://...` URL, and click **Compile MCP**.
2. **From your terminal:**

```bash
node bin/url2mcp.mjs compile https://docs.stripe.com --slug stripe-docs --api-key "$FIRECRAWL_API_KEY"
```

That immediately publishes `/mcp/stripe-docs`, generates `/skill/stripe-docs`, and outputs copy-paste configs for Claude Code, Antigravity, and Cursor.

---

## Set It Up on Your Own Free Cloudflare Worker

Follow **[docs/SETUP.md](docs/SETUP.md)**.
It is written step by step for beginners and takes about 10 to 15 minutes.

If you use Claude Code, Antigravity, or Codex, the guide starts with a prompt you can copy and paste so your agent creates your D1 database, deploys your free Worker, and compiles your target websites for you.

---

## Everyone Hosts Their Own

There is no shared middleman server required.
Each person runs their own free Cloudflare Worker and D1 database on `https://url2mcp.YOUR-SUBDOMAIN.workers.dev` with their own Firecrawl API key.
Your compiled MCP endpoints, cached snapshots, budget caps, and drift webhooks belong completely to you.

---

## 12 Included Primary-Source Presets Across 4 Categories (0 Credits to Test)

Every fresh install automatically seeds 12 pre-verified primary-source presets (36 read-only MCP tools total) grouped into 4 categories so you can test MCP clients immediately before spending a single Firecrawl credit.
You can connect any individual preset (`/mcp/<slug>`), an entire category bundle (`/mcp/llms`, `/mcp/fintech`, `/mcp/tech-news`, `/mcp/markets`), or all 12 presets at once via `/mcp/hub`:

| Category | Starter Slug | Source Website | MCP Path | Included Tools |
| :--- | :--- | :--- | :--- | :--- |
| LLMs | `arena` | `https://arena.ai/leaderboard` | `/mcp/arena` | `get_arena_leaderboard`, `compare_arena_models`, `list_arena_new_releases` |
| LLMs | `ollama` | `https://ollama.com/library` | `/mcp/ollama` | `search_ollama_models`, `get_ollama_model_spec`, `list_ollama_quantization_tags` |
| LLMs | `vllm` | `https://docs.vllm.ai` | `/mcp/vllm` | `search_vllm_supported_models`, `search_vllm_docs`, `get_vllm_guide` |
| Fintech | `bis` | `https://www.bis.org/press/pressrels.htm` | `/mcp/bis` | `list_bis_press_releases`, `list_central_banker_speeches`, `read_bis_publication` |
| Fintech | `ecb` | `https://www.ecb.europa.eu/press/html/index.en.html` | `/mcp/ecb` | `list_ecb_press_releases`, `get_ecb_fx_reference_rates`, `read_ecb_release` |
| Fintech | `hkma` | `https://www.hkma.gov.hk/eng/news-and-media/press-releases/` | `/mcp/hkma` | `list_hkma_press_releases`, `list_hkma_circulars_and_speeches`, `read_hkma_release` |
| AI & Tech News | `lobsters` | `https://lobste.rs` | `/mcp/lobsters` | `list_lobsters_frontpage`, `list_lobsters_by_tag`, `get_lobsters_story_thread` |
| AI & Tech News | `ycombinator` | `https://www.ycombinator.com/companies` | `/mcp/ycombinator` | `search_yc_companies`, `get_yc_company_profile`, `list_yc_company_jobs` |
| AI & Tech News | `astral` | `https://docs.astral.sh` | `/mcp/astral` | `lookup_uv_cli_command`, `search_astral_docs`, `get_astral_guide` |
| Global Markets | `federal-reserve` | `https://www.federalreserve.gov/newsevents/pressreleases.htm` | `/mcp/federal-reserve` | `list_fed_press_releases`, `search_fed_announcements`, `read_fed_release` |
| Global Markets | `nasdaq-trader` | `https://www.nasdaqtrader.com/Trader.aspx?id=TradeHalts` | `/mcp/nasdaq-trader` | `list_equity_trade_halts`, `get_ticker_halt_status`, `explain_halt_reason_code` |
| Global Markets | `federal-register` | `https://www.federalregister.gov` | `/mcp/federal-register` | `search_federal_documents`, `get_federal_document_detail`, `list_open_comment_rules` (**auto-bound to 5 native Alexandria contracts**) |

---

## Install as an Agent Skill

### Portable CLI Install (`skills.sh` / Coding Agents)

Add URL2MCP's CLI workflow to Claude Code, Antigravity, Cursor, Codex, or OpenCode:

```bash
npx skills add PeiSaiYong/url2mcp --skill url2mcp
```

### 1-Command Team Import via `firecrawl_save_skill`

Save [`skills/url2mcp/SKILL.md`](./skills/url2mcp/SKILL.md) into your team's Firecrawl skill library using Firecrawl MCP's `firecrawl_save_skill` tool:

```json
{
  "tool": "firecrawl_save_skill",
  "arguments": {
    "name": "url2mcp",
    "description": "Compile public HTTPS websites into verified Streamable HTTP Remote MCP servers and query them via TOON.",
    "body": "---\nname: url2mcp\ndescription: Compile public HTTPS websites into verified Streamable HTTP Remote MCP servers and query them via TOON.\n---\n\nRun `node bin/url2mcp.mjs` with `URL2MCP_URL` pointing to your deployed URL2MCP Cloudflare Worker to list, inspect, compile, and call verified Remote MCP tools."
  }
}
```

---

## Important Caveats & Guardrails

- **Read-only public routes only:** URL2MCP enforces strict `https://` public-domain SSRF checks, skips login/auth/checkout routes, and halts cleanly (`gated_boundary`) on HTTP 401/403/429 or CAPTCHA challenges.
- **No stored user API keys or raw IPs:** Caller-supplied `X-Firecrawl-Api-Key` values stay in browser tab memory (until cleared or closed) and in Worker request memory only while forwarding each call, and are never written to D1, `localStorage`, or logs.
  Per-visitor free trial limits use a daily rotating one-way HMAC-SHA256 hash so zero raw IP addresses are stored.
- **Bounded hosted credit controls:** Credit usage is logged by trigger source in D1 (`GET /api/telemetry`) and bounded by both `DAILY_HOSTED_CREDIT_CAP` (`100` credits/day default) and `PER_VISITOR_DAILY_CREDIT_CAP` (`10` credits/day default per visitor).
  Arming recurring 12-hour monitors (`armMonitor`) and running interactive cloud browser verification (`verifyInteract`) always require the caller's own `X-Firecrawl-Api-Key`.
  When the daily hosted budget cap is reached, incoming `/api/heal/:slug` drift webhooks still archive raw events at `$0` and defer cleanly to `status = 'queued'` with a hard `MAX_HEAL_DEPTH = 2` cap.
- **Testing locally:** Run `npm test` to execute all Vitest suites, `SKILL.md` drift checks, and TypeScript checks.

## Licence

MIT, see [LICENSE](LICENSE).
