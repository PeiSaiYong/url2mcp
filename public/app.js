const $ = (id) => document.getElementById(id);
const state = {
  servers: [],
  server: null,
  category: "all",
  exportTab: "claude",
  exportScope: "server",
  exportSkillReqId: 0,
  key: "",
  hostedConfigured: null,
  trialRemaining: 0,
  dailyRemaining: 0,
  dailyCap: 100,
  visitorCap: 10,
  presetCount: 12,
  requestId: 0,
};

const categoryLabels = {
  llms: "LLMs & Benchmarks",
  fintech: "Fintech & Regulation",
  "tech-news": "AI & Tech News",
  markets: "Global Markets & Macro",
};

const presets = new Map([
  ["arena", ["Arena", "arena.svg", "AI leaderboards", "llms"]],
  ["ollama", ["Ollama", "ollama.png", "Model library", "llms"]],
  ["vllm", ["vLLM", "vllm.svg", "LLM serving docs", "llms"]],
  ["bis", ["BIS", "bis.svg", "Global central banks", "fintech"]],
  ["ecb", ["ECB", "ecb.svg", "Eurozone & FX rates", "fintech"]],
  ["hkma", ["HKMA", "hkma.svg", "APAC fintech & rails", "fintech"]],
  ["lobsters", ["Lobsters", "lobsters.svg", "Zero-hype tech news", "tech-news"]],
  ["ycombinator", ["Y Combinator", "ycombinator.png", "Startup directory", "tech-news"]],
  ["astral", ["Astral", "astral.png", "Python toolchain", "tech-news"]],
  ["federal-reserve", ["Federal Reserve", "federal-reserve.svg", "FOMC & policy", "markets"]],
  ["nasdaq-trader", ["Nasdaq Trader", "nasdaq-trader.svg", "Live equity halts", "markets"]],
  ["federal-register", ["Federal Register", "federal-register.svg", "US federal filings", "markets"]],
]);

function element(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `/icons.svg#${name}`);
  svg.append(use);
  return svg;
}

function setBusy(button, busy, label) {
  button.disabled = busy;
  button.setAttribute("aria-busy", String(busy));
  if (label) button.querySelector("span").textContent = label;
}

function showNotice(id, text, { success = false, action, label } = {}) {
  const notice = $(id);
  notice.hidden = false;
  notice.classList.remove("empty-result");
  notice.classList.toggle("success", success);
  notice.textContent = text;
  if (action) {
    const button = element("button", label);
    button.type = "button";
    button.addEventListener("click", action);
    notice.append(" ", button);
  }
}

const copyTimers = new WeakMap();
let copyStatusTimer;
async function copyText(text, button) {
  const use = button.querySelector("use");
  try {
    await navigator.clipboard.writeText(text);
    clearTimeout(copyStatusTimer);
    $("copy-status").textContent = "Copied to clipboard";
    copyStatusTimer = setTimeout(() => { $("copy-status").textContent = ""; }, 1600);
    use.dataset.original ??= use.getAttribute("href");
    button.classList.add("copied");
    use.setAttribute("href", "/icons.svg#check");
    clearTimeout(copyTimers.get(button));
    copyTimers.set(button, setTimeout(() => {
      button.classList.remove("copied");
      use.setAttribute("href", use.dataset.original);
    }, 1600));
  } catch {
    window.prompt("Copy this text", text);
  }
}

function post(body, includeKey = false) {
  const headers = { "Content-Type": "application/json" };
  if (includeKey && state.key) headers["X-Firecrawl-Api-Key"] = state.key;
  return { method: "POST", headers, body: JSON.stringify(body) };
}

function credits(count) {
  return `${count} credit${count === 1 ? "" : "s"}`;
}

function displayName(server) {
  return server.isPreset ? presets.get(server.slug)?.[0] || server.domain : server.domain;
}

function isCachedRoutesTool(server, tool) {
  if (!server || !tool) return false;
  return tool.name === `list_${server.slug.replace(/-/g, "_")}_routes`;
}

// Navigation and appearance
const menu = $("topnav");
function setMenu(open) {
  menu.classList.toggle("open", open);
  $("nav-toggle").setAttribute("aria-expanded", String(open));
}
$("nav-toggle").addEventListener("click", () => {
  const open = !menu.classList.contains("open");
  setMenu(open);
  if (open) menu.querySelector("a").focus({ preventScroll: true });
});
document.addEventListener("focusin", (event) => {
  if (!menu.contains(event.target) && event.target !== $("nav-toggle")) setMenu(false);
});
document.addEventListener("click", (event) => {
  if (!event.target.closest("#nav-toggle")) setMenu(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menu.classList.contains("open")) {
    setMenu(false);
    $("nav-toggle").focus();
  }
});

// Keep the URL field and submit button usable while an option is explained.
const helpButtons = document.querySelectorAll(".compile-options .info");
let pinnedHelp = null;
function showHelp(active) {
  for (const button of helpButtons) {
    button.setAttribute("aria-expanded", String(active === button));
    $(button.getAttribute("aria-controls")).hidden = active !== button;
  }
}
function dismissHelp() {
  pinnedHelp = null;
  showHelp(null);
}
for (const button of helpButtons) {
  button.addEventListener("focus", () => showHelp(button));
  button.addEventListener("blur", dismissHelp);
  button.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "mouse" && !pinnedHelp) showHelp(button);
  });
  button.addEventListener("click", () => {
    button.focus({ preventScroll: true });
    pinnedHelp = pinnedHelp === button ? null : button;
    showHelp(pinnedHelp);
  });
}
document.querySelector(".compile-options").addEventListener("pointerleave", () => {
  if (!pinnedHelp && !document.querySelector(".info:focus-visible")) showHelp(null);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") dismissHelp();
});

