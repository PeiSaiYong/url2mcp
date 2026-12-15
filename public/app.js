const state = {
  servers: [],
  activeSlug: null,
  activeToolName: null,
  activeExportTab: "claude",
  lastOutputText: "",
};

const el = {
  headerStatusTag: document.getElementById("header-status-tag"),
  toggleKeyBtn: document.getElementById("toggle-key-btn"),
  keyDrawer: document.getElementById("key-drawer"),
  byokKeyInput: document.getElementById("byok-key-input"),
  clearKeyBtn: document.getElementById("clear-key-btn"),
  compileForm: document.getElementById("compile-form"),
  targetUrlInput: document.getElementById("target-url-input"),
  compileSubmitBtn: document.getElementById("compile-submit-btn"),
  optInteract: document.getElementById("opt-interact"),
  optMonitor: document.getElementById("opt-monitor"),
  compileAlert: document.getElementById("compile-alert"),
  presetCountTag: document.getElementById("preset-count-tag"),
  presetList: document.getElementById("preset-list"),
  activeTitle: document.getElementById("active-server-title"),
  activeUrl: document.getElementById("active-server-url"),
  activeTags: document.getElementById("active-server-tags"),
  stagesGrid: document.getElementById("verification-stages"),
  mcpEndpointTag: document.getElementById("mcp-endpoint-tag"),
  toolSelector: document.getElementById("tool-selector"),
  toolCallForm: document.getElementById("tool-call-form"),
  toolArgsContainer: document.getElementById("tool-args-container"),
  runToolBtn: document.getElementById("run-tool-btn"),
  optFresh: document.getElementById("opt-fresh"),
  callReceiptStrip: document.getElementById("call-receipt-strip"),
  toolOutput: document.getElementById("tool-output"),
  copyOutputBtn: document.getElementById("copy-output-btn"),
  exportTabs: document.getElementById("export-tabs"),
  exportCaption: document.getElementById("export-caption"),
  exportCode: document.getElementById("export-code"),
  copyExportBtn: document.getElementById("copy-export-btn"),
  statBudget: document.getElementById("stat-budget"),
  statBudgetNote: document.getElementById("stat-budget-note"),
  statTriggers: document.getElementById("stat-triggers"),
  statQueue: document.getElementById("stat-queue"),
  testDriftBtn: document.getElementById("test-drift-btn"),
  driftTestNote: document.getElementById("drift-test-note"),
};

function getByokHeaders() {
  const key = el.byokKeyInput.value.trim();
  return key ? { "X-Firecrawl-Api-Key": key } : {};
}

function getActiveServer() {
  return state.servers.find((s) => s.slug === state.activeSlug) || state.servers[0] || null;
}

function showCompileAlert(message, isSuccess = false) {
  el.compileAlert.textContent = message;
  el.compileAlert.classList.remove("hidden", "success");
  if (isSuccess) el.compileAlert.classList.add("success");
}

function hideCompileAlert() {
  el.compileAlert.classList.add("hidden");
}

function renderPresets() {
  el.presetList.replaceChildren();
  const verifiedCount = state.servers.filter((s) => s.status === "verified").length;
  el.presetCountTag.textContent = `${state.servers.length} SERVERS`;
  el.headerStatusTag.textContent = `${verifiedCount}/${state.servers.length} VERIFIED`;

  for (const server of state.servers) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `preset-btn${server.slug === state.activeSlug ? " active" : ""}`;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(server.slug === state.activeSlug));

    const top = document.createElement("div");
    top.className = "preset-btn-top";

    const slugEl = document.createElement("span");
    slugEl.className = "preset-slug";
    slugEl.textContent = server.slug;

    const badgeEl = document.createElement("span");
    badgeEl.className = `meta-tag ${server.alexandriaTools.length > 0 ? "accent" : "ok"}`;
    badgeEl.textContent =
      server.alexandriaTools.length > 0
        ? `ALEXANDRIA (${server.alexandriaTools.length})`
        : `${server.tools.length} TOOLS`;

    top.append(slugEl, badgeEl);

    const domainEl = document.createElement("span");
    domainEl.className = "preset-domain";
    domainEl.textContent = server.domain;

    const descEl = document.createElement("span");
    descEl.className = "preset-desc";
    descEl.textContent = server.description;

    btn.append(top, domainEl, descEl);
    btn.addEventListener("click", () => {
      state.activeSlug = server.slug;
      state.activeToolName = server.tools[0]?.name || null;
      renderAll();
      void runActiveToolCall();
    });

    el.presetList.append(btn);
  }
}

