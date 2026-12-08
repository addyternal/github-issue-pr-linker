const DEFAULTS = {
  owner: "",
  repo: "",
  states: ["open"],
  mergedDatePreset: "",
  mergedStart: "",
  dryRun: false,
  pageTimeout: 30000,
  uiTimeout: 10000,
  typingDelay: 120,
  resultDelay: 900
};

const $ = (id) => document.getElementById(id);
const fields = {
  owner: $("owner"), repo: $("repo"), open: $("state-open"), merged: $("state-merged"),
  mergedDatePreset: $("merged-date-preset"), mergedStart: $("merged-start"),
  dryRun: $("dry-run"), pageTimeout: $("page-timeout"), uiTimeout: $("ui-timeout"),
  typingDelay: $("typing-delay"), resultDelay: $("result-delay")
};

async function load() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const detected = detectRepository(activeTab?.url);
  fields.owner.value = detected?.owner || "";
  fields.repo.value = detected?.repo || "";
  $("repo-source").textContent = detected ? `Detected from this tab: ${detected.owner}/${detected.repo}` : "Enter a repository or open this extension from a GitHub repository page.";
  await loadRepositoryPreferences();
  const [stateResponse, historyResponse] = await Promise.all([
    chrome.runtime.sendMessage({ type: "GET_STATE" }),
    chrome.runtime.sendMessage({ type: "GET_HISTORY" })
  ]);
  render(stateResponse?.state);
  renderHistory(historyResponse?.history || []);
}

function repositoryKey(owner = fields.owner.value, repo = fields.repo.value) {
  owner = owner.trim().toLowerCase();
  repo = repo.trim().replace(/\.git$/i, "").toLowerCase();
  return owner && repo ? `${owner}/${repo}` : "";
}

function applyPreferences(saved = {}) {
  const c = { ...DEFAULTS, ...saved };
  fields.open.checked = c.states.includes("open");
  fields.merged.checked = c.states.includes("merged");
  fields.mergedDatePreset.value = c.mergedDatePreset;
  fields.mergedStart.value = c.mergedStart;
  updateMergedDateUI();
  fields.dryRun.checked = c.dryRun;
  fields.pageTimeout.value = c.pageTimeout;
  fields.uiTimeout.value = c.uiTimeout;
  fields.typingDelay.value = c.typingDelay;
  fields.resultDelay.value = c.resultDelay;
}

async function loadRepositoryPreferences() {
  const key = repositoryKey();
  if (!key) return applyPreferences();
  const { linkerPreferences = {}, linkerConfig } = await chrome.storage.sync.get(["linkerPreferences", "linkerConfig"]);
  const saved = linkerPreferences[key] || linkerConfig || {};
  applyPreferences(saved);
}

function detectRepository(rawUrl) {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    if (url.hostname !== "github.com") return null;
    const [owner, repo] = url.pathname.split("/").filter(Boolean);
    const reserved = new Set(["about", "apps", "collections", "codespaces", "customer-stories", "enterprise", "events", "explore", "features", "issues", "login", "marketplace", "new", "notifications", "organizations", "orgs", "pricing", "pulls", "search", "security", "settings", "signup", "sponsors", "team", "topics", "trending", "users"]);
    if (!owner || !repo || reserved.has(owner.toLowerCase())) return null;
    if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
    return { owner, repo: repo.replace(/\.git$/i, "") };
  } catch {
    return null;
  }
}

function configFromForm() {
  const mergedFrom = DateRanges.resolve(fields.mergedDatePreset.value, fields.mergedStart.value);
  return {
    owner: fields.owner.value.trim(), repo: fields.repo.value.trim(),
    states: [fields.open.checked && "open", fields.merged.checked && "merged"].filter(Boolean),
    mergedDatePreset: fields.mergedDatePreset.value,
    mergedStart: fields.mergedStart.value,
    mergedFrom: mergedFrom || "",
    dryRun: fields.dryRun.checked,
    pageTimeout: Number(fields.pageTimeout.value), uiTimeout: Number(fields.uiTimeout.value),
    typingDelay: Number(fields.typingDelay.value), resultDelay: Number(fields.resultDelay.value)
  };
}

function updateMergedDateUI() {
  const enabled = fields.merged.checked;
  $("merged-date-panel").hidden = !enabled;
  const custom = fields.mergedDatePreset.value === "custom";
  $("custom-date-range").hidden = !custom;
  const from = DateRanges.resolve(fields.mergedDatePreset.value, fields.mergedStart.value);
  $("merged-date-preview").textContent = from ? `${from} through now` : custom ? "Choose a start date." : "Blank means all merged pull requests.";
}

function showNotice(message) {
  $("notice").textContent = message;
  $("notice").hidden = !message;
}

function render(state) {
  if (!state || state.status === "idle") return;
  $("run-panel").hidden = false;
  const running = state.status === "running" || state.status === "stopping";
  $("start").hidden = running;
  $("cancel").hidden = !running;
  $("status-title").textContent = state.status === "complete" ? "Run complete" : state.status === "error" ? "Run failed" : state.status === "cancelled" ? "Run stopped" : state.phase || "Working";
  $("status-detail").textContent = state.detail || "";
  const done = state.processed || 0;
  const total = state.total || 0;
  $("progress-count").textContent = total ? `${done} / ${total}` : "";
  $("progress-bar").style.width = total ? `${Math.round(done / total * 100)}%` : (running ? "12%" : "100%");
  $("status-dot").style.background = state.status === "error" ? "var(--danger)" : "var(--accent)";
  const items = state.summary || [];
  $("results").hidden = !running;
  $("results").replaceChildren(...items.slice(-8).reverse().map(item => {
    const row = document.createElement("div"); row.className = "result";
    const num = document.createElement("b"); num.textContent = `#${item.pr}`;
    const result = document.createElement("span"); result.textContent = item.result;
    row.append(num, result); return row;
  }));
  const finished = ["complete", "cancelled", "error"].includes(state.status);
  $("final-summary").hidden = !finished;
  if (finished) renderFinalSummary(items);
  showNotice(state.error || "");
}