const navLinks = Array.from(menu.querySelectorAll("a"));
function updateNav() {
  const offset = document.querySelector("header").offsetHeight + 90;
  const bottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 3;
  const bottomLink = navLinks.at(-1);
  const active = bottom ? bottomLink : navLinks.findLast((link) =>
    document.querySelector(link.hash).getBoundingClientRect().top <= offset
  );
  for (const link of navLinks) {
    if (link === active) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
window.addEventListener("scroll", updateNav, { passive: true });
window.addEventListener("hashchange", updateNav);
window.addEventListener("resize", updateNav);

const root = document.documentElement;
$("theme-toggle").setAttribute("aria-pressed", String(root.dataset.theme === "dark"));
$("theme-toggle").addEventListener("click", () => {
  const dark = root.dataset.theme !== "dark";
  root.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#111110" : "#ffffff";
  $("theme-toggle").setAttribute("aria-pressed", String(dark));
  try { localStorage.setItem("url2mcp-theme", root.dataset.theme); } catch {}
});

// A key is only committed on submit, never on a dismissal or in browser storage.
for (const dialog of document.querySelectorAll("dialog")) {
  dialog.querySelectorAll(".dismiss").forEach((btn) => btn.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
}

const keyInput = $("byok-key-input");
let pendingAction = "";
function openKey(action = "", reasonText = "") {
  pendingAction = action;
  keyInput.value = "";
  keyInput.setCustomValidity("");
  keyInput.placeholder = state.key ? "Enter a replacement key" : "fc-…";
  $("clear-key-btn").hidden = !state.key;
  $("pending-request").hidden = !action && !reasonText;
  const name = $("server-slug").value.trim();
  const options = [];
  if ($("opt-interact").checked) options.push("Verify in a browser.");
  if ($("opt-monitor").checked) options.push("Monitor every 12 hours.");
  $("pending-request").textContent = reasonText
    ? reasonText
    : action === "compile"
      ? [`Publish ${name ? "/mcp/" + name : "a server"} for ${$("target-url-input").value.trim()}.`, ...options].join(" ")
      : action === "live" ? `Fetch live data with ${getTool().name}.` : "";
  $("save-key").textContent = action === "compile" ? "Use key & compile" :
    action === "live" ? "Use key & run" : state.key ? "Replace key" : "Use key";
  $("key-dialog").showModal();
}
function updateCompileCostLabel() {
  if (state.key) {
    $("compile-cost").textContent = "Using your Firecrawl key (tab memory only)";
    return;
  }
  if (state.hostedConfigured === true) {
    if (state.trialRemaining >= 2) {
      $("compile-cost").textContent = `Free trial: ${credits(state.trialRemaining)} left today (no key needed)`;
    } else if (state.trialRemaining === 1) {
      $("compile-cost").textContent = "Free trial: 1 live credit left today (add key to compile a site)";
    } else {
      $("compile-cost").textContent = "Free trial used today - add your Firecrawl key";
    }
    return;
  }
  $("compile-cost").textContent = "New sites need a Firecrawl key";
}
function formatServerBreakdown() {
  const total = state.total ?? state.servers.length;
  const presetsCount = state.servers.length
    ? state.servers.filter((s) => s.isPreset).length
    : state.presetCount;
  const customCount = Math.max(0, total - presetsCount);
  const countText = customCount > 0
    ? `${presetsCount} built-in presets + ${customCount} compiled server${customCount === 1 ? "" : "s"}.`
    : `${presetsCount} built-in starter presets.`;
  if (state.hostedConfigured === true) {
    return `${countText} Free pool: ${state.dailyRemaining}/${state.dailyCap} credits left today (up to ${state.visitorCap}/day per visitor).`;
  }
  return `${countText} New sites and live requests use your own key.`;
}
function showKey(visible) {
  keyInput.type = visible ? "text" : "password";
  $("show-key").setAttribute("aria-label", visible ? "Hide key" : "Show key");
  $("show-key").replaceChildren(icon(visible ? "hidden" : "eye"));
}
function useKey(key) {
  state.key = key;
  $("toggle-key-btn").classList.toggle("has-key", Boolean(key));
  $("toggle-key-btn").title = key ? "Edit or clear your Firecrawl key" : "Add your Firecrawl key";
  $("toggle-key-btn").setAttribute("aria-label", key ? "Edit or clear Firecrawl key" : "Add Firecrawl key");
  updateCompileCostLabel();
  keyInput.value = "";
  pendingAction = "";
  $("key-dialog").close();
  $("compile-alert").hidden = true;
  $("tool-alert").hidden = true;
}
$("toggle-key-btn").addEventListener("click", () => openKey());
$("show-key").addEventListener("click", () => showKey(keyInput.type === "password"));
$("key-dialog").addEventListener("close", () => {
  keyInput.value = "";
  pendingAction = "";
  keyInput.setCustomValidity("");
  showKey(false);
});
$("key-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const value = keyInput.value.trim();
  if (value.length < 8 || /\s/.test(value)) {
    keyInput.setCustomValidity("Enter a complete Firecrawl API key without spaces.");
    keyInput.reportValidity();
    return;
  }
  const action = pendingAction;
  useKey(value);
  if (action === "compile") $("compile-form").requestSubmit();
  if (action === "live") $("tool-call-form").requestSubmit();
});
keyInput.addEventListener("input", () => keyInput.setCustomValidity(""));
window.addEventListener("pagehide", () => useKey(""));
$("clear-key-btn").addEventListener("click", () => useKey(""));

// Presets are separate from user-compiled servers, which may require credits.
function renderServers() {
  $("stat-budget").textContent = String(state.total ?? state.servers.length);
  if (state.hostedConfigured !== null) {
    $("stat-budget-note").textContent = formatServerBreakdown();
  }
  const builtIn = state.servers.filter((server) => server.isPreset);
  const custom = state.servers.filter((server) => !server.isPreset);
  const available = builtIn.filter((server) => server.status === "verified");
  const verified = available.length;
  const count = available.reduce((sum, server) => sum + server.tools.length, 0);
  $("example-count").textContent = count ? `${count} tool${count === 1 ? "" : "s"}` : "presets";
  $("header-status-tag").textContent = `${verified} of ${builtIn.length} presets verified`;
  $("header-status-tag").classList.toggle("ok", verified > 0 && verified === builtIn.length);

  for (const tabBtn of $("category-tabs").children) {
    const cat = tabBtn.dataset.category;
    tabBtn.setAttribute("aria-pressed", String(cat === state.category));
    const badge = tabBtn.querySelector("span");
    if (badge) {
      const catCount = cat === "all"
        ? builtIn.length
        : builtIn.filter((s) => (s.category || presets.get(s.slug)?.[3]) === cat).length;
      badge.textContent = String(catCount);
    }
  }

  const visiblePresets = state.category === "all"
    ? builtIn
    : builtIn.filter((server) => (server.category || presets.get(server.slug)?.[3]) === state.category);

  $("preset-list").replaceChildren();
  for (const server of visiblePresets) {
    const btn = element("button", undefined, "preset");
    btn.type = "button";
    btn.dataset.slug = server.slug;
    btn.setAttribute("aria-pressed", String(state.server?.slug === server.slug));
    btn.title = server.targetUrl;
    const info = presets.get(server.slug);
    if (info) {
      const img = element("img");
      img.src = `/presets/${info[1]}`;
      img.width = img.height = 32;
      img.loading = "lazy";
      img.alt = "";
      btn.append(img);
    }
    const label = element("span");
    label.append(element("strong", displayName(server)), element("small", info?.[2] ?? `${server.tools.length} tools`));
    btn.append(label);
    btn.addEventListener("click", () => selectServer(server));
    $("preset-list").append(btn);
  }
  $("custom-servers").hidden = custom.length === 0;
  $("playground-subtitle").textContent = custom.length ? "Choose a preset or a public server" : "Try a free example from a saved snapshot";
  $("custom-select").replaceChildren(new Option("Choose a server", ""));
  $("custom-select").options[0].disabled = true;
  for (const server of custom) {
    $("custom-select").add(new Option(`${server.title} · ${server.slug}`, server.slug));
  }
}
$("category-tabs").addEventListener("click", (event) => {
  const target = event.target.closest("[data-category]");
  if (!target) return;
  const nextCategory = target.dataset.category;
  if (!nextCategory) return;
  state.category = nextCategory;
  const url = new URL(location.href);
  if (nextCategory === "all") url.searchParams.delete("category");
  else url.searchParams.set("category", nextCategory);
  history.replaceState(null, "", url);
  renderServers();
  const builtIn = state.servers.filter((s) => s.isPreset);
  const inCat = nextCategory === "all"
    ? builtIn
    : builtIn.filter((s) => (s.category || presets.get(s.slug)?.[3]) === nextCategory);
  if (inCat.length && (!state.server || !inCat.some((s) => s.slug === state.server.slug))) {
    selectServer(inCat[0], true);
  } else if (state.server) {
    renderExport();
  }
});
$("custom-select").addEventListener("change", (event) => {
  selectServer(state.servers.find((server) => server.slug === event.target.value));
});
$("try-examples").addEventListener("click", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  // The free path always opens a verified snapshot, even after a live query.
  const isExample = (server) => server?.isPreset && server.status === "verified";
  if (isExample(state.server)) {
    if (!$("reset-sample").hidden || $("opt-fresh").checked || !$("response-status").classList.contains("ok")) renderTool();
  } else {
    const first = state.servers.find(isExample);
    if (first) selectServer(first);
  }
});

const stageNames = {
  map: "Firecrawl Map",
  alexandria_check: "Scrape and check Alexandria",
  verify_gate: "Verify tools",
  deploy: "Deploy MCP server",
};

function renderVerification(server) {
  $("active-server-description").textContent = server.description;
  $("active-server-url").textContent = server.targetUrl;
  $("active-server-url").href = server.targetUrl;
  const tags = [`Version ${server.version}`, `${server.tools.length} tools`, `${credits(server.creditsUsed)} used`];
  if (server.monitorId) tags.push("Monitoring every 12h");
  $("active-server-tags").textContent = tags.join(" · ");
  $("verification-stages").replaceChildren();
  for (const stage of server.verificationReceipt.stages) {
    const li = element("li");
    const passed = ["passed", "matched"].includes(stage.status);
    li.append(
      element("strong", stageNames[stage.stage] ?? stage.label),
      element("span", `${stage.status} · ${stage.durationMs} ms`, passed ? "ok" : ""),
      element("p", stage.detail)
    );
    $("verification-stages").append(li);
  }
  $("alexandria").hidden = !server.alexandriaTools.length;
  $("alexandria-title").textContent = `Alexandria matches (${server.alexandriaTools.length})`;
  $("alexandria-tools").replaceChildren();
  for (const tool of server.alexandriaTools) {
    $("alexandria-tools").append(element("dt", tool.skillRef), element("dd", tool.description));
  }
  $("copy-demo").lastChild.textContent = server.isPreset ? "Copy demo link" : "Copy server link";
  // Keep the share action beside a public server. Presets retain it in Build details.
  const shareContainer = server.isPreset ? $("active-server-tags").parentElement : $("custom-servers");
  shareContainer.append($("copy-demo"));
}
$("copy-demo").addEventListener("click", (event) => {
  const url = new URL("/#playground", location.origin);
  url.searchParams.set(state.server.isPreset ? "preset" : "server", state.server.slug);
  if (getTool()) url.searchParams.set("tool", getTool().name);
  void copyText(url.href, event.currentTarget);
});
$("verify-btn").addEventListener("click", () => {
  const details = $("verification");
  details.hidden = !details.hidden;
  $("verify-btn").setAttribute("aria-expanded", String(!details.hidden));
});

function selectedToolName(server) {
  const requested = new URLSearchParams(location.search).get("tool");
  const saved = !server.isPreset && server.tools.find((t) => isCachedRoutesTool(server, t));
  return server.tools.find((t) => t.name === requested)?.name || saved?.name || server.tools[0]?.name || "";
}

function selectServer(server, updateUrl = true) {
  state.server = server;
  $("server-alert").hidden = true;
  if (updateUrl) {
    const url = new URL(location.href);
    url.searchParams.delete(server.isPreset ? "server" : "preset");
    url.searchParams.set(server.isPreset ? "preset" : "server", server.slug);
    url.searchParams.delete("tool");
    history.replaceState(null, "", url);
    $("compile-alert").hidden = true;
  }
  for (const button of $("preset-list").children) {
    button.setAttribute("aria-pressed", String(button.dataset.slug === server.slug));
  }
  $("custom-select").value = server.isPreset ? "" : server.slug;
  $("workspace").hidden = false;
  $("active-server-title").textContent = server.title.replace(/ \(Alexandria-Bound\)$/, "");
  $("mcp-endpoint-tag").textContent = `/mcp/${server.slug}`;
  $("copy-endpoint-btn").setAttribute("aria-label", `Copy endpoint /mcp/${server.slug}`);
  const status = $("active-server-status");
  status.classList.toggle("ok", server.status === "verified");
  if (server.status === "verified") status.replaceChildren(icon("verified"), "Verified");
  else status.textContent = server.status.replaceAll("_", " ");
  renderVerification(server);
  $("tool-selector").replaceChildren(...server.tools.map((tool) => new Option(tool.name, tool.name)));
  $("tool-selector").value = selectedToolName(server);
  $("connect-server").textContent = displayName(server);
  $("test-drift-btn").disabled = false;
  $("copy-export-btn").disabled = false;
  renderTool();
  updateNav();
}

async function loadServers() {
  $("playground").setAttribute("aria-busy", "true");
  $("server-alert").hidden = true;
  $("header-status-tag").textContent = "Loading presets…";
  try {
    const data = await (await fetch("/api/servers")).json();
    if (!data.ok || !data.servers.length) throw new Error("No servers available");
    const order = [...presets.keys()];
    const rank = (server) => order.includes(server.slug) ? order.indexOf(server.slug) : order.length;
    state.servers = data.servers.sort((a, b) => rank(a) - rank(b));
    state.total = data.total ?? data.servers.length;
    const query = new URLSearchParams(location.search);
    const reqCat = query.get("category");
    if (reqCat && (reqCat === "all" || Object.hasOwn(categoryLabels, reqCat))) {
      state.category = reqCat;
    }
    const slug = query.get("server") || query.get("preset") || state.server?.slug;
    if (slug && !state.servers.some(s => s.slug === slug) && /^[a-z0-9-]{1,48}$/.test(slug)) {
      const requested = await (await fetch(`/api/servers/${slug}`)).json();
      if (requested.ok && requested.server) state.servers.push(requested.server);
    }
    renderServers();
    const visibleDefault = state.category === "all"
      ? state.servers[0]
      : state.servers.find((s) => s.isPreset && (s.category || presets.get(s.slug)?.[3]) === state.category) || state.servers[0];
    selectServer(state.servers.find((server) => server.slug === slug) || visibleDefault, false);
    if (slug && state.server.slug !== slug) {
      showNotice("server-alert", "This server isn’t available. Showing a starter preset instead.");
    }
    if (["#export-deck", "#privacy-deck", "#telemetry-deck", "#self-host"].includes(location.hash) && window.scrollY > 0) {
      $(location.hash.slice(1)).scrollIntoView({ behavior: "instant" });
    }
  } catch {
    $("header-status-tag").textContent = "Presets unavailable";
    $("example-count").textContent = "presets";
    showNotice("server-alert", "Couldn’t load servers.", { label: "Retry", action: loadServers });
  } finally {
    $("playground").setAttribute("aria-busy", "false");
  }
}

// Tool controls are generated from each server's schema.
function getTool() {
  return state.server.tools.find((tool) => tool.name === $("tool-selector").value);
}

function renderTool() {
  const tool = getTool();
  const args = $("tool-args-container");
  args.replaceChildren();
  $("opt-fresh").checked = false;
  $("reset-sample").hidden = true;
  $("tool-help").textContent = tool?.description ?? "This server has no tools.";
  const props = tool?.inputSchema?.properties || {};
  for (const [key, prop] of Object.entries(props)) {
    if (key === "fresh") continue;
    const group = element("div", undefined, "field-group");
    const label = element("label", key);
    const required = tool.inputSchema.required?.includes(key) ?? false;
    if (required) label.append(element("span", " *"));
    const value = String(tool.sampleArgs?.[key] ?? prop.default ?? "");
    const control = element(prop.enum?.length ? "select" : "input");
    if (control instanceof HTMLSelectElement) {
      if (!required) control.add(new Option("Any", ""));
      for (const option of prop.enum) control.add(new Option(option, option));
      if (value || !required) control.value = value;
    } else {
      control.type = prop.type === "number" ? "number" : "text";
      group.classList.toggle("numeric", control.type === "number");
      control.value = value;
      control.placeholder = required ? prop.description || key : "Optional";
    }
    control.id = `arg-${key}`;
    label.htmlFor = control.id;
    control.title = prop.description || key;
    control.required = required;
    control.dataset.argKey = key;
    group.append(label, control);
    args.append(group);
  }
  if (tool && !args.childElementCount) args.append(element("p", "No arguments needed.", "helper"));
  renderExport();
  // Compilation saves a sample route list. Only load keyless results automatically.
  if (tool && state.server.status === "verified" && (state.server.isPreset || isCachedRoutesTool(state.server, tool))) {
    void runTool(tool.sampleArgs || {}, false);
  } else resetOutput();
}
$("reset-sample").addEventListener("click", () => {
  renderTool();
  $("tool-selector").focus();
});
$("tool-call-form").addEventListener("input", (event) => {
  if (event.target === $("tool-selector")) return;
  $("reset-sample").hidden = false;
  resetOutput();
});
$("tool-selector").addEventListener("change", () => {
  const url = new URL(location.href);
  url.searchParams.set(state.server.isPreset ? "preset" : "server", state.server.slug);
  url.searchParams.set("tool", getTool().name);
  history.replaceState(null, "", url);
  renderTool();
});


// Keep code output as text, including strings returned by external sites.
function renderJSON(pre, value) {
  const formatted = JSON.stringify(value, null, 2);
  if (formatted.length > 100_000) {
    pre.textContent = formatted;
    return;
  }
  const tokens = /"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi;
  pre.replaceChildren();
  let end = 0;
  for (const match of formatted.matchAll(tokens)) {
    const text = match[0];
    if (match.index > end) pre.append(formatted.slice(end, match.index));
    end = match.index + text.length;
    const type = text.startsWith('"') ? (formatted[end] === ":" ? "key" : "string") : "literal";
    pre.append(element("span", text, `json-${type}`));
  }
  pre.append(formatted.slice(end));
}

function resetOutput() {
  state.requestId++;
  $("tool-alert").hidden = true;
  $("response-status").textContent = "";
  $("response-status").className = "";
  $("call-receipt-strip").hidden = true;
  $("tool-output").textContent = "Run the tool to see its JSON response.";
  $("copy-output-btn").disabled = $("expand-btn").disabled = true;
  setBusy($("run-tool-btn"), false, "Run tool");
  $("run-tool-btn").disabled = !getTool();
}

function renderReceipt(receipt) {
  const bar = $("call-receipt-strip");
  const live = receipt.executionMode === "live_firecrawl";
  const date = new Intl.DateTimeFormat("en", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  }).format(new Date(receipt.fetchedAt));
  bar.replaceChildren(
    element("span", live ? "Live Firecrawl fetch" : "Saved snapshot"),
    element("span", date),
    element("span", credits(receipt.creditsUsed)),
  );
  if (receipt.alexandriaRef) bar.append(element("span", receipt.alexandriaRef));
  bar.hidden = false;
}

