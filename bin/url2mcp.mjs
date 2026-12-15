#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encode as encodeToon } from "@toon-format/toon";

const CLI_DESCRIPTION =
  "Compile public HTTPS websites into verified Streamable HTTP Remote MCP servers and query them via TOON.";

const ALWAYS_ALLOWED_FLAGS = new Set(["--help", "--api", "--json"]);

const SUBCOMMAND_SPECS = {
  list: {
    summary: "List compiled and preset MCP servers",
    flags: ["--limit", "--fields"],
    usage: "node bin/url2mcp.mjs list [--limit <n>] [--fields slug,domain,tools,alexandria] [--api <url>] [--json]",
  },
  view: {
    summary: "Inspect one MCP server, tools, Alexandria bindings, and Firecrawl SKILL.md",
    flags: ["--full"],
    usage: "node bin/url2mcp.mjs view <slug> [--full] [--api <url>] [--json]",
  },
  call: {
    summary: "Invoke a verified MCP tool via Streamable HTTP JSON-RPC",
    flags: ["--arg", "--api-key", "--fresh", "--full"],
    usage: "node bin/url2mcp.mjs call <slug> <tool> [--arg key=value ...] [--api-key <fc-...>] [--fresh] [--full]",
  },
  compile: {
    summary: "Compile a public HTTPS website into a verified Remote MCP server",
    flags: ["--slug", "--api-key", "--refresh", "--verify-interact", "--arm-monitor"],
    usage: "node bin/url2mcp.mjs compile <https://url> [--slug <slug>] [--api-key <fc-...>] [--refresh]",
  },
  telemetry: {
    summary: "Show D1 hosted credit spend by trigger source and drift-heal queue depth",
    flags: [],
    usage: "node bin/url2mcp.mjs telemetry [--api <url>] [--json]",
  },
  "skill-doc": {
    summary: "Generate or validate the single-source skills/url2mcp/SKILL.md file",
    flags: ["--write", "--check"],
    usage: "node bin/url2mcp.mjs skill-doc [--write | --check]",
  },
};

function collapseHome(absPath) {
  const home = os.homedir();
  return absPath.startsWith(home) ? `~${absPath.slice(home.length)}` : absPath;
}

function writeOutput(payload, asJson) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(`${encodeToon(payload)}\n`);
  }
}

function emitError(message, helpText, exitCode = 1, asJson = false) {
  const payload = helpText ? { error: message, help: helpText } : { error: message };
  writeOutput(payload, asJson);
  process.exit(exitCode);
}