function renderActiveServer() {
  const server = getActiveServer();
  if (!server) return;

  el.activeTitle.textContent = server.title;
  el.activeUrl.textContent = server.targetUrl;
  el.mcpEndpointTag.textContent = `/mcp/${server.slug}`;

  el.activeTags.replaceChildren();
  const statusTagText =
    server.status === "verified"
      ? `VERIFIED ${server.tools.length}/${server.tools.length}`
      : server.status.replace(/_/g, " ").toUpperCase();
  const statusTagCls = server.status === "verified" ? "ok" : "accent";
  const tags = [
    { text: statusTagText, cls: statusTagCls },
    { text: `V${server.version}`, cls: "" },
    { text: `${server.creditsUsed} CREDITS`, cls: "" },
  ];
  if (server.alexandriaTools.length > 0) {
    tags.unshift({ text: `ALEXANDRIA ${server.alexandriaTools.length} BOUND`, cls: "accent" });
  }
  for (const t of tags) {
    const span = document.createElement("span");
    span.className = `meta-tag ${t.cls}`.trim();
    span.textContent = t.text;
    el.activeTags.append(span);
  }

  // Render 4 verification stages
  el.stagesGrid.replaceChildren();
  for (const stage of server.verificationReceipt.stages || []) {
    const card = document.createElement("div");
    card.className = "stage-card";

    const head = document.createElement("div");
    head.className = "stage-head";

    const name = document.createElement("span");
    name.className = "stage-name";
    name.textContent = stage.label;

    const st = document.createElement("span");
    st.className = `stage-status ${stage.status}`;
    st.textContent = `${stage.status} (${stage.durationMs}ms)`;

    const detail = document.createElement("p");
    detail.className = "stage-detail";
    detail.textContent = stage.detail;

    head.append(name, st);
    card.append(head, detail);
    el.stagesGrid.append(card);
  }

  // Render tool selector buttons
  el.toolSelector.replaceChildren();
  if (!server.tools.some((t) => t.name === state.activeToolName)) {
    state.activeToolName = server.tools[0]?.name || null;
  }

  for (const tool of server.tools) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `tool-btn${tool.name === state.activeToolName ? " active" : ""}`;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(tool.name === state.activeToolName));
    btn.textContent = tool.name;
    btn.addEventListener("click", () => {
      state.activeToolName = tool.name;
      renderActiveServer();
      renderExportSnippet();
    });
    el.toolSelector.append(btn);
  }

  renderToolArgs(server);
}

function renderToolArgs(server) {
  el.toolArgsContainer.replaceChildren();
  const tool = server.tools.find((t) => t.name === state.activeToolName);
  if (!tool) return;

  const props = tool.inputSchema?.properties || {};
  const entries = Object.entries(props).filter(([key]) => key !== "fresh");
  if (entries.length === 0) {
    const p = document.createElement("p");
    p.className = "field-helper";
    p.textContent = "This tool takes no arguments. Click Run tools/call directly.";
    el.toolArgsContainer.append(p);
    return;
  }

  for (const [key, prop] of entries) {
    const group = document.createElement("div");
    group.className = "field-group";

    const label = document.createElement("label");
    label.setAttribute("for", `arg-${key}`);
    const isReq = (tool.inputSchema.required || []).includes(key);
    label.textContent = `${key}${isReq ? " *" : ""}`;

    let control;
    const defaultVal = tool.sampleArgs?.[key] ?? prop.default ?? "";
    if (Array.isArray(prop.enum) && prop.enum.length > 0) {
      control = document.createElement("select");
      if (!isReq) {
        const blankOpt = document.createElement("option");
        blankOpt.value = "";
        blankOpt.textContent = "Any (unfiltered)";
        if (String(defaultVal) === "") blankOpt.selected = true;
        control.append(blankOpt);
      }
      for (const optionVal of prop.enum) {
        const opt = document.createElement("option");
        opt.value = optionVal;
        opt.textContent = optionVal;
        if (String(defaultVal) === optionVal) opt.selected = true;
        control.append(opt);
      }
    } else {
      control = document.createElement("input");
      control.type = prop.type === "number" ? "number" : "text";
      control.value = String(defaultVal);
      control.placeholder = prop.description;
    }

    control.id = `arg-${key}`;
    control.dataset.argKey = key;
    control.dataset.argType = prop.type;

    group.append(label, control);
    el.toolArgsContainer.append(group);
  }
}