const keyAction = { action: () => openKey(), label: "Edit Firecrawl key" };

async function runTool(args, includeKey) {
  const server = state.server;
  const tool = getTool();
  if (!tool) return;
  resetOutput();
  const requestId = state.requestId;
  const pre = $("tool-output");
  const status = $("response-status");
  setBusy($("run-tool-btn"), true, "Running…");
  pre.textContent = `Calling ${tool.name}…`;
  pre.scrollTo(0, 0);
  try {
    const response = await fetch(`/mcp/${server.slug}`, post({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name: tool.name, arguments: args },
    }, includeKey));
    const json = await response.json();
    if (requestId !== state.requestId) return;
    const result = json.result;
    let output = result?.structuredContent ?? json;
    if (result?.isError) {
      const text = result.content?.[0]?.text;
      try { output = JSON.parse(text); } catch { output = { error: text }; }
    }
    if (!response.ok || json.error || result?.isError) {
      status.textContent = "Error";
      status.className = "error";
      const message = json.error?.message || output.error || "Tool call failed.";
      if (/free.*trial|daily hosted|daily free credit/i.test(message)) {
        showNotice("tool-alert", message, { action: () => openKey("live", message), label: "Add Firecrawl key" });
      } else if (/no verified snapshot|no matching record/i.test(message)) {
        showNotice("tool-alert", "No saved result for these inputs. Select Live fetch and run the tool again.");
      } else if (/api key|rejected this|key and/i.test(message)) {
        showNotice("tool-alert", "Check your Firecrawl key before making another live request.", keyAction);
      } else {
        showNotice("tool-alert", message);
      }
    } else {
      status.textContent = `${response.status} OK`;
      status.className = "ok";
      if (output.receipt) renderReceipt(output.receipt);
      const data = output.data;
      if (data?.count === 0 || data?.matches?.length === 0 || data?.modelA === null || data?.modelB === null) {
        showNotice("tool-alert", "No matches for those inputs. Try another value or reset the example.");
        $("tool-alert").classList.add("empty-result");
      }
    }
    renderJSON(pre, output);
    if (output.receipt?.creditsUsed || includeKey || !response.ok || json.error || result?.isError) {
      void loadTelemetry();
    }
  } catch {
    if (requestId !== state.requestId) return;
    status.textContent = "Error";
    status.className = "error";
    renderJSON(pre, { error: "Couldn’t reach the server. Please try again." });
  } finally {
    if (requestId === state.requestId) {
      setBusy($("run-tool-btn"), false, "Run tool");
      $("copy-output-btn").disabled = $("expand-btn").disabled = false;
    }
  }
}