function parseFlags(subcommand, rawArgs) {
  const spec = subcommand ? SUBCOMMAND_SPECS[subcommand] : null;
  const allowedFlags = new Set([
    ...ALWAYS_ALLOWED_FLAGS,
    ...(spec ? spec.flags : []),
  ]);
  const valueFlags = new Set(["--api", "--limit", "--fields", "--arg", "--api-key", "--slug"]);
  const positionals = [];
  const flags = {
    args: [],
  };

  for (let i = 0; i < rawArgs.length; i += 1) {
    const token = rawArgs[i];
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      const flagName = eqIdx >= 0 ? token.slice(0, eqIdx) : token;
      const inlineVal = eqIdx >= 0 ? token.slice(eqIdx + 1) : undefined;

      if (!allowedFlags.has(flagName)) {
        const validList = [...allowedFlags].sort().join(", ");
        emitError(
          `unknown flag ${flagName}${subcommand ? ` for \`${subcommand}\`` : ""}`,
          `valid flags${subcommand ? ` for \`${subcommand}\`` : ""}: ${validList}`,
          2
        );
      }

      if (valueFlags.has(flagName)) {
        const val = inlineVal !== undefined ? inlineVal : rawArgs[i + 1];
        if (val === undefined || (inlineVal === undefined && val.startsWith("--"))) {
          emitError(`flag ${flagName} requires a value`, spec ? spec.usage : "node bin/url2mcp.mjs --help", 2);
        }
        if (inlineVal === undefined) i += 1;
        if (flagName === "--arg") {
          flags.args.push(val);
        } else {
          flags[flagName.slice(2)] = val;
        }
      } else {
        const key = flagName.slice(2);
        if (inlineVal !== undefined) {
          const lower = inlineVal.toLowerCase();
          if (lower === "true" || lower === "1") {
            flags[key] = true;
          } else if (lower === "false" || lower === "0") {
            flags[key] = false;
          } else {
            emitError(
              `invalid boolean value "${inlineVal}" for ${flagName}`,
              `use ${flagName}=true or ${flagName}=false`,
              2
            );
          }
        } else {
          flags[key] = true;
        }
      }
    } else if (token.startsWith("-") && token.length > 1) {
      emitError(
        `unknown short flag ${token}`,
        `use long flags: ${[...allowedFlags].sort().join(", ")}`,
        2
      );
    } else {
      positionals.push(token);
    }
  }

  return { positionals, flags };
}

function generateSkillDocContent() {
  return [
    "---",
    "name: url2mcp",
    "description: Use when querying live primary-source public data across 4 categories - LLMs & Benchmarks (Arena, Ollama, vLLM), Global Fintech (BIS, ECB, HKMA), AI & Tech News (Lobsters, Y Combinator, Astral), Global Markets & Macro (Federal Reserve, Nasdaq Trader, US Federal Register) - or compiling any public HTTPS site into a verified Remote MCP server.",
    "---",
    "",
    "# URL2MCP - Agent CLI & Remote MCP Skill",
    "",
    CLI_DESCRIPTION,
    "",
    "## Commands",
    "",
    "Run directly from the `url2mcp` repository root, or bootstrap a lightweight checkout first when running outside the repository (`URL2MCP_URL` defaults to `https://url2mcp.devinpei.com` below):",
    "",
    "```bash",
    'export URL2MCP_URL="${URL2MCP_URL:-https://url2mcp.devinpei.com}"',
    'if [ -f ./bin/url2mcp.mjs ]; then URL2MCP_DIR="."; else URL2MCP_DIR="${URL2MCP_DIR:-/tmp/url2mcp}"; fi',
    '{ [ -f "$URL2MCP_DIR/bin/url2mcp.mjs" ] || git clone --depth 1 https://github.com/PeiSaiYong/url2mcp.git "$URL2MCP_DIR"; } &&',
    '[ -f "$URL2MCP_DIR/bin/url2mcp.mjs" ] &&',
    '{ [ -d "$URL2MCP_DIR/node_modules/@toon-format/toon" ] || npm --prefix "$URL2MCP_DIR" ci --ignore-scripts; }',
    "```",
    "",
    '- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs"` - Show live verified servers in TOON format.',
    '- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" list [--limit <n>] [--fields <csv>]` - List compiled MCP servers.',
    '- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" view <slug> [--full]` - Inspect tools, Alexandria bindings, and generated `SKILL.md`.',
    '- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" call <slug> <tool> [--arg key=value ...] [--fresh] [--full]` - Call any verified MCP tool.',
    '- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" compile <https://url> [--slug <slug>] [--api-key <fc-...>]` - Compile any public HTTPS site into a verified Remote MCP server.',
    '- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" telemetry` - Audit Firecrawl credit usage by trigger source and drift queue backlog.',
    "",
    "## Unified Streamable HTTP MCP Endpoints",
    "",
    "- All 12 presets (36 tools): `${URL2MCP_URL}/mcp/hub`",
    "- Category bundles (9 tools each): `${URL2MCP_URL}/mcp/llms`, `${URL2MCP_URL}/mcp/fintech`, `${URL2MCP_URL}/mcp/tech-news`, `${URL2MCP_URL}/mcp/markets`",
    "",
    "## 12 Verified Built-In Presets (4 Categories)",
    "",
    "### LLMs & Benchmarks (`/mcp/llms`)",
    "- `arena` (`get_arena_leaderboard`, `compare_arena_models`, `list_arena_new_releases`)",
    "- `ollama` (`search_ollama_models`, `get_ollama_model_spec`, `list_ollama_quantization_tags`)",
    "- `vllm` (`search_vllm_supported_models`, `search_vllm_docs`, `get_vllm_guide`)",
    "",
    "### Global Fintech & Regulation (`/mcp/fintech`)",
    "- `bis` (`list_bis_press_releases`, `list_central_banker_speeches`, `read_bis_publication`)",
    "- `ecb` (`list_ecb_press_releases`, `get_ecb_fx_reference_rates`, `read_ecb_release`)",
    "- `hkma` (`list_hkma_press_releases`, `list_hkma_circulars_and_speeches`, `read_hkma_release`)",
    "",
    "### AI & Tech News (`/mcp/tech-news`)",
    "- `lobsters` (`list_lobsters_frontpage`, `list_lobsters_by_tag`, `get_lobsters_story_thread`)",
    "- `ycombinator` (`search_yc_companies`, `get_yc_company_profile`, `list_yc_company_jobs`)",
    "- `astral` (`lookup_uv_cli_command`, `search_astral_docs`, `get_astral_guide`)",
    "",
    "### Global Markets & Macro (`/mcp/markets`)",
    "- `federal-reserve` (`list_fed_press_releases`, `search_fed_announcements`, `read_fed_release`)",
    "- `nasdaq-trader` (`list_equity_trade_halts`, `get_ticker_halt_status`, `explain_halt_reason_code`)",
    "- `federal-register` (`search_federal_documents`, `get_federal_document_detail`, `list_open_comment_rules` - Alexandria-bound)",
    "",
    "## Safety & Output Rules",
    "",
    "- Output defaults to TOON on stdout (pass `--json` for raw JSON).",
    "- Read-only public routes only; never bypass login walls, private networks, or CAPTCHAs.",
    "",
  ].join("\n");
}

function printSubcommandHelp(sub, asJson) {
  if (!sub) {
    writeOutput(
      {
        description: CLI_DESCRIPTION,
        commands: Object.fromEntries(
          Object.entries(SUBCOMMAND_SPECS).map(([name, spec]) => [name, spec.summary])
        ),
        globals: ["--api <url>", "--json", "--help"],
      },
      asJson
    );
    return;
  }
  const spec = SUBCOMMAND_SPECS[sub];
  writeOutput(
    {
      command: sub,
      description: spec.summary,
      usage: spec.usage,
      flags: [...ALWAYS_ALLOWED_FLAGS, ...spec.flags].sort(),
    },
    asJson
  );
}

async function fetchJson(url, init = {}, asJson = false) {
  let res;
  try {
    res = await fetch(url, init);
  } catch {
    emitError(
      `could not reach URL2MCP server at ${url}`,
      "start the local server with `npm run dev` or pass `--api https://<your-worker>.workers.dev`",
      1,
      asJson
    );
  }
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    emitError(
      `unexpected non-JSON response (HTTP ${res.status})`,
      "verify `--api` points to a URL2MCP Worker",
      1,
      asJson
    );
  }
  return { status: res.status, ok: res.ok, json };
}