function renderExportSnippet() {
  const server = getActiveServer();
  if (!server) return;

  const origin = window.location.origin;
  const endpoint = `${origin}/mcp/${server.slug}`;
  const firstTool = server.tools[0];
  const sampleFlags = firstTool
    ? Object.entries(firstTool.sampleArgs || {})
        .map(([k, v]) => `--arg ${k}=${JSON.stringify(String(v))}`)
        .join(" ")
    : "";

  const tab = state.activeExportTab;
  let caption = "";
  let snippet = "";

  if (tab === "claude") {
    caption = "CLAUDE CODE - STREAMABLE HTTP";
    snippet = `claude mcp add --transport http url2mcp-${server.slug} ${endpoint}`;
  } else if (tab === "cursor") {
    caption = "CURSOR - .cursor/mcp.json";
    snippet = JSON.stringify(
      { mcpServers: { [`url2mcp-${server.slug}`]: { url: endpoint } } },
      null,
      2
    );
  } else if (tab === "antigravity") {
    caption = "ANTIGRAVITY - mcp_config.json";
    snippet = JSON.stringify(
      { mcpServers: { [`url2mcp-${server.slug}`]: { serverUrl: endpoint } } },
      null,
      2
    );
  } else if (tab === "cli") {
    caption = "AXI CLI - TOKEN-ORIENTED OBJECT NOTATION (TOON)";
    snippet = [
      `# List verified servers`,
      `URL2MCP_URL=${origin} node bin/url2mcp.mjs`,
      ``,
      `# Call ${firstTool?.name || "tool"} directly`,
      `URL2MCP_URL=${origin} node bin/url2mcp.mjs call ${server.slug} ${firstTool?.name || ""} ${sampleFlags}`.trim(),
    ].join("\n");
  } else {
    caption = `FIRECRAWL TEAM SKILL - /skill/${server.slug}`;
    snippet = server.skillMarkdown;
  }

  el.exportCaption.textContent = caption;
  el.exportCode.textContent = snippet;

  for (const btn of el.exportTabs.querySelectorAll(".tab-btn")) {
    const isActive = btn.dataset.tab === tab;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  }
}