$("tool-call-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const args = {};
  for (const control of $("tool-args-container").querySelectorAll("[data-arg-key]")) {
    const value = control.value.trim();
    if (value) args[control.dataset.argKey] = control.type === "number" ? Number(value) : value;
  }
  if ($("opt-fresh").checked) args.fresh = true;
  const neededLiveCredits =
    state.server?.slug === "ycombinator" &&
    getTool()?.name === "search_yc_companies" &&
    Boolean(args.batch)
      ? 3
      : 1;
  const hasFreeLiveTrial = state.hostedConfigured === true && state.trialRemaining >= neededLiveCredits;
  if (args.fresh && !state.key && !hasFreeLiveTrial) return openKey("live");
  // Send a saved personal key on live fetches, uncached custom-server calls, or whenever hosted budget may be active so the caller's key is billed instead of hosted credits.
  const includeKey = Boolean(args.fresh || (state.key && (!state.server.isPreset || state.hostedConfigured !== false)));
  void runTool(args, includeKey);
});
$("expand-btn").addEventListener("click", () => {
  $("expanded-output").replaceChildren(...$("tool-output").cloneNode(true).childNodes);
  $("output-dialog").showModal();
  $("expanded-output").scrollTo(0, 0);
});
for (const button of document.querySelectorAll(".copy-output")) {
  button.addEventListener("click", () => copyText($("tool-output").textContent, button));
}