function renderFinalSummary(items) {
  const updated = items.filter(item => item.updated === true);
  const errors = items.filter(item => item.outcome === "error" || /^ERROR:/i.test(item.result || ""));
  const planned = items.filter(item => item.outcome === "planned");
  const skipped = items.filter(item => !item.updated && !planned.includes(item) && !errors.includes(item));
  $("stat-processed").textContent = items.length;
  $("stat-updated").textContent = updated.length;
  $("stat-skipped").textContent = skipped.length;
  $("stat-planned").textContent = planned.length;
  $("stat-errors").textContent = errors.length;
  $("updated-count").textContent = updated.length;
  $("no-updates").hidden = updated.length > 0;
  $("updated-rows").replaceChildren(...updated.map(item => {
    const row = document.createElement("tr");
    const pr = document.createElement("td"); pr.textContent = `#${item.pr}`;
    const title = document.createElement("td"); title.textContent = item.title;
    const issues = document.createElement("td"); issues.textContent = (item.linkedIssues || []).map(number => `#${number}`).join(", ") || "—";
    row.append(pr, title, issues);
    return row;
  }));
}

function runCounts(items = []) {
  return {
    updated: items.filter(item => item.updated === true).length,
    planned: items.filter(item => item.outcome === "planned").length,
    errors: items.filter(item => item.outcome === "error" || /^ERROR:/i.test(item.result || "")).length
  };
}

function formatRunTime(timestamp) {
  if (!timestamp) return "Unknown time";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(timestamp));
}

function renderHistory(history) {
  $("history-count").textContent = history.length;
  $("history-empty").hidden = history.length > 0;
  $("history-list").hidden = history.length === 0;
  $("history-list").replaceChildren(...history.map(run => {
    const details = document.createElement("details");
    details.className = "history-run";
    const summary = document.createElement("summary");
    const title = document.createElement("span");
    title.className = "history-title";
    const repo = document.createElement("b");
    repo.textContent = run.owner && run.repo ? `${run.owner}/${run.repo}` : "Previous run";
    const time = document.createElement("small");
    time.textContent = formatRunTime(run.startedAt || run.finishedAt);
    title.append(repo, time);
    const status = document.createElement("span");
    status.className = `history-status ${run.status || ""}`;
    status.textContent = run.status || "unknown";
    const scope = document.createElement("span");
    scope.className = "history-scope";
    const states = (run.states || []).join(" + ") || "PRs";
    scope.textContent = `${states}${run.mergedFrom ? ` · merged since ${run.mergedFrom}` : ""}${run.dryRun ? " · dry run" : ""}`;
    const counts = runCounts(run.summary);
    const stats = document.createElement("span");
    stats.className = "history-stats";
    stats.textContent = `${run.processed || 0} processed · ${counts.updated} updated · ${counts.planned} planned · ${counts.errors} errors`;
    summary.append(title, status, scope, stats);

    const body = document.createElement("div");
    body.className = "history-body";
    const message = document.createElement("p");
    message.className = "history-message";
    message.textContent = run.error || run.detail || "Run finished.";
    body.append(message);
    for (const item of run.summary || []) {
      const row = document.createElement("div");
      row.className = "history-result";
      const number = document.createElement("b");
      number.textContent = `#${item.pr}`;
      const result = document.createElement("span");
      result.textContent = `${item.title || "Untitled PR"} — ${item.result || item.outcome || "processed"}`;
      row.append(number, result);
      body.append(row);
    }
    details.append(summary, body);
    return details;
  }));
}

$("start").addEventListener("click", async () => {
  showNotice("");
  const config = configFromForm();
  if (!config.owner || !config.repo) return showNotice("Enter both a repository owner and repository name.");
  if (!config.states.length) return showNotice("Select at least one pull request state.");
  if (config.states.includes("merged") && config.mergedDatePreset === "custom" && !config.mergedStart) return showNotice("Choose a custom merged start date.");
  const { owner: _owner, repo: _repo, mergedFrom: _mergedFrom, ...settingsOnly } = config;
  const key = repositoryKey(config.owner, config.repo);
  const { linkerPreferences = {} } = await chrome.storage.sync.get("linkerPreferences");
  await chrome.storage.sync.set({ linkerPreferences: { ...linkerPreferences, [key]: settingsOnly } });
  await chrome.storage.sync.remove("linkerConfig");
  const response = await chrome.runtime.sendMessage({ type: "START", config });
  if (!response?.ok) showNotice(response?.error || "The run could not be started.");
  else render(response.state);
});

fields.merged.addEventListener("change", updateMergedDateUI);
fields.mergedDatePreset.addEventListener("change", updateMergedDateUI);
fields.mergedStart.addEventListener("change", updateMergedDateUI);
fields.owner.addEventListener("change", loadRepositoryPreferences);
fields.repo.addEventListener("change", loadRepositoryPreferences);

$("cancel").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "CANCEL" });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.linkerState) render(changes.linkerState.newValue);
  if (area === "local" && changes.linkerHistory) renderHistory(changes.linkerHistory.newValue || []);
});

load().catch((error) => showNotice(error.message));
