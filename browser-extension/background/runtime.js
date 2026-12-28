const PROCESSED_KEYS_STORAGE = "processedFitKeys";
const NOTIFY_ICON = chrome.runtime.getURL("icons/icon-128.png");
const NOTIFY_STATUS_ID = "mwg-status";

const LEGACY_LOGS_STORAGE = "syncLogs";
export const LOG_LINES_STORAGE = "syncLogLines";
const LOG_LINES_LIMIT = 1200;
const LOG_LINE_PREFIX = "MWGLOG";
const LOG_LINE_DATA_MAX_LEN = 700;
const LOG_FLUSH_DELAY_MS = 400;
const PENDING_KEYS_STORAGE = "pendingActivityKeys";
const PENDING_KEYS_READY_STORAGE = "pendingActivityKeysReady";
const SYNC_STATE_VERSION_STORAGE = "syncStateVersion";
const SYNC_STATE_VERSION = 2;
export const EXTENSION_VERSION = chrome.runtime.getManifest().version;
const logState = {
  loaded: false,
  lines: [],
  lastEntryAt: "",
  dirty: false
};
let logFlushTimer = null;
let logFlushQueue = Promise.resolve();
let sharedLogInitialization = null;

export function errorText(error) {
  return Error.isError(error) ? error.message : String(error);
}

function cloneLogData(data) {
  try {
    return JSON.parse(JSON.stringify(data));
  } catch {
    return String(data);
  }
}

function compactLogDataForLine(data) {
  if (data === undefined || data === null) {
    return "";
  }

  let text = "";
  if (typeof data === "string") {
    text = data;
  } else {
    try {
      text = JSON.stringify(data);
    } catch {
      text = String(data);
    }
  }

  text = String(text || "").replace(/\s+/g, " ").trim();
  if (!text) {
    return "";
  }

  if (text.length > LOG_LINE_DATA_MAX_LEN) {
    text = `${text.slice(0, LOG_LINE_DATA_MAX_LEN)}...`;
  }

  return text;
}

function buildFlatLogLine(entry) {
  const prefix = `${LOG_LINE_PREFIX} ${entry.at} [${entry.level}] ${entry.message}`;
  const dataText = compactLogDataForLine(entry.data);
  return dataText ? `${prefix} | ${dataText}` : prefix;
}

function initializeLogStateOnce() {
  if (logState.loaded) {
    return Promise.resolve();
  }
  if (sharedLogInitialization) {
    return sharedLogInitialization;
  }

  sharedLogInitialization = (async () => {
    let lines = [];
    try {
      const existingData = await chrome.storage.local.get(LOG_LINES_STORAGE);
      lines = Array.isArray(existingData?.[LOG_LINES_STORAGE]) ? existingData[LOG_LINES_STORAGE] : [];
    } catch {
      lines = [];
    }

    if (!logState.loaded) {
      logState.lines = lines.concat(logState.lines);
      logState.loaded = true;
      chrome.storage.local.remove(LEGACY_LOGS_STORAGE).catch(() => {});
    }
  })();

  return sharedLogInitialization;
}

function trimLogState() {
  if (logState.lines.length > LOG_LINES_LIMIT) {
    logState.lines.splice(0, logState.lines.length - LOG_LINES_LIMIT);
  }
}

export function flushLogs() {
  if (logFlushTimer) {
    clearTimeout(logFlushTimer);
    logFlushTimer = null;
  }

  logFlushQueue = logFlushQueue
    .catch(() => {})
    .then(async () => {
      if (!logState.dirty) {
        return;
      }
      logState.dirty = false;

      try {
        await chrome.storage.local.set({
          [LOG_LINES_STORAGE]: logState.lines,
          lastLogLine: logState.lines.at(-1) ?? "",
          lastLogAt: logState.lastEntryAt
        });
      } catch {
      }
    });

  return logFlushQueue;
}

function scheduleLogFlush() {
  if (logFlushTimer) {
    return;
  }
  logFlushTimer = setTimeout(() => {
    logFlushTimer = null;
    flushLogs();
  }, LOG_FLUSH_DELAY_MS);
}