// Compilation
$("target-url-input").addEventListener("input", (event) => {
  $("name-field").hidden = true;
  $("server-slug").value = "";
  event.target.removeAttribute("aria-invalid");
  $("compile-alert").hidden = true;
});
$("compile-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if ($("compile-submit-btn").disabled) return;
  $("compile-alert").hidden = true;
  const input = $("target-url-input");
  let url;
  try {
    url = new URL(input.value.trim());
    if (url.protocol !== "https:") throw new Error();
    if (url.username || url.password) throw new Error();
  } catch {
    input.setAttribute("aria-invalid", "true");
    showNotice("compile-alert", "Enter a public HTTPS URL, such as https://docs.astral.sh.");
    input.focus();
    return;
  }
  const name = $("server-slug").value.trim();
  if (!$("name-field").hidden && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    showNotice("compile-alert", "Choose a name with lowercase letters, numbers and hyphens.");
    $("server-slug").focus();
    return;
  }
  url.hash = "";
  input.removeAttribute("aria-invalid");
  const existing = state.servers.find((s) => new URL(s.targetUrl).href === url.href);
  const monitor = $("opt-monitor").checked;
  const verify = $("opt-interact").checked;
  const canReuse = existing && (!name || existing.slug === name) && (!monitor || existing.monitorId);
  const neededCredits = 2 + (verify ? 2 : 0);
  if (monitor && !existing?.monitorId && !state.key) {
    openKey("compile", "12-hour drift monitoring creates a recurring job in Firecrawl and requires your own Firecrawl key. Uncheck Monitor every 12h to use free trial credits.");
    return;
  }
  if (verify && !canReuse && !state.key) {
    openKey("compile", "Interactive browser verification runs a cloud browser session and requires your own Firecrawl key. Uncheck Verify in browser to use free trial credits.");
    return;
  }
  if (!canReuse && !state.key && state.hostedConfigured === true && state.trialRemaining < neededCredits) {
    openKey(
      "compile",
      `Compiling this site needs ${credits(neededCredits)} (${credits(state.trialRemaining)} left in today's free trial). Add your own Firecrawl key to continue.`
    );
    return;
  }
  setBusy($("compile-submit-btn"), true, "Compiling…");
  input.readOnly = true;
  $("server-slug").readOnly = true;
  $("opt-monitor").disabled = $("opt-interact").disabled = true;
  try {
    const res = await fetch("/api/compile", post({
      url: url.href,
      slug: name || existing?.slug,
      verifyInteract: verify,
      armMonitor: monitor,
    }, !canReuse));
    const data = await res.json();
    if (!res.ok || !data.ok) {
      if (data.code === "firecrawl_key_required") {
        openKey("compile");
        return;
      }
      if (
        data.code === "byok_required_for_monitor" ||
        data.code === "byok_required_for_interact" ||
        data.code === "visitor_trial_exhausted" ||
        data.code === "hosted_budget_paused"
      ) {
        void loadTelemetry();
        openKey("compile", data.error);
        return;
      }
      if (data.code === "slug_conflict" || data.code === "reserved_slug") {
        $("name-field").hidden = false;
        showNotice("compile-alert", data.error);
        $("server-slug").focus();
        return;
      }
      if (res.status === 401 || res.status === 403 || data.code === "invalid_api_key") {
        showNotice("compile-alert", "Firecrawl could not use this key. Check the key and try again.", keyAction);
        return;
      }
      showNotice("compile-alert", data.error || `Compilation failed (HTTP ${res.status}).`);
      return;
    }
    const server = data.server;
    const idx = state.servers.findIndex((s) => s.slug === server.slug);
    if (idx >= 0) state.servers[idx] = server;
    else {
      state.servers.push(server);
      if (!data.idempotentNoOp) state.total = (state.total ?? state.servers.length - 1) + 1;
    }
    $("name-field").hidden = true;
    $("server-slug").value = "";
    renderServers();
    selectServer(server);
    let message = data.idempotentNoOp
      ? `Loaded ${server.slug} at no extra cost.`
      : `Published /mcp/${server.slug} using ${credits(server.creditsUsed)}.`;
    if (verify && data.idempotentNoOp) message += " Saved builds skip the new browser check.";
    if (monitor && server.monitorId) message += " Monitoring every 12 hours.";
    showNotice("compile-alert", message, {
      success: true,
      label: "Open in playground",
      action: () => {
        location.hash = "playground";
        $("workspace").scrollIntoView();
        $("tool-selector").focus({ preventScroll: true });
      },
    });
    void loadTelemetry();
  } catch {
    showNotice("compile-alert", "Couldn’t compile the site. Please try again.");
  } finally {
    setBusy($("compile-submit-btn"), false, "Compile MCP");
    input.readOnly = false;
    $("server-slug").readOnly = false;
    $("opt-monitor").disabled = $("opt-interact").disabled = false;
  }
});

