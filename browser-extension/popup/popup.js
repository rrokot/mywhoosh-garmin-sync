const STORAGE_KEYS = [
  "lastError",
  "lastUploadAt",
  "lastUploadSummary",
  "lastUserMessage",
  "lastUserMessageAt",
  "syncStatusAt",
  "syncInProgress",
  "syncProgress",
  "syncStatus"
];

const DOM = {
  actionStatus: document.getElementById("action-status"),
  btnBlocks: document.getElementById("btn-blocks"),
  btnClearCache: document.getElementById("btn-clear-cache"),
  btnCopyLogs: document.getElementById("btn-copy-logs"),
  btnNew: document.getElementById("btn-new"),
  progressBar: document.getElementById("sync-progress"),
  progressSection: document.getElementById("sync-result"),
  progressCopy: document.getElementById("progress-copy"),
  progressMeta: document.getElementById("progress-meta")
};

const CLEAR_CACHE_CONFIRM_TIMEOUT_MS = 30000;
const clearCacheConfirm = {
  armed: false,
  timer: null
};
const SIGN_IN_SERVICES = {
  waiting_blocks_login: "Blocks",
  waiting_garmin_login: "Garmin",
  waiting_mywhoosh_login: "MyWhoosh"
};
const RUN_START_MARKER = "[info] Sync run started";
const LOG_LINES_WITHOUT_RUN_START = 80;
const STALE_RUNNING_MS = 5 * 60 * 1000;

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs?.[0] || null;
}

function setActionStatus(text, tone = "muted") {
  DOM.actionStatus.textContent = text || "";
  DOM.actionStatus.className = `action-status action-status-${tone}`;
}

function formatDateTime(value) {
  if (!value) {
    return "";
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return "";
  }

  return parsed.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}

function activityCount(value) {
  const count = Number(value);
  return Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0;
}

function selectLastRunLines(lines) {
  const lastRunStart = lines.findLastIndex((line) => String(line).includes(RUN_START_MARKER));
  return lines.slice(lastRunStart === -1 ? -LOG_LINES_WITHOUT_RUN_START : lastRunStart);
}

function buildViewModel(data = {}) {
  const statusAt = Date.parse(String(data.syncStatusAt || ""));
  const stale = Boolean(data.syncInProgress) && Number.isFinite(statusAt) && Date.now() - statusAt > STALE_RUNNING_MS;
  const running = Boolean(data.syncInProgress) && !stale;
  const status = String(data.syncStatus || "");
  const progress = data.syncProgress || {};
  const summary = data.lastUploadSummary;
  const phase = String(progress.phase || "");
  const hasCounters = progress.current != null && progress.total != null &&
    Number.isFinite(Number(progress.current)) && Number.isFinite(Number(progress.total));
  const total = activityCount(progress.total);
  const current = Math.min(activityCount(progress.current), total);
  let progressCopy = "";
  let progressMeta = "";
  let tone = "neutral";
  let showProgress = false;

  if (running) {
    if (SIGN_IN_SERVICES[phase]) {
      progressCopy = `Sign in to ${SIGN_IN_SERVICES[phase]} in the opened tab.`;
    } else if (phase.includes("login")) {
      progressCopy = "Continuing…";
    } else {
      progressCopy = hasCounters && total > 0 ? `${current} / ${total} processed` : "Checking activities…";
      showProgress = hasCounters && total > 0 && phase === "uploading";
    }
    tone = "running";
  } else if (stale || status === "aborted") {
    progressCopy = "Sync interrupted";
    tone = "warning";
  } else if (status === "error") {
    progressCopy = "Sync failed";
    progressMeta = String(data.lastUserMessage || data.lastError || "").replace(/^Error:\s*/i, "");
    if (progressMeta === progressCopy) progressMeta = "";
    tone = "error";
  } else if (summary && (status === "finished" || !status)) {
    progressCopy = `Uploaded: ${activityCount(summary.uploaded)}`;
    progressMeta = formatDateTime(data.lastUploadAt || data.lastUserMessageAt);
    tone = "neutral";
  }

  return {
    actionsEnabled: !running,
    cacheClearEnabled: !running,
    progressCopy, progressMeta, tone,
    showResult: Boolean(progressCopy), showProgress,
    progressValue: current,
    progressMax: Math.max(total, 1)
  };
}

