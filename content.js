(() => {
  if (window.__prIssueLinkerLoaded) return;
  window.__prIssueLinkerLoaded = true;

  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  async function waitFor(fn, timeout, interval = 150) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const value = fn();
      if (value) return value;
      await sleep(interval);
    }
    return null;
  }

  async function stableQueryAll(selector, timeout = 8000, interval = 400) {
    let previous = -1;
    let matches = [];
    const start = Date.now();
    while (Date.now() - start < timeout) {
      matches = [...document.querySelectorAll(selector)];
      if (matches.length === previous) return matches;
      previous = matches.length;
      await sleep(interval);
    }
    return matches;
  }

  function scanPullList({ owner, repo, uiTimeout }) {
    return stableQueryAll('li[id*="list-view-node"]', uiTimeout).then(() => {
      const pattern = new RegExp(`^/${escapeRegExp(owner)}/${escapeRegExp(repo)}/pull/(\\d+)/?$`, "i");
      const seen = new Map();
      for (const anchor of document.querySelectorAll('a[href*="/pull/"]')) {
        let pathname;
        try { pathname = new URL(anchor.href, location.origin).pathname; }
        catch { continue; }
        const match = pathname.match(pattern);
        if (!match || seen.has(Number(match[1]))) continue;
        const container = anchor.closest('li[id*="list-view-node"]') || anchor.closest("li") || anchor.parentElement;
        const linked = container && [...container.querySelectorAll("[aria-label]")].some(el => /linked issue/i.test(el.getAttribute("aria-label") || ""));
        seen.set(Number(match[1]), { num: Number(match[1]), title: anchor.textContent.trim(), alreadyLinkedFromList: Boolean(linked) });
      }
      const next = [...document.querySelectorAll("a")].find(el => /^next$/i.test(el.textContent.trim()) && el.getAttribute("aria-disabled") !== "true");
      return { prs: [...seen.values()], nextUrl: next?.href || null };
    });
  }

  function escapeRegExp(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  async function processPull({ owner, repo, dryRun, uiTimeout, typingDelay, resultDelay }) {
    const menu = await waitFor(() => document.querySelector("#reference-select-menu"), uiTimeout);
    if (!menu) return { result: "ERROR: linked issues sidebar not found", outcome: "error", updated: false, linkedIssues: [] };

    const title = document.querySelector(".js-issue-title, bdi.js-issue-title, h1")?.textContent?.trim() || document.title;
    const body = document.querySelector(".comment-body .markdown-body, .js-comment-body .markdown-body, .markdown-body")?.textContent || "";
    const candidates = extractCandidates(title, body);
    const linked = getLinkedIssues(menu);
    const missing = [...candidates].filter(number => !linked.has(number));

    if (linked.size) return { result: `already has a linked issue (#${[...linked].join(", #")}); skipped`, outcome: "skipped", updated: false, linkedIssues: [] };
    if (!candidates.size) return { result: "no candidate issue found", outcome: "skipped", updated: false, linkedIssues: [] };
    if (dryRun) return { result: `DRY RUN – would link #${missing.join(", #")}`, outcome: "planned", updated: false, linkedIssues: [] };

    const summary = menu.querySelector("summary");
    if (!summary) return { result: "ERROR: linked issues menu control not found", outcome: "error", updated: false, linkedIssues: [] };
    summary.click();
    const input = await waitFor(() => document.querySelector("#reference-select-menu #references-sidebar-filter-field"), uiTimeout);
    if (!input) return { result: "ERROR: linked issues search did not open", outcome: "error", updated: false, linkedIssues: [] };
    await sleep(400);

    const results = [];
    const linkedIssues = [];
    for (const issue of missing) {
      try {
        const result = await linkIssue(issue, owner, repo, typingDelay, resultDelay, uiTimeout);
        results.push(`#${issue}: ${result}`);
        if (result === "LINKED") linkedIssues.push(issue);
      }
      catch (error) { results.push(`#${issue}: ERROR (${error.message})`); }
    }
    document.querySelector("#reference-select-menu .close-button")?.click();
    return {
      result: results.join(" | "),
      outcome: linkedIssues.length ? "updated" : results.some(result => result.includes("ERROR")) ? "error" : "skipped",
      updated: linkedIssues.length > 0,
      linkedIssues
    };
  }

  function extractCandidates(title, body) {
    const found = new Set();
    const keyword = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*#(\d+)/gi;
    let match;
    while ((match = keyword.exec(`${title}\n${body || ""}`)) !== null) found.add(Number(match[1]));
    const titleMatch = title.match(/\(#(\d+)\)/);
    if (titleMatch) found.add(Number(titleMatch[1]));
    return found;
  }

  function getLinkedIssues(menu) {
    const sidebar = menu.parentElement?.parentElement || menu.parentElement || menu;
    return new Set([...sidebar.querySelectorAll("a")].map(a => (a.getAttribute("href") || "").match(/\/issues\/(\d+)$/)).filter(Boolean).map(match => Number(match[1])));
  }

  function setNativeValue(input, value) {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  async function clearFilter(input) { setNativeValue(input, ""); await sleep(400); }

  async function linkIssue(issue, owner, repo, typingDelay, resultDelay, uiTimeout) {
    const input = await waitFor(() => document.querySelector("#reference-select-menu #references-sidebar-filter-field"), uiTimeout);
    if (!input) throw new Error("filter input never appeared");
    input.focus();
    let value = "";
    for (const character of String(issue)) {
      value += character;
      setNativeValue(input, value);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: character, bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keyup", { key: character, bubbles: true }));
      await sleep(typingDelay);
    }
    await sleep(resultDelay);
    const wanted = `${owner}/${repo}#${issue}`;
    const menu = document.querySelector("#reference-select-menu");
    const label = [...menu.querySelectorAll("label")].find(item => item.offsetParent !== null && item.querySelector(".description")?.textContent.trim().toLowerCase() === wanted.toLowerCase());
    if (!label) { await clearFilter(input); return "NOT_FOUND"; }
    const checkbox = label.querySelector("input");
    if (checkbox?.checked) { await clearFilter(input); return "ALREADY_LINKED"; }
    label.click();
    await sleep(800);
    await clearFilter(input);
    return "LINKED";
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === "SCAN_PULL_LIST") scanPullList(message.config).then(sendResponse).catch(error => sendResponse({ error: error.message }));
    else if (message.type === "PROCESS_PULL") processPull(message.config).then(sendResponse).catch(error => sendResponse({ result: `ERROR: ${error.message}` }));
    else return false;
    return true;
  });
})();