// Connection snippets follow the selected server or bundle scope.
function endpoint() {
  return `${location.origin}/mcp/${state.server.slug}`;
}
function activeExportTarget() {
  if (state.exportScope === "hub") {
    return {
      slug: "hub",
      label: `all ${state.presetCount} presets hub`,
      url: `${location.origin}/mcp/hub`,
      isBundle: true,
    };
  }
  if (state.exportScope === "category") {
    const cat = state.category !== "all"
      ? state.category
      : (state.server.category || presets.get(state.server.slug)?.[3] || "llms");
    return {
      slug: cat,
      label: `${categoryLabels[cat] || cat} bundle`,
      url: `${location.origin}/mcp/${cat}`,
      isBundle: true,
    };
  }
  return {
    slug: state.server.slug,
    label: displayName(state.server),
    url: endpoint(),
    isBundle: false,
  };
}
$("copy-endpoint-btn").addEventListener("click", (event) => copyText(endpoint(), event.currentTarget));
$("copy-export-btn").addEventListener("click", (event) => copyText($("export-code").textContent, event.currentTarget));

function renderExport() {
  const reqId = ++state.exportSkillReqId;
  $("copy-export-btn").disabled = false;
  const { skillMarkdown } = state.server;
  const target = activeExportTarget();
  const slug = target.slug;
  const targetUrl = target.url;
  const tab = state.exportTab;
  const name = `url2mcp-${slug}`;
  const code = $("export-code");
  const caption = $("export-caption");
  $("connect-server").textContent = target.label;
  if (tab === "claude") {
    caption.textContent = "Run in your terminal";
    code.textContent = `claude mcp add --transport http ${name} ${targetUrl}`;
  } else if (tab === "cursor" || tab === "antigravity") {
    caption.textContent = tab === "cursor" ? ".cursor/mcp.json" : "mcp_config.json";
    const field = tab === "cursor" ? "url" : "serverUrl";
    renderJSON(code, { mcpServers: { [name]: { [field]: targetUrl } } });
  } else if (tab === "curl") {
    const tool = getTool();
    const serverCat = state.server.category || presets.get(state.server.slug)?.[3];
    const inTargetBundle = target.slug === "hub" || serverCat === target.slug;
    const canCallViaTarget = Boolean(tool && (!target.isBundle || (state.server.isPreset && inTargetBundle)));
    const needsKey = Boolean(tool && !state.server.isPreset && !isCachedRoutesTool(state.server, tool));
    caption.textContent = canCallViaTarget
      ? (needsKey ? "Run in your terminal (requires FIRECRAWL_API_KEY)" : "Run the sample in your terminal")
      : "List all tools on this endpoint";
    const rpc = canCallViaTarget
      ? { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool.name, arguments: tool.sampleArgs ?? {} } }
      : { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const body = JSON.stringify(rpc).replaceAll("'", "'\\''");
    const keyHeader = canCallViaTarget && needsKey
      ? ` \\\n  -H "X-Firecrawl-Api-Key: \${FIRECRAWL_API_KEY:?Set FIRECRAWL_API_KEY first}"`
      : "";
    code.textContent = `curl -fsS ${targetUrl} \\\n  -H 'Content-Type: application/json'${keyHeader} \\\n  -d '${body}'`;
  } else if (tab === "cli") {
    caption.textContent = "Run from the URL2MCP repository · TOON output";
    const tool = getTool();
    const needsKey = Boolean(tool && !state.server.isPreset && !isCachedRoutesTool(state.server, tool));
    const command = `URL2MCP_URL=${location.origin} node bin/url2mcp.mjs`;
    const shQuote = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
    const flags = Object.entries(tool?.sampleArgs ?? {}).map(([key, value]) =>
      `--arg ${key}=${shQuote(value)}`
    ).join(" ");
    const keyFlag = needsKey ? ' --api-key "${FIRECRAWL_API_KEY:?Set FIRECRAWL_API_KEY first}"' : "";
    code.textContent = tool && !target.isBundle
      ? `${command}\n${command} call ${slug} ${tool.name} ${flags}${keyFlag}`.trim()
      : `${command}\n${command} view ${slug}`;
  } else {
    caption.textContent = `Firecrawl Team Skill · /skill/${slug}`;
    if (target.isBundle) {
      $("copy-export-btn").disabled = true;
      code.textContent = `Loading /skill/${slug}…`;
      void fetch(`/skill/${slug}`)
        .then((res) => (res.ok ? res.text() : `curl -fsS ${location.origin}/skill/${slug}`))
        .then((text) => {
          if (reqId === state.exportSkillReqId && state.exportTab === "skill" && activeExportTarget().slug === slug) {
            code.textContent = text;
            $("copy-export-btn").disabled = false;
          }
        })
        .catch(() => {
          if (reqId === state.exportSkillReqId && state.exportTab === "skill" && activeExportTarget().slug === slug) {
            code.textContent = `curl -fsS ${location.origin}/skill/${slug}`;
            $("copy-export-btn").disabled = false;
          }
        });
    } else {
      // A development proxy may terminate HTTPS before the Worker sees the request.
      const generatedOrigin = new URL(state.server.configs.endpoint).origin;
      code.textContent = skillMarkdown.replaceAll(generatedOrigin, location.origin);
    }
  }
  code.scrollTo(0, 0);
}
$("export-scope").addEventListener("click", (event) => {
  const target = event.target.closest("[data-scope]");
  if (!target) return;
  state.exportScope = target.dataset.scope;
  for (const btn of $("export-scope").children) btn.setAttribute("aria-pressed", String(btn === target));
  if (state.server) renderExport();
});
$("export-tabs").addEventListener("click", (event) => {
  const target = event.target.closest("[data-tab]");
  if (!target) return;
  state.exportTab = target.dataset.tab;
  for (const btn of $("export-tabs").children) btn.setAttribute("aria-pressed", String(btn === target));
  if (state.server) renderExport();
});

