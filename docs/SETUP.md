# Setup guide

This guide takes you from nothing to your own free Remote MCP compiler on Cloudflare Workers.
It takes about 10 to 15 minutes.
You don't need to be an infrastructure engineer: you will copy and paste a few commands.

There are three main parts, plus one optional part:

1. Make your free Cloudflare Worker and D1 database.
2. Turn any public HTTPS website into your own Remote MCP server.
3. Connect that MCP server to Claude Code, Antigravity, or Cursor.
4. Optional: save a Cloudflare Worker secret for a capped free trial pool and 12-hour drift healing.

Wherever you see `YOUR-SUBDOMAIN`, use your own Cloudflare `workers.dev` subdomain.

---

## The easy way: let Claude Code, Antigravity, or Codex set it up

If you use Claude Code, Antigravity, or Codex, your coding agent can do almost this entire guide for you.

1. Download this repository onto your computer.
   On GitHub, click the green **Code** button and copy the address, then run `git clone PASTE-THE-ADDRESS-HERE url2mcp` and `cd url2mcp`.
2. Open that folder in Antigravity, or start Claude Code (`claude`) or Codex (`codex`) in that folder.
3. Copy everything in the box below, paste it into your agent, and press Enter.
4. Answer its questions and approve the commands it asks to run.
   It will pause whenever you need to sign in to Cloudflare or type a secret key yourself.

```text
I want to set up my own URL2MCP instance from this repository. First read README.md and docs/SETUP.md.

1. Check that Node.js 20+ is installed, then run "npm install" and "npm test" to verify the local copy works cleanly.
2. Cloudflare Worker: check if I am logged in with "npx wrangler whoami". If not, guide me through "npx wrangler login" and wait while I sign in.
3. Create my own D1 database ("npx wrangler d1 create url2mcp-db"), uncomment and insert the returned database_id into wrangler.jsonc, apply the remote schema ("npx wrangler d1 migrations apply url2mcp-db --remote --force"), and deploy my Worker ("npx wrangler deploy").
4. Confirm my new Worker is healthy by checking GET https://url2mcp.YOUR-SUBDOMAIN.workers.dev/healthz and show me my live Worker URL.
5. Ask me if I want to store my Firecrawl API key as an encrypted Cloudflare Worker secret or pass it only per compile. If I want to store it, tell me the exact "npx wrangler secret put FIRECRAWL_API_KEY" command to run myself in my terminal - never ask me to paste my API key into chat.
6. Ask me which public HTTPS website URL(s) I want to turn into Remote MCP servers right now. Compile them against my new Worker and print the exact "claude mcp add --transport http ..." command, Antigravity config, and Cursor config for each one.

Rules:
- Never print, log, copy, commit, or ask me to paste any API key, token, or secret into chat.
- Only compile public read-only HTTPS websites; never bypass logins, paywalls, or CAPTCHAs.
- Ask me before installing anything that is not in package.json or docs/SETUP.md.
```

If you'd rather do every step yourself, follow the parts below.

---

## Part 1: Make your free Cloudflare Worker

Do this on your own computer (Mac, Windows, or Linux), because Wrangler opens a browser window to sign in.

