---
name: url2mcp
description: Use when querying live primary-source public data across 4 categories - LLMs & Benchmarks (Arena, Ollama, vLLM), Global Fintech (BIS, ECB, HKMA), AI & Tech News (Lobsters, Y Combinator, Astral), Global Markets & Macro (Federal Reserve, Nasdaq Trader, US Federal Register) - or compiling any public HTTPS site into a verified Remote MCP server.
---

# URL2MCP - Agent CLI & Remote MCP Skill

Compile public HTTPS websites into verified Streamable HTTP Remote MCP servers and query them via TOON.

## Commands

Run directly from the `url2mcp` repository root, or bootstrap a lightweight checkout first when running outside the repository (`URL2MCP_URL` defaults to `https://url2mcp.devinpei.com` below):

```bash
export URL2MCP_URL="${URL2MCP_URL:-https://url2mcp.devinpei.com}"
if [ -f ./bin/url2mcp.mjs ]; then URL2MCP_DIR="."; else URL2MCP_DIR="${URL2MCP_DIR:-/tmp/url2mcp}"; fi
{ [ -f "$URL2MCP_DIR/bin/url2mcp.mjs" ] || git clone --depth 1 https://github.com/PeiSaiYong/url2mcp.git "$URL2MCP_DIR"; } &&
[ -f "$URL2MCP_DIR/bin/url2mcp.mjs" ] &&
{ [ -d "$URL2MCP_DIR/node_modules/@toon-format/toon" ] || npm --prefix "$URL2MCP_DIR" ci --ignore-scripts; }
```

- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs"` - Show live verified servers in TOON format.
- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" list [--limit <n>] [--fields <csv>]` - List compiled MCP servers.
- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" view <slug> [--full]` - Inspect tools, Alexandria bindings, and generated `SKILL.md`.
- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" call <slug> <tool> [--arg key=value ...] [--fresh] [--full]` - Call any verified MCP tool.
- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" compile <https://url> [--slug <slug>] [--api-key <fc-...>]` - Compile any public HTTPS site into a verified Remote MCP server.
- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" telemetry` - Audit Firecrawl credit usage by trigger source and drift queue backlog.

## Unified Streamable HTTP MCP Endpoints

- All 12 presets (36 tools): `${URL2MCP_URL}/mcp/hub`
- Category bundles (9 tools each): `${URL2MCP_URL}/mcp/llms`, `${URL2MCP_URL}/mcp/fintech`, `${URL2MCP_URL}/mcp/tech-news`, `${URL2MCP_URL}/mcp/markets`

## 12 Verified Built-In Presets (4 Categories)

### LLMs & Benchmarks (`/mcp/llms`)
- `arena` (`get_arena_leaderboard`, `compare_arena_models`, `list_arena_new_releases`)
- `ollama` (`search_ollama_models`, `get_ollama_model_spec`, `list_ollama_quantization_tags`)
- `vllm` (`search_vllm_supported_models`, `search_vllm_docs`, `get_vllm_guide`)

### Global Fintech & Regulation (`/mcp/fintech`)
- `bis` (`list_bis_press_releases`, `list_central_banker_speeches`, `read_bis_publication`)
- `ecb` (`list_ecb_press_releases`, `get_ecb_fx_reference_rates`, `read_ecb_release`)
- `hkma` (`list_hkma_press_releases`, `list_hkma_circulars_and_speeches`, `read_hkma_release`)

### AI & Tech News (`/mcp/tech-news`)
- `lobsters` (`list_lobsters_frontpage`, `list_lobsters_by_tag`, `get_lobsters_story_thread`)
- `ycombinator` (`search_yc_companies`, `get_yc_company_profile`, `list_yc_company_jobs`)
- `astral` (`lookup_uv_cli_command`, `search_astral_docs`, `get_astral_guide`)

### Global Markets & Macro (`/mcp/markets`)
- `federal-reserve` (`list_fed_press_releases`, `search_fed_announcements`, `read_fed_release`)
- `nasdaq-trader` (`list_equity_trade_halts`, `get_ticker_halt_status`, `explain_halt_reason_code`)
- `federal-register` (`search_federal_documents`, `get_federal_document_detail`, `list_open_comment_rules` - Alexandria-bound)

## Safety & Output Rules

- Output defaults to TOON on stdout (pass `--json` for raw JSON).
- Read-only public routes only; never bypass login walls, private networks, or CAPTCHAs.