function statRow(label, value) {
  const row = element("div", undefined, "stat-row");
  row.append(element("span", label), element("span", value));
  return row;
}

let usageRequest = 0;
async function loadTelemetry() {
  const request = ++usageRequest;
  $("telemetry-alert").hidden = true;
  setBusy($("refresh-stats"), true);
  try {
    const response = await fetch("/api/telemetry");
    const data = await response.json();
    if (request !== usageRequest) return;
    if (!response.ok || !data.ok) throw new Error("Usage unavailable");
    const hb = data.hostedBudget || {};
    state.hostedConfigured = Boolean(hb.configured);
    state.dailyCap = Number(hb.dailyCap ?? 100);
    state.dailyRemaining = Number(hb.remainingToday ?? 0);
    state.visitorCap = Number(hb.visitorCap ?? 10);
    const visitorRemaining = Number(hb.visitorRemainingToday ?? state.visitorCap);
    state.trialRemaining = state.hostedConfigured && !hb.paused
      ? Math.max(0, Math.min(state.dailyRemaining, visitorRemaining))
      : 0;
    if (Number.isInteger(data.presetCount)) {
      state.presetCount = data.presetCount;
    }
    if (Number.isInteger(data.serverCount)) {
      state.total = data.serverCount;
      $("stat-budget").textContent = String(state.total);
    }
    updateCompileCostLabel();
    $("stat-budget-note").textContent = formatServerBreakdown();
    const spend = data.spendByTrigger.filter(row => row.trigger_source !== "preset_seed").map((row) =>
      statRow(row.trigger_source.replaceAll("_", " "), `${credits(row.total_credits)} · ${row.calls}×`));
    $("stat-triggers").replaceChildren(...(spend.length ? spend : [element("p", "No credits used.", "helper")]));
    const counts = new Map([["queued", 0], ["completed", 0]]);
    for (const { status, count } of data.driftQueue.countsByStatus) counts.set(status, count);
    $("stat-queue").replaceChildren(...Array.from(counts, ([status, count]) =>
      statRow(status.charAt(0).toUpperCase() + status.slice(1).replaceAll("_", " "), count)));
  } catch {
    if (request !== usageRequest) return;
    showNotice("telemetry-alert", "Couldn’t refresh usage. Try again in a moment.");
    $("stat-budget-note").textContent = "Current usage unavailable.";
  } finally {
    if (request === usageRequest) setBusy($("refresh-stats"), false);
  }
}
$("refresh-stats").addEventListener("click", loadTelemetry);
$("test-drift-btn").addEventListener("click", () => {
  const targetSlug = state.server.slug;
  $("drift-dialog").dataset.slug = targetSlug;
  $("drift-server").textContent = targetSlug;
  $("drift-billing-note").textContent = state.hostedConfigured === true
    ? "It does not use your browser Firecrawl key, but this server has a hosted key configured and may run a 1-credit refresh check."
    : state.hostedConfigured === false
      ? "It does not use your Firecrawl key and queues the change without running a billed scrape."
      : "It never uses your browser Firecrawl key; if a hosted key is configured on this server, it may run a 1-credit refresh check.";
  $("drift-dialog").showModal();
});
$("confirm-drift").addEventListener("click", async () => {
  const slug = $("drift-dialog").dataset.slug || state.server.slug;
  $("drift-dialog").close();
  $("test-drift-btn").disabled = true;
  const note = $("drift-test-note");
  note.textContent = "Sending test event…";
  try {
    const res = await fetch(`/api/heal/${slug}`, post({
      triggerSource: "ui_drift_test",
      diffSummary: "Simulated DOM heading shift check",
      healDepth: 0,
      force: true,
    }));
    const data = await res.json();
    note.textContent = data.status === "deferred" && data.deferReason === "hosted_key_unconfigured"
      ? `Queued a test for ${slug}. This instance records changes without automatically rebuilding servers.`
      : data.status === "deferred"
      ? `Queued ${slug} (event ${data.eventId.slice(0, 8)}). ${data.deferReason.replaceAll("_", " ")}.`
      : data.status === "healed"
        ? `Updated ${slug} from v${data.previousVersion} to v${data.newVersion} using ${credits(data.creditsUsed)}.`
        : data.error || data.status || "The webhook test failed.";
    if (data.status === "healed") await loadServers();
    void loadTelemetry();
  } catch {
    note.textContent = "Couldn’t send the test event.";
  } finally {
    $("test-drift-btn").disabled = false;
  }
});

