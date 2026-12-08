const INITIAL_STATE = { status: "idle", phase: "", detail: "", processed: 0, total: 0, summary: [], error: "", cancelRequested: false };
let currentRun = null;

chrome.runtime.onInstalled.addListener(initializeStorage);

async function initializeStorage() {
  const stored = await chrome.storage.local.get(["linkerState", "linkerHistory"]);
  const updates = {};
  if (!stored.linkerState) updates.linkerState = INITIAL_STATE;
  if (!Array.isArray(stored.linkerHistory)) {
    const previous = stored.linkerState;
    updates.linkerHistory = previous?.startedAt && ["complete", "cancelled", "error"].includes(previous.status)
      ? [historyRecord(previous)]
      : [];
  }
  if (Object.keys(updates).length) await chrome.storage.local.set(updates);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "GET_STATE") {
    chrome.storage.local.get("linkerState").then(({ linkerState }) => sendResponse({ state: linkerState || INITIAL_STATE }));
    return true;
  }
  if (message.type === "GET_HISTORY") {
    getHistory().then(history => sendResponse({ history }));
    return true;
  }
  if (message.type === "CANCEL") {
    setState({ status: "stopping", cancelRequested: true, detail: "Stopping after the current page…" }).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "START") {
    start(message.config).then(sendResponse);
    return true;
  }
});

async function start(config) {
  if (currentRun) return { ok: false, error: "A linker run is already in progress." };
  const validation = validate(config);
  if (validation) return { ok: false, error: validation };
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return { ok: false, error: "No active browser tab was found." };
  const state = {
    ...INITIAL_STATE,
    runId: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    status: "running",
    phase: "Starting",
    detail: `${config.owner}/${config.repo}`,
    owner: config.owner,
    repo: config.repo,
    states: config.states,
    mergedFrom: config.mergedFrom || "",
    dryRun: config.dryRun,
    startedAt: Date.now()
  };
  await chrome.storage.local.set({ linkerState: state });
  currentRun = run(tab.id, config).finally(() => { currentRun = null; });
  return { ok: true, state };
}

function validate(config) {
  const slug = /^[A-Za-z0-9_.-]+$/;
  if (!slug.test(config.owner || "") || !slug.test(config.repo || "")) return "Owner and repository may contain letters, numbers, dots, underscores, and hyphens.";
  if (!Array.isArray(config.states) || !config.states.length || config.states.some(s => !["open", "merged"].includes(s))) return "Choose open, merged, or both states.";
  const date = /^\d{4}-\d{2}-\d{2}$/;
  if (config.mergedFrom && !date.test(config.mergedFrom)) return "Choose a valid merged start date.";
  if (!Number.isFinite(config.pageTimeout) || config.pageTimeout < 5000) return "Page timeout must be at least 5,000 ms.";
  if (!Number.isFinite(config.uiTimeout) || config.uiTimeout < 2000) return "UI timeout must be at least 2,000 ms.";
  if (!Number.isFinite(config.typingDelay) || config.typingDelay < 0) return "Typing delay must be zero or greater.";
  if (!Number.isFinite(config.resultDelay) || config.resultDelay < 0) return "Result delay must be zero or greater.";
  return "";
}

async function setState(patch) {
  const { linkerState = INITIAL_STATE } = await chrome.storage.local.get("linkerState");
  const next = { ...linkerState, ...patch };
  await chrome.storage.local.set({ linkerState: next });
  return next;
}

async function isCancelled() {
  const { linkerState } = await chrome.storage.local.get("linkerState");
  return Boolean(linkerState?.cancelRequested);
}

function historyRecord(state) {
  return {
    id: state.runId || `legacy-${state.finishedAt || state.startedAt}`,
    status: state.status,
    owner: state.owner || "",
    repo: state.repo || "",
    states: state.states || [],
    mergedFrom: state.mergedFrom || "",
    dryRun: Boolean(state.dryRun),
    startedAt: state.startedAt || null,
    finishedAt: state.finishedAt || null,
    processed: state.processed || 0,
    total: state.total || 0,
    summary: state.summary || [],
    error: state.error || "",
    detail: state.detail || ""
  };
}

async function getHistory() {
  const { linkerHistory, linkerState } = await chrome.storage.local.get(["linkerHistory", "linkerState"]);
  if (Array.isArray(linkerHistory)) return linkerHistory;
  const migrated = linkerState?.startedAt && ["complete", "cancelled", "error"].includes(linkerState.status)
    ? [historyRecord(linkerState)]
    : [];
  await chrome.storage.local.set({ linkerHistory: migrated });
  return migrated;
}