1. Make a free account at [cloudflare.com](https://dash.cloudflare.com/sign-up) if you don't have one.
2. Install [Node.js](https://nodejs.org) (version 20 LTS or newer).
3. Clone or download this repository and install its packages:

   ```bash
   git clone https://github.com/PeiSaiYong/url2mcp.git
   cd url2mcp
   npm install
   ```

4. Sign in to Cloudflare:

   ```bash
   npx wrangler login
   ```

   A browser window opens.
   Click **Allow**.

5. Create your D1 database:

   ```bash
   npx wrangler d1 create url2mcp-db
   ```

   It prints a `database_id` (a long UUID with dashes).
   Open `wrangler.jsonc`, uncomment the `database_id` line inside `d1_databases`, and paste your real UUID there.
   Save the file.

6. Apply the database schema to your remote D1 database:

   ```bash
   npx wrangler d1 migrations apply url2mcp-db --remote --force
   ```

7. Deploy your Worker:

   ```bash
   npx wrangler deploy
   ```

   At the end, Wrangler prints your Worker's live address, like `https://url2mcp.YOUR-SUBDOMAIN.workers.dev`.
   Write it down.

8. Open `https://url2mcp.YOUR-SUBDOMAIN.workers.dev` in your browser.
   You should see the **URL2MCP** playground with all 5 bundled starter presets ready to test at 0 credits.

---

## Part 2: Turn any public website into your own MCP

You need a free or paid Firecrawl API key from [firecrawl.dev](https://www.firecrawl.dev) to compile brand-new websites.

### Option A: From your browser UI

1. Open `https://url2mcp.YOUR-SUBDOMAIN.workers.dev`.
2. Click **Firecrawl Key** in the top bar and paste your `fc-...` key.
   It stays in tab memory only and is never stored in your browser or database.
3. Paste any public `https://` website URL (for example `https://docs.stripe.com`) into **Public HTTPS website URL**.
4. Click **Compile MCP**.
   URL2MCP maps public routes with Firecrawl `/v2/map`, checks for Alexandria domain tools via `/v2/scrape`, runs verification checks, and publishes a new Streamable HTTP endpoint at `https://url2mcp.YOUR-SUBDOMAIN.workers.dev/mcp/<your-slug>`.

### Option B: From your terminal (AXI TOON CLI)

Point the CLI at your deployed Worker:

```bash
export URL2MCP_URL="https://url2mcp.YOUR-SUBDOMAIN.workers.dev"

# Compile any public website into a verified Remote MCP server
node bin/url2mcp.mjs compile https://docs.stripe.com --slug stripe-docs --api-key "$FIRECRAWL_API_KEY"

# Inspect its generated tools and client configs
node bin/url2mcp.mjs view stripe-docs
```

---

## Part 3: Connect your MCP to Claude Code, Antigravity, or Cursor

Replace `YOUR-SUBDOMAIN` with your Cloudflare subdomain and `<slug>` with the site you compiled (or any of the 5 starter presets like `federal-register` or `ycombinator`).

### Claude Code

```bash
claude mcp add --transport http url2mcp-<slug> https://url2mcp.YOUR-SUBDOMAIN.workers.dev/mcp/<slug>
```

### Antigravity

Add this entry to your `mcp_config.json`:

```json
{
  "mcpServers": {
    "url2mcp-<slug>": {
      "serverUrl": "https://url2mcp.YOUR-SUBDOMAIN.workers.dev/mcp/<slug>"
    }
  }
}
```

### Cursor

Add this entry to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "url2mcp-<slug>": {
      "url": "https://url2mcp.YOUR-SUBDOMAIN.workers.dev/mcp/<slug>"
    }
  }
}
```

---

## Part 4 (Optional): Save a Worker secret & enable 12-hour drift healing

By default, callers pass their own Firecrawl key per compile (`X-Firecrawl-Api-Key`), so your Worker spends 0 hosted credits.
If you want your Worker to offer a capped free trial pool for compiles and live fetches, or run automated 12-hour DOM-drift healing, add encrypted Cloudflare Worker secrets directly from your terminal.
Hosted credit spend is bounded by both `DAILY_HOSTED_CREDIT_CAP` (`100` credits/day by default) and `PER_VISITOR_DAILY_CREDIT_CAP` (`10` credits/day per visitor via a daily rotating one-way HMAC hash with zero raw IP storage).
Arming new 12-hour monitors (`armMonitor`) and running interactive cloud browser verification (`verifyInteract`) still require a caller-supplied `X-Firecrawl-Api-Key`.

```bash
# Optional: enables capped free-trial compiles/live fetches and scheduled drift-heal refreshes under DAILY_HOSTED_CREDIT_CAP and PER_VISITOR_DAILY_CREDIT_CAP
npx wrangler secret put FIRECRAWL_API_KEY

# Optional: signs and verifies incoming /api/heal/:slug Firecrawl monitor webhooks
npx wrangler secret put WEBHOOK_HMAC_SECRET
```

You can inspect exact credit usage by trigger source and drift queue backlog anytime:

```bash
URL2MCP_URL="https://url2mcp.YOUR-SUBDOMAIN.workers.dev" node bin/url2mcp.mjs telemetry
```