// Setup snippets are static. Switching the guide never runs a command.
const setupOptions = document.querySelectorAll("[data-setup]");
function chooseSetup(target) {
  for (const option of setupOptions) {
    const selected = option.dataset.setup === target;
    option.setAttribute("aria-pressed", String(selected));
    $(option.getAttribute("aria-controls")).hidden = !selected;
  }
}
for (const option of setupOptions) {
  option.addEventListener("click", () => {
    chooseSetup(option.dataset.setup);
    const url = new URL(location.href);
    if (option.dataset.setup === "cloudflare") url.searchParams.set("setup", "cloudflare");
    else url.searchParams.delete("setup");
    url.hash = "self-host";
    history.replaceState(null, "", url);
    updateNav();
  });
}
for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", () => copyText($(button.dataset.copy).textContent, button));
}

function restoreLocation() {
  const query = new URLSearchParams(location.search);
  chooseSetup(query.get("setup") === "cloudflare" ? "cloudflare" : "local");
  if (!state.servers.length) return;
  const slug = query.get("server") || query.get("preset");
  const server = state.servers.find(s => s.slug === slug) || state.servers[0];
  // A jump to another section alone must preserve typed arguments and live results.
  if (state.server?.slug !== server.slug || $("tool-selector").value !== selectedToolName(server)) {
    if ($("output-dialog").open) $("output-dialog").close();
    if (pendingAction === "live") $("key-dialog").close();
    $("compile-alert").hidden = true;
    selectServer(server, false);
  }
  updateNav();
}
window.addEventListener("popstate", restoreLocation);
restoreLocation();
void loadServers();
void loadTelemetry();
updateNav();