async function runActiveToolCall() {
  const server = getActiveServer();
  if (!server || !state.activeToolName) return;

  const args = {};
  for (const control of el.toolArgsContainer.querySelectorAll("[data-arg-key]")) {
    const key = control.dataset.argKey;
    const type = control.dataset.argType;
    const raw = control.value.trim();
    if (!raw) continue;
    args[key] = type === "number" ? Number(raw) : raw;
  }
  if (el.optFresh.checked) {
    args.fresh = true;
  }

  el.runToolBtn.disabled = true;
  el.toolOutput.classList.add("loading");
  el.toolOutput.textContent = `Calling POST /mcp/${server.slug} (${state.activeToolName})...`;

  try {
    const includeKey = el.optFresh.checked || !server.isPreset;
    const res = await fetch(`/mcp/${server.slug}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(includeKey ? getByokHeaders() : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: {
          name: state.activeToolName,
          arguments: args,
        },
      }),
    });

    const json = await res.json();
    const structured = json?.result?.structuredContent;

    el.callReceiptStrip.replaceChildren();
    if (structured?.receipt) {
      const r = structured.receipt;
      const items = [
        { text: r.executionMode === "live_firecrawl" ? "LIVE FIRECRAWL" : "VERIFIED SNAPSHOT CACHE", cls: r.executionMode === "live_firecrawl" ? "accent" : "ok" },
        { text: `COST: ${r.creditsUsed} CREDITS`, cls: "" },
      ];
      if (r.scrapeId) items.push({ text: `SCRAPE: ${r.scrapeId.slice(0, 14)}`, cls: "" });
      if (r.alexandriaRef) items.push({ text: r.alexandriaRef, cls: "accent" });
      for (const item of items) {
        const tag = document.createElement("span");
        tag.className = `meta-tag ${item.cls}`.trim();
        tag.textContent = item.text;
        el.callReceiptStrip.append(tag);
      }
      el.callReceiptStrip.classList.remove("hidden");
    } else {
      el.callReceiptStrip.classList.add("hidden");
    }

    const formatted = JSON.stringify(structured ?? json, null, 2);
    state.lastOutputText = formatted;
    el.toolOutput.textContent = formatted;
    void loadTelemetry();
  } catch (err) {
    el.toolOutput.textContent = JSON.stringify({ ok: false, error: String(err) }, null, 2);
  } finally {
    el.runToolBtn.disabled = false;
    el.toolOutput.classList.remove("loading");
  }
}

async function loadServers(options = { autoRunTool: true }) {
  const res = await fetch("/api/servers");
  const json = await res.json();
  state.servers = json.servers || [];
  if (!state.activeSlug && state.servers.length > 0) {
    state.activeSlug = state.servers[0].slug;
    state.activeToolName = state.servers[0].tools[0]?.name || null;
  }
  renderAll();
  if (options.autoRunTool) {
    await runActiveToolCall();
  }
}

async function loadTelemetry() {
  try {
    const res = await fetch("/api/telemetry");
    const data = await res.json();
    if (!data.ok) return;

    const b = data.hostedBudget;
    el.statBudget.textContent = `${b.usedToday} / ${b.dailyCap} cr`;
    el.statBudgetNote.textContent = b.configured
      ? b.paused
        ? "Hosted budget paused - drift webhooks defer to queued."
        : `${b.remainingToday} hosted credits remaining today (${data.dayUtc}).`
      : "Hosted key not set - presets use $0 cache, BYOK key enables live compile.";

    el.statTriggers.replaceChildren();
    if ((data.spendByTrigger || []).length === 0) {
      el.statTriggers.textContent = "0 ledger entries";
    } else {
      for (const row of data.spendByTrigger) {
        const div = document.createElement("div");
        div.className = "stat-row";
        const left = document.createElement("span");
        left.textContent = String(row.trigger_source);
        const right = document.createElement("span");
        right.textContent = `${row.total_credits} cr (${row.calls}x)`;
        div.append(left, right);
        el.statTriggers.append(div);
      }
    }

    el.statQueue.replaceChildren();
    const counts = data.driftQueue?.countsByStatus || [];
    if (counts.length === 0) {
      const div = document.createElement("div");
      div.className = "stat-row";
      const left = document.createElement("span");
      left.textContent = "queued / completed";
      const right = document.createElement("span");
      right.textContent = "0 / 0";
      div.append(left, right);
      el.statQueue.append(div);
    } else {
      for (const row of counts) {
        const div = document.createElement("div");
        div.className = "stat-row";
        const left = document.createElement("span");
        left.textContent = String(row.status);
        const right = document.createElement("span");
        right.textContent = String(row.count);
        div.append(left, right);
        el.statQueue.append(div);
      }
    }
  } catch {
    // Non-fatal telemetry display fallback
  }
}

function renderAll() {
  renderPresets();
  renderActiveServer();
  renderExportSnippet();
}

async function copyText(text, buttonEl, defaultLabel) {
  try {
    await navigator.clipboard.writeText(text);
    buttonEl.textContent = "Copied";
    setTimeout(() => {
      buttonEl.textContent = defaultLabel;
    }, 1400);
  } catch {
    buttonEl.textContent = "Copy failed";
    setTimeout(() => {
      buttonEl.textContent = defaultLabel;
    }, 1400);
  }
}

// Event bindings
el.toggleKeyBtn.addEventListener("click", () => {
  const isHidden = el.keyDrawer.classList.toggle("hidden");
  el.toggleKeyBtn.setAttribute("aria-expanded", String(!isHidden));
  if (!isHidden) el.byokKeyInput.focus();
});

el.clearKeyBtn.addEventListener("click", () => {
  el.byokKeyInput.value = "";
});

el.compileForm.addEventListener("submit", async (evt) => {
  evt.preventDefault();
  hideCompileAlert();
  const url = el.targetUrlInput.value.trim();
  if (!url) {
    showCompileAlert("Enter a public https:// URL first.");
    return;
  }

  el.compileSubmitBtn.disabled = true;
  el.compileSubmitBtn.textContent = "Compiling...";

  try {
    const res = await fetch("/api/compile", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getByokHeaders(),
      },
      body: JSON.stringify({
        url,
        verifyInteract: el.optInteract.checked,
        armMonitor: el.optMonitor.checked,
      }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) {
      showCompileAlert(json.error || `Compile failed (HTTP ${res.status}).`);
      return;
    }

    const compiled = json.server;
    const idx = state.servers.findIndex((s) => s.slug === compiled.slug);
    if (idx >= 0) {
      state.servers[idx] = compiled;
    } else {
      state.servers.unshift(compiled);
    }
    state.activeSlug = compiled.slug;
    state.activeToolName = compiled.tools[0]?.name || null;
    renderAll();
    showCompileAlert(
      json.idempotentNoOp
        ? `Loaded existing verified MCP "${compiled.slug}" (0 extra credits).`
        : `Compiled & verified "${compiled.slug}" in ${compiled.creditsUsed} Firecrawl credits. Click Run tools/call to test.`,
      true
    );
    void loadTelemetry();
  } catch (err) {
    showCompileAlert(String(err));
  } finally {
    el.compileSubmitBtn.disabled = false;
    el.compileSubmitBtn.textContent = "Compile MCP";
  }
});

el.toolCallForm.addEventListener("submit", (evt) => {
  evt.preventDefault();
  void runActiveToolCall();
});

el.exportTabs.addEventListener("click", (evt) => {
  const btn = evt.target.closest(".tab-btn");
  if (!btn) return;
  state.activeExportTab = btn.dataset.tab;
  renderExportSnippet();
});

el.copyOutputBtn.addEventListener("click", () => {
  void copyText(state.lastOutputText || el.toolOutput.textContent, el.copyOutputBtn, "Copy JSON");
});

el.copyExportBtn.addEventListener("click", () => {
  void copyText(el.exportCode.textContent, el.copyExportBtn, "Copy Snippet");
});

el.testDriftBtn.addEventListener("click", async () => {
  const server = getActiveServer();
  if (!server) return;
  el.testDriftBtn.disabled = true;
  try {
    const res = await fetch(`/api/heal/${server.slug}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        triggerSource: "ui_drift_test",
        diffSummary: "Simulated DOM heading shift check",
        healDepth: 0,
        force: true,
      }),
    });
    const json = await res.json();
    el.driftTestNote.textContent =
      json.status === "deferred"
        ? `Archived $0 event (${json.eventId.slice(0, 8)}) -> status: queued (${json.deferReason}).`
        : json.status === "healed"
          ? `CAS-bumped ${server.slug} v${json.previousVersion} -> v${json.newVersion} (${json.serverStatus}, ${json.creditsUsed} cr).`
          : json.error || JSON.stringify(json);
    await loadServers({ autoRunTool: false });
    void loadTelemetry();
  } catch (err) {
    el.driftTestNote.textContent = String(err);
  } finally {
    el.testDriftBtn.disabled = false;
  }
});

void loadServers();
void loadTelemetry();