function formatServerListOutput(data, fields, asJson, includeHomeHeader, apiBase) {
  const servers = data.servers ?? [];
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }

  const out = {};
  if (includeHomeHeader) {
    out.bin = collapseHome(path.resolve(fileURLToPath(import.meta.url)));
    out.description = CLI_DESCRIPTION;
    out.api = apiBase;
  }

  if (servers.length === 0) {
    out.servers = `0 verified MCP servers found at ${apiBase}`;
    out.help = ["Run 'node bin/url2mcp.mjs compile <https://url> --api-key <fc-...>' to compile your first server"];
    writeOutput(out, false);
    return;
  }

  const total = data.total ?? servers.length;
  out.count = `${servers.length} of ${total} total`;
  out.servers = servers.map((s) => {
    const fullRow = {
      slug: s.slug,
      domain: s.domain,
      tools: (s.tools ?? []).length,
      alexandria: (s.alexandriaTools ?? []).length,
      credits: s.creditsUsed ?? 0,
      version: s.version ?? 1,
      status: s.status ?? "verified",
    };
    const projected = {};
    for (const f of fields) {
      projected[f] = fullRow[f];
    }
    return projected;
  });

  const helpLines = [
    "Run `node bin/url2mcp.mjs view <slug>` to inspect tools and copy MCP client config",
    "Run `node bin/url2mcp.mjs call <slug> <tool> --arg key=value` to execute a verified tool",
    "Run `node bin/url2mcp.mjs compile <https://url> --api-key <fc-...>` to compile a new public site",
  ];
  if (servers.length < total) {
    helpLines.unshift(`Run 'node bin/url2mcp.mjs list --limit ${total}' for all ${total} servers`);
  }
  out.help = helpLines;
  writeOutput(out, false);
}