export async function appendLog(level, message, data) {
  const entry = {
    at: new Date().toISOString(),
    level: String(level || "info"),
    message: String(message || ""),
    data: data === undefined ? null : cloneLogData(data)
  };

  try {
    await initializeLogStateOnce();
  } catch {
  }

  logState.lines.push(buildFlatLogLine(entry));
  logState.lastEntryAt = entry.at;
  logState.dirty = true;
  trimLogState();

  if (entry.level === "error") {
    await flushLogs();
    return;
  }

  scheduleLogFlush();
}

export async function saveLastError(message) {
  await chrome.storage.local.set({
    lastError: String(message || ""),
    lastErrorAt: new Date().toISOString()
  });
  await appendLog("error", "lastError updated", { message: String(message || "") });
}

export async function setUserStatus(status, message, extra = {}) {
  const payload = {
    syncStatus: String(status || ""),
    syncStatusMessage: String(message || ""),
    syncStatusAt: new Date().toISOString(),
    ...extra
  };

  await chrome.storage.local.set(payload);
}

export function notify(message, notificationId = NOTIFY_STATUS_ID) {
  chrome.notifications
    .create(notificationId, {
      type: "basic",
      iconUrl: NOTIFY_ICON,
      title: "Garmin upload",
      message
    })
    .catch(() => {});
}

export function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function getProcessedKeysMap() {
  const data = await chrome.storage.local.get(PROCESSED_KEYS_STORAGE);
  return data?.[PROCESSED_KEYS_STORAGE] || {};
}

export async function setProcessedKeysMap(map) {
  await chrome.storage.local.set({ [PROCESSED_KEYS_STORAGE]: map });
}

export async function getPendingActivityKeys() {
  const data = await chrome.storage.local.get([PENDING_KEYS_STORAGE, PENDING_KEYS_READY_STORAGE]);
  const keys = Array.isArray(data?.[PENDING_KEYS_STORAGE]) ? data[PENDING_KEYS_STORAGE] : [];

  return {
    keys: keys.map(String).filter(Boolean),
    ready: data?.[PENDING_KEYS_READY_STORAGE] === true
  };
}

export async function setPendingActivityKeys(keys) {
  await chrome.storage.local.set({
    [PENDING_KEYS_STORAGE]: [...new Set(keys)].map(String),
    [PENDING_KEYS_READY_STORAGE]: true
  });
}

export function resetRuntimeCaches() {
  if (logFlushTimer) {
    clearTimeout(logFlushTimer);
    logFlushTimer = null;
  }
  logState.loaded = false;
  sharedLogInitialization = null;
  logState.lines = [];
  logState.lastEntryAt = "";
  logState.dirty = false;
  logFlushQueue = Promise.resolve();
}

export async function ensureStrictStateMigration() {
  const state = await chrome.storage.local.get([
    SYNC_STATE_VERSION_STORAGE,
    PROCESSED_KEYS_STORAGE
  ]);
  const version = state?.[SYNC_STATE_VERSION_STORAGE];

  if (version === SYNC_STATE_VERSION) {
    return { migrated: false, clearedKeys: 0 };
  }

  const existing = state?.[PROCESSED_KEYS_STORAGE] || {};
  const clearedKeys = Object.keys(existing).length;

  await chrome.storage.local.set({
    [PROCESSED_KEYS_STORAGE]: {},
    [PENDING_KEYS_STORAGE]: [],
    [PENDING_KEYS_READY_STORAGE]: false,
    [SYNC_STATE_VERSION_STORAGE]: SYNC_STATE_VERSION,
    strictStateMigratedAt: new Date().toISOString()
  });

  await appendLog("warn", "Strict state migration applied", {
    fromVersion: version ?? null,
    toVersion: SYNC_STATE_VERSION,
    clearedKeys
  });

  return { migrated: true, clearedKeys };
}

export async function waitForTabComplete(tabId, timeoutMs = 60000) {
  const { promise: tabCompleted, resolve, reject } = Promise.withResolvers();
  const onUpdated = (updatedTabId, changeInfo, tab) => {
    if (updatedTabId === tabId && (changeInfo.status === "complete" || tab?.status === "complete")) {
      resolve();
    }
  };

  chrome.tabs.onUpdated.addListener(onUpdated);
  const timer = setTimeout(() => reject(new Error(`Timed out waiting for tab ${tabId}`)), timeoutMs);

  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.status !== "complete") {
      await tabCompleted;
    }
  } finally {
    clearTimeout(timer);
    chrome.tabs.onUpdated.removeListener(onUpdated);
  }
}