async function refreshView() {
  const data = await chrome.storage.local.get(STORAGE_KEYS);
  const view = buildViewModel(data);
  DOM.progressSection.hidden = !view.showResult;
  DOM.progressSection.dataset.tone = view.tone;
  DOM.progressCopy.textContent = view.progressCopy;
  DOM.progressMeta.textContent = view.progressMeta;
  DOM.progressBar.hidden = !view.showProgress;
  DOM.progressBar.max = view.progressMax;
  DOM.progressBar.value = view.progressValue;
  for (const button of [DOM.btnNew, DOM.btnBlocks]) {
    button.disabled = !view.actionsEnabled;
    button.ariaBusy = String(!view.actionsEnabled);
  }
  DOM.btnClearCache.disabled = !view.cacheClearEnabled;
  if (clearCacheConfirm.armed && !view.cacheClearEnabled) disarmClearCache();
}

async function start(source) {
  const tab = await getActiveTab();
  setActionStatus("", "muted");

  const response = await chrome.runtime.sendMessage({
    type: "START_SYNC",
    source,
    tabId: tab?.id ?? null
  });

  if (!response?.ok) {
    setActionStatus(response?.error || "Could not start sync.", "error");
    return;
  }
}

async function copyLogs() {
  const response = await chrome.runtime.sendMessage({ type: "GET_SYNC_LOG_LINES" });
  if (!response?.ok) {
    setActionStatus(response?.error || "Could not read logs.", "error");
    return;
  }

  const lines = Array.isArray(response?.lines) ? response.lines : [];
  if (lines.length === 0) {
    setActionStatus("No logs yet.", "muted");
    return;
  }

  const lastRunLines = selectLastRunLines(lines);
  await navigator.clipboard.writeText(lastRunLines.join("\n"));
  setActionStatus(`Copied ${lastRunLines.length} log lines from last run.`, "success");
}

function disarmClearCache() {
  if (clearCacheConfirm.timer) {
    clearTimeout(clearCacheConfirm.timer);
    clearCacheConfirm.timer = null;
  }
  clearCacheConfirm.armed = false;
  DOM.btnClearCache.textContent = "Clear Cache";
  DOM.btnClearCache.classList.remove("utility-btn-danger");
}

function armClearCache() {
  clearCacheConfirm.armed = true;
  DOM.btnClearCache.textContent = "Confirm Clear";
  DOM.btnClearCache.classList.add("utility-btn-danger");
  setActionStatus(
    "Clear saved sign-in, sync history and logs? Click Confirm Clear to reset.",
    "muted"
  );
  clearCacheConfirm.timer = setTimeout(() => {
    disarmClearCache();
    setActionStatus("", "muted");
  }, CLEAR_CACHE_CONFIRM_TIMEOUT_MS);
}

async function confirmOrClearCache() {
  if (!clearCacheConfirm.armed) {
    armClearCache();
    return;
  }

  disarmClearCache();
  const response = await chrome.runtime.sendMessage({ type: "CLEAR_EXTENSION_CACHE" });
  if (!response?.ok) {
    setActionStatus(response?.error || "Could not clear cache.", "error");
    return;
  }

  setActionStatus("Extension cache cleared.", "success");
  await refreshView();
}

function handleStorageChange(changes, areaName) {
  if (areaName !== "local") {
    return;
  }

  const hasRelevantChange = STORAGE_KEYS.some((key) => Object.hasOwn(changes, key));
  if (hasRelevantChange) {
    refreshView().catch(() => {});
  }
}

DOM.btnCopyLogs?.addEventListener("click", disarmClearCache);

for (const [button, source] of [[DOM.btnNew, "mywhoosh"], [DOM.btnBlocks, "blocks"]]) {
  button?.addEventListener("click", () => {
    disarmClearCache();
    start(source).catch((error) => setActionStatus(String(error?.message || error), "error"));
  });
}

DOM.btnCopyLogs?.addEventListener("click", () => {
  copyLogs().catch((error) => setActionStatus(String(error?.message || error), "error"));
});

DOM.btnClearCache?.addEventListener("click", () => {
  confirmOrClearCache().catch((error) => setActionStatus(String(error?.message || error), "error"));
});

chrome.storage.onChanged.addListener(handleStorageChange);
window.addEventListener("pagehide", () => {
  chrome.storage.onChanged.removeListener(handleStorageChange);
});

refreshView().catch((error) => {
  setActionStatus(String(error?.message || error), "error");
});