async function main() {
  const argv = process.argv.slice(2);
  const first = argv[0];
  const isKnownSubcommand = first && !first.startsWith("-") && Object.hasOwn(SUBCOMMAND_SPECS, first);

  if (first && !first.startsWith("-") && !isKnownSubcommand) {
    emitError(
      `unknown command "${first}"`,
      `valid commands: ${Object.keys(SUBCOMMAND_SPECS).join(", ")}`,
      2
    );
  }

  const subcommand = isKnownSubcommand ? first : null;
  const restArgs = isKnownSubcommand ? argv.slice(1) : argv;
  const { positionals, flags } = parseFlags(subcommand, restArgs);
  const asJson = Boolean(flags.json);

  if (flags.help) {
    printSubcommandHelp(subcommand, asJson);
    process.exit(0);
  }

  const apiBase = (flags.api || process.env.URL2MCP_URL || "http://127.0.0.1:8788").replace(/\/$/, "");

  if (subcommand === "skill-doc") {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const targetPath = path.join(repoRoot, "skills", "url2mcp", "SKILL.md");
    const expected = generateSkillDocContent();

    if (flags.write) {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, expected, "utf8");
      writeOutput({ skill: `wrote ${collapseHome(targetPath)} (${expected.length} bytes)` }, asJson);
      process.exit(0);
    }
    if (flags.check) {
      if (!fs.existsSync(targetPath)) {
        emitError("skills/url2mcp/SKILL.md is missing", "Run `npm run skill:sync` to generate it", 1, asJson);
      }
      const actual = fs.readFileSync(targetPath, "utf8");
      if (actual !== expected) {
        emitError("skills/url2mcp/SKILL.md is out of sync with bin/url2mcp.mjs", "Run `npm run skill:sync`", 1, asJson);
      }
      writeOutput({ skill: `skills/url2mcp/SKILL.md is up to date (${actual.length} bytes)` }, asJson);
      process.exit(0);
    }
    process.stdout.write(expected);
    process.exit(0);
  }

  if (subcommand === null) {
    const { ok, json } = await fetchJson(`${apiBase}/api/servers?limit=50`, {}, asJson);
    if (!ok) emitError(json.error || "failed to list servers", "check server health at /healthz", 1, asJson);
    formatServerListOutput(json, ["slug", "domain", "tools", "alexandria"], asJson, true, apiBase);
    process.exit(0);
  }

  if (subcommand === "list") {
    const limit = flags.limit ? Number(flags.limit) : 50;
    if (!Number.isFinite(limit) || limit < 1) {
      emitError("--limit must be a positive integer", SUBCOMMAND_SPECS.list.usage, 2, asJson);
    }
    const validFields = new Set(["slug", "domain", "tools", "alexandria", "credits", "version", "status"]);
    const fields = flags.fields
      ? String(flags.fields)
          .split(",")
          .map((f) => f.trim())
          .filter(Boolean)
      : ["slug", "domain", "tools", "alexandria"];
    for (const f of fields) {
      if (!validFields.has(f)) {
        emitError(`unknown field "${f}"`, `valid --fields values: ${[...validFields].join(", ")}`, 2, asJson);
      }
    }
    const { ok, json } = await fetchJson(`${apiBase}/api/servers?limit=${Math.round(limit)}`, {}, asJson);
    if (!ok) emitError(json.error || "failed to list servers", SUBCOMMAND_SPECS.list.usage, 1, asJson);
    formatServerListOutput(json, fields, asJson, false, apiBase);
    process.exit(0);
  }

  if (subcommand === "view") {
    const slug = positionals[0];
    if (!slug) {
      emitError("<slug> is required", SUBCOMMAND_SPECS.view.usage, 2, asJson);
    }
    const { ok, json } = await fetchJson(`${apiBase}/api/servers/${encodeURIComponent(slug)}`, {}, asJson);
    if (!ok || !json.server) {
      emitError(json.error || `server "${slug}" not found`, "Run `node bin/url2mcp.mjs list` to see available slugs", 1, asJson);
    }
    if (asJson) {
      process.stdout.write(`${JSON.stringify(json.server, null, 2)}\n`);
      process.exit(0);
    }
    const s = json.server;
    const skillText = String(s.skillMarkdown || "");
    const TRUNC_LIMIT = 700;
    const isTruncated = !flags.full && skillText.length > TRUNC_LIMIT;

    const payload = {
      server: {
        slug: s.slug,
        domain: s.domain,
        endpoint: s.configs?.endpoint || `${apiBase}/mcp/${s.slug}`,
        status: s.status,
        version: s.version,
        credits_used: s.creditsUsed,
        alexandria_bindings: (s.alexandriaTools ?? []).length,
      },
      tools: (s.tools ?? []).map((t) => ({
        name: t.name,
        mode: t.mode,
        verified: Boolean(t.verified),
      })),
      ...(isTruncated
        ? {
            skill_preview: `${skillText.slice(0, TRUNC_LIMIT)} ... (truncated, ${skillText.length} chars total)`,
            help: [`Run 'node bin/url2mcp.mjs view ${s.slug} --full' to see complete skill`],
          }
        : {
            skill: skillText,
          }),
    };
    writeOutput(payload, false);
    process.exit(0);
  }

  if (subcommand === "call") {
    const slug = positionals[0];
    const tool = positionals[1];
    if (!slug || !tool) {
      emitError("<slug> and <tool> are required", SUBCOMMAND_SPECS.call.usage, 2, asJson);
    }

    // Keep --arg values as strings so numeric-looking strings (e.g. slug=123, term=2025) are never corrupted.
    const toolArgs = {};
    for (const pair of flags.args) {
      const idx = pair.indexOf("=");
      if (idx <= 0) {
        emitError(`invalid --arg "${pair}" (expected key=value)`, SUBCOMMAND_SPECS.call.usage, 2, asJson);
      }
      const k = pair.slice(0, idx).trim();
      toolArgs[k] = pair.slice(idx + 1);
    }
    if (flags.fresh) toolArgs.fresh = true;

    const headers = { "Content-Type": "application/json" };
    if (flags["api-key"]) headers["X-Firecrawl-Api-Key"] = String(flags["api-key"]);

    const { ok, json } = await fetchJson(
      `${apiBase}/mcp/${encodeURIComponent(slug)}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: tool, arguments: toolArgs },
        }),
      },
      asJson
    );

    if (!ok || json.error || json.result?.isError) {
      const msg =
        json.error?.message ||
        json.result?.content?.[0]?.text ||
        `tools/call failed for ${slug}.${tool}`;
      emitError(msg, `Run 'node bin/url2mcp.mjs view ${slug}' to verify tool names and required arguments`, 1, asJson);
    }

    const structured = json.result?.structuredContent ?? json.result;
    if (asJson) {
      process.stdout.write(`${JSON.stringify(structured, null, 2)}\n`);
      process.exit(0);
    }

    const receipt = structured?.receipt ?? {};
    const rawData = structured?.data ?? structured;
    const serialized = JSON.stringify(rawData);
    const LIMIT = 900;
    const isTruncated = !flags.full && serialized.length > LIMIT;

    const preservedArgs = flags.args
      .map((pair) => {
        const eq = pair.indexOf("=");
        const k = pair.slice(0, eq);
        const v = pair.slice(eq + 1);
        return `--arg ${k}=${JSON.stringify(v)}`;
      })
      .join(" ");
    const fullCmdHint = `node bin/url2mcp.mjs call ${slug} ${tool}${preservedArgs ? ` ${preservedArgs}` : ""}${flags.fresh ? " --fresh" : ""} --full`;

    const payload = {
      receipt: {
        slug: receipt.slug || slug,
        tool: receipt.tool || tool,
        mode: receipt.executionMode || "unknown",
        credits_used: receipt.creditsUsed ?? 0,
        ...(receipt.alexandriaRef ? { alexandria_ref: receipt.alexandriaRef } : {}),
      },
      ...(isTruncated
        ? {
            data_preview: `${serialized.slice(0, LIMIT)} ... (truncated, ${serialized.length} chars total)`,
            help: [`Run '${fullCmdHint}' to see complete payload`],
          }
        : {
            data: rawData,
          }),
    };
    writeOutput(payload, false);
    process.exit(0);
  }

  if (subcommand === "compile") {
    const targetUrl = positionals[0];
    if (!targetUrl) {
      emitError("<https://url> is required", SUBCOMMAND_SPECS.compile.usage, 2, asJson);
    }
    const headers = { "Content-Type": "application/json" };
    if (flags["api-key"]) headers["X-Firecrawl-Api-Key"] = String(flags["api-key"]);

    const { ok, json } = await fetchJson(
      `${apiBase}/api/compile`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: targetUrl,
          slug: flags.slug,
          refresh: flags.refresh === true,
          verifyInteract: flags["verify-interact"] === true,
          armMonitor: flags["arm-monitor"] === true,
        }),
      },
      asJson
    );

    if (!ok || !json.ok) {
      emitError(json.error || "compilation failed", SUBCOMMAND_SPECS.compile.usage, 1, asJson);
    }

    if (asJson) {
      process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
      process.exit(0);
    }

    const s = json.server;
    writeOutput(
      {
        compiled: {
          slug: s.slug,
          endpoint: s.configs?.endpoint || `${apiBase}/mcp/${s.slug}`,
          status: json.idempotentNoOp ? "already compiled (no-op)" : s.status,
          credits_used: json.idempotentNoOp ? 0 : s.creditsUsed,
          tools: (s.tools ?? []).length,
        },
      },
      false
    );
    process.exit(0);
  }

  if (subcommand === "telemetry") {
    const { ok, json } = await fetchJson(`${apiBase}/api/telemetry`, {}, asJson);
    if (!ok || !json.ok) {
      emitError(json.error || "failed to fetch telemetry", SUBCOMMAND_SPECS.telemetry.usage, 1, asJson);
    }
    if (asJson) {
      process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
      process.exit(0);
    }
    const b = json.hostedBudget;
    writeOutput(
      {
        budget: {
          day_utc: json.dayUtc,
          hosted_used: b.usedToday,
          daily_cap: b.dailyCap,
          paused: b.paused,
        },
        spend_by_trigger: json.spendByTrigger ?? [],
        drift_queue: json.driftQueue?.countsByStatus ?? [],
      },
      false
    );
    process.exit(0);
  }
}

main();