async function finishRun(patch) {
  const finalState = await setState({ ...patch, finishedAt: patch.finishedAt || Date.now() });
  const history = await getHistory();
  const record = historyRecord(finalState);
  const withoutDuplicate = history.filter(item => item.id !== record.id);
  await chrome.storage.local.set({ linkerHistory: [record, ...withoutDuplicate] });
  return finalState;
}

async function run(tabId, config) {
  try {
    const all = new Map();
    for (const state of config.states) {
      if (await isCancelled()) return finishCancelled();
      const mergedRange = state === "merged" && config.mergedFrom ? ` (since ${config.mergedFrom})` : "";
      await setState({ phase: "Collecting pull requests", detail: `Scanning ${state} PRs${mergedRange}…` });
      const query = [`is:pr`, `is:${state}`];
      if (state === "merged" && config.mergedFrom) query.push(`merged:>=${config.mergedFrom}`);
      let url = `https://github.com/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/pulls?q=${encodeURIComponent(query.join(" "))}`;
      const visited = new Set();
      while (url && !visited.has(url)) {
        visited.add(url);
        await navigate(tabId, url, config.pageTimeout);
        const page = await sendToTab(tabId, { type: "SCAN_PULL_LIST", config });
        if (page?.error) throw new Error(page.error);
        for (const pr of page.prs || []) if (!all.has(pr.num)) all.set(pr.num, pr);
        url = page.nextUrl;
        await setState({ detail: `Found ${all.size} pull requests…`, total: all.size });
        if (await isCancelled()) return finishCancelled();
      }
    }

    const prs = [...all.values()];
    if (!prs.length) {
      await finishRun({
        status: "complete",
        phase: "Run complete",
        detail: "No matching pull requests were found. Check the repository and selected PR states.",
        total: 0,
        processed: 0,
      });
      return;
    }
    await setState({ phase: config.dryRun ? "Previewing links" : "Linking issues", detail: `${prs.length} pull requests queued`, total: prs.length, processed: 0 });
    let processed = 0;
    for (const pr of prs) {
      if (await isCancelled()) return finishCancelled();
      let outcome;
      if (pr.alreadyLinkedFromList) outcome = { result: "already linked (skipped, seen on list page)", outcome: "skipped", updated: false, linkedIssues: [] };
      else {
        await setState({ detail: `Opening PR #${pr.num}: ${pr.title}` });
        await navigate(tabId, `https://github.com/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/pull/${pr.num}`, config.pageTimeout);
        const response = await sendToTab(tabId, { type: "PROCESS_PULL", config });
        outcome = response || { result: "ERROR: no response from page", outcome: "error", updated: false, linkedIssues: [] };
      }
      processed += 1;
      const { linkerState } = await chrome.storage.local.get("linkerState");
      const summary = [...(linkerState?.summary || []), { pr: pr.num, title: pr.title, ...outcome }];
      await setState({ processed, summary, detail: outcome.result });
    }
    await finishRun({ status: "complete", phase: "Run complete", detail: `${processed} pull requests processed` });
  } catch (error) {
    await finishRun({ status: "error", phase: "Run failed", error: error.message, detail: "Open GitHub, check access to the repository, and try again." });
  }
}

async function finishCancelled() {
  await finishRun({ status: "cancelled", phase: "Run stopped", detail: "No more pull requests will be processed.", cancelRequested: false });
}

async function navigate(tabId, url, timeout) {
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => { chrome.tabs.onUpdated.removeListener(listener); clearTimeout(timer); };
    const listener = (changedId, info) => {
      if (changedId === tabId && info.status === "complete") { cleanup(); resolve(); }
    };
    chrome.tabs.onUpdated.addListener(listener);
    timer = setTimeout(() => { cleanup(); reject(new Error(`Page load timed out after ${timeout} ms`)); }, timeout);
    chrome.tabs.get(tabId).then(tab => {
      const operation = tab.url === url ? chrome.tabs.reload(tabId) : chrome.tabs.update(tabId, { url });
      return operation;
    }).catch(error => { cleanup(); reject(error); });
  });
}

async function sendToTab(tabId, message) {
  let lastError;
  for (let attempt = 0; attempt < 8; attempt++) {
    try { return await chrome.tabs.sendMessage(tabId, message); }
    catch (error) { lastError = error; await new Promise(resolve => setTimeout(resolve, 250)); }
  }
  throw new Error(`Could not connect to the GitHub page: ${lastError?.message || "unknown error"}`);
}
