(() => {
  const MWG = globalThis.MWG;
  const GARMIN_CONNECTAPI_UPLOAD_URL = "https://connectapi.garmin.com/upload-service/upload";
  const GARMIN_SSO_BASE_URL = "https://sso.garmin.com/sso";
  const GARMIN_SSO_EMBED_URL = `${GARMIN_SSO_BASE_URL}/embed`;
  const GARMIN_SSO_SIGNIN_URL = `${GARMIN_SSO_BASE_URL}/signin`;
  const GARMIN_OAUTH_CONSUMER_URL = "https://thegarth.s3.amazonaws.com/oauth_consumer.json";
  const GARMIN_OAUTH_USER_AGENT = "com.garmin.android.apps.connectmobile";
  const GARMIN_AUTH_WAIT_TIMEOUT_MS = 180000;
  const GARMIN_AUTH_POLL_INTERVAL_MS = 2500;
  const GARMIN_UPLOAD_STRATEGY = "connectapi/upload+oauth2-from-sso";
  const GARMIN_API_AUTH_MAX_AGE_MS = 15 * 60 * 1000;
  const PROCESSED_KEYS_STORAGE = "processedFitKeys";
  const NOTIFY_ICON = chrome.runtime.getURL("icons/icon-128.png");
  const NOTIFY_STATUS_ID = "mwg-status";

  const MYWHOOSH_ACTIVITIES_URL = "https://service14.mywhoosh.com/v2/rider/profile/activities";
  const MYWHOOSH_DOWNLOAD_URL = "https://service14.mywhoosh.com/v2/rider/profile/download-activity-file";
  const MYWHOOSH_APP_ENTRY_URL = "https://event.mywhoosh.com/user/activities#profile";
  const MYWHOOSH_AES_KEY = "D9436E508087E863";
  const MYWHOOSH_DEFAULT_TYPE = "";
  const MYWHOOSH_DEFAULT_SORT = "DESC";
  const MYWHOOSH_MAX_PAGES = 100;
  const MYWHOOSH_AUTH_STORAGE = "mywhooshAuth";
  const LEGACY_LOGS_STORAGE = "syncLogs";
  const LOG_LINES_STORAGE = "syncLogLines";
  const LOG_LINES_LIMIT = 1200;
  const LOG_LINE_PREFIX = "MWGLOG";
  const LOG_LINE_DATA_MAX_LEN = 700;
  const LOG_FLUSH_DELAY_MS = 400;
  const PENDING_KEYS_STORAGE = "pendingActivityKeys";
  const PENDING_KEYS_READY_STORAGE = "pendingActivityKeysReady";
  const SYNC_STATE_VERSION_STORAGE = "syncStateVersion";
  const SYNC_STATE_VERSION = 2;
  const EXTENSION_VERSION = chrome.runtime.getManifest().version;
  const logState = {
    loaded: false,
    lines: [],
    lastEntryAt: "",
    dirty: false
  };
  let logFlushTimer = null;
  let logFlushQueue = Promise.resolve();
  let sharedLogInitialization = null;

  function errorText(error) {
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

  function flushLogs() {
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

  async function appendLog(level, message, data) {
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

  async function saveLastError(message) {
    await chrome.storage.local.set({
      lastError: String(message || ""),
      lastErrorAt: new Date().toISOString()
    });
    await appendLog("error", "lastError updated", { message: String(message || "") });
  }

  async function setUserStatus(status, message, extra = {}) {
    const payload = {
      syncStatus: String(status || ""),
      syncStatusMessage: String(message || ""),
      syncStatusAt: new Date().toISOString(),
      ...extra
    };

    await chrome.storage.local.set(payload);
  }

  function notify(message, notificationId = NOTIFY_STATUS_ID) {
    chrome.notifications
      .create(notificationId, {
        type: "basic",
        iconUrl: NOTIFY_ICON,
        title: "Garmin upload",
        message
      })
      .catch(() => {});
  }

  function isMyWhooshUrl(url) {
    return Boolean(URL.parse(url)?.hostname.endsWith(".mywhoosh.com"));
  }

  function fitKey(url) {
    try {
      const parsed = new URL(url);
      const path = decodeURIComponent(parsed.pathname || "").toLowerCase();
      if (path) {
        return path;
      }
    } catch {
    }

    const noQuery = String(url || "").split("?")[0].trim().toLowerCase();
    return noQuery || String(url || "").trim().toLowerCase();
  }

  function activityKey(activity) {
    const id = String(
      activity?.activityFileId ?? activity?.fileId ?? activity?.activity_file_id ?? activity?.id ?? ""
    ).trim();
    if (id) {
      return `activity:${id}`;
    }

    const url = activity?.downloadUrl || activity?.url || "";
    return `url:${fitKey(url)}`;
  }

  function inferFilename(url, contentDisposition, index) {
    if (contentDisposition) {
      const utfMatch = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i);
      if (utfMatch?.[1]) {
        try {
          return decodeURIComponent(utfMatch[1]);
        } catch {
          return utfMatch[1];
        }
      }
      const plainMatch = contentDisposition.match(/filename="?([^"]+)"?/i);
      if (plainMatch?.[1]) {
        return plainMatch[1];
      }
    }

    try {
      const parsed = new URL(url);
      const name = parsed.pathname.split("/").pop();
      if (name) {
        return decodeURIComponent(name);
      }
    } catch {
    }

    return `mywhoosh_activity_${Date.now()}_${index}.fit`;
  }

  function looksLikeDuplicate(status, bodyText) {
    const text = (bodyText || "").toLowerCase();
    return (
      status === 409 ||
      text.includes("duplicate") ||
      text.includes("already exists") ||
      text.includes("already uploaded")
    );
  }

  function isGarminSignInUrl(url) {
    const text = String(url || "").toLowerCase();
    return text.includes("/signin") || text.includes("sso.garmin.com/portal/sso");
  }

  function isGarminAuthRedirectResponse(responseUrl) {
    const text = String(responseUrl || "").toLowerCase();
    return text.includes("/signin") || text.includes("sso.garmin.com/portal/sso");
  }

  function hasUploadFailures(bodyObj) {
    const failureLists = [bodyObj?.failures, bodyObj?.detailedImportResult?.failures];
    return bodyObj?.success === false || failureLists.some((failures) => Array.isArray(failures) && failures.length > 0);
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function getProcessedKeysMap() {
    const data = await chrome.storage.local.get(PROCESSED_KEYS_STORAGE);
    return data?.[PROCESSED_KEYS_STORAGE] || {};
  }

  async function setProcessedKeysMap(map) {
    await chrome.storage.local.set({ [PROCESSED_KEYS_STORAGE]: map });
  }

  async function getPendingActivityKeys() {
    const data = await chrome.storage.local.get([PENDING_KEYS_STORAGE, PENDING_KEYS_READY_STORAGE]);
    const keys = Array.isArray(data?.[PENDING_KEYS_STORAGE]) ? data[PENDING_KEYS_STORAGE] : [];

    return {
      keys: keys.map(String).filter(Boolean),
      ready: data?.[PENDING_KEYS_READY_STORAGE] === true
    };
  }

  async function setPendingActivityKeys(keys) {
    await chrome.storage.local.set({
      [PENDING_KEYS_STORAGE]: [...new Set(keys)].map(String),
      [PENDING_KEYS_READY_STORAGE]: true
    });
  }

  function resetRuntimeCaches() {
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

  async function ensureStrictStateMigration() {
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

  async function waitForTabComplete(tabId, timeoutMs = 60000) {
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

  async function injectMyWhooshContentScript(tabId) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/mywhoosh-auth.js"]
    });
  }

  async function sendMessageToTabWithRetry(tabId, message) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (error) {
      const text = errorText(error).toLowerCase();
      if (!text.includes("receiving end does not exist")) {
        throw error;
      }

      await appendLog("warn", "Content script missing, injecting and retrying sendMessage", {
        tabId,
        messageType: message?.type || ""
      });
      await injectMyWhooshContentScript(tabId);
      return await chrome.tabs.sendMessage(tabId, message);
    }
  }

  async function collectMyWhooshAuth(tabId) {
    return await sendMessageToTabWithRetry(tabId, { type: "COLLECT_MYWHOOSH_AUTH" });
  }

  function normalizeStoredMyWhooshAuth(auth) {
    const webToken = String(auth?.webToken || "").trim();
    if (!webToken) {
      return null;
    }

    return {
      webToken,
      pageUrl: String(auth?.pageUrl || "").trim(),
      capturedAt: String(auth?.capturedAt || new Date().toISOString())
    };
  }

  async function getStoredMyWhooshAuth() {
    const data = await chrome.storage.local.get(MYWHOOSH_AUTH_STORAGE);
    return normalizeStoredMyWhooshAuth(data?.[MYWHOOSH_AUTH_STORAGE]);
  }

  async function setStoredMyWhooshAuth(auth, source = "tab") {
    const normalized = normalizeStoredMyWhooshAuth({
      ...auth,
      capturedAt: new Date().toISOString()
    });
    if (!normalized) {
      return null;
    }

    await chrome.storage.local.set({
      [MYWHOOSH_AUTH_STORAGE]: normalized
    });
    await appendLog("info", "Stored MyWhoosh auth token", {
      source,
      pageUrl: normalized.pageUrl,
      length: normalized.webToken.length
    });
    return normalized;
  }

  async function clearStoredMyWhooshAuth(reason = "") {
    await chrome.storage.local.remove(MYWHOOSH_AUTH_STORAGE);
    if (reason) {
      await appendLog("warn", "Cleared stored MyWhoosh auth token", {
        reason
      });
    }
  }

  Object.assign(MWG, {
    EXTENSION_VERSION,
    GARMIN_API_AUTH_MAX_AGE_MS,
    GARMIN_AUTH_POLL_INTERVAL_MS,
    GARMIN_AUTH_WAIT_TIMEOUT_MS,
    GARMIN_CONNECTAPI_UPLOAD_URL,
    GARMIN_OAUTH_CONSUMER_URL,
    GARMIN_OAUTH_USER_AGENT,
    GARMIN_SSO_BASE_URL,
    GARMIN_SSO_EMBED_URL,
    GARMIN_SSO_SIGNIN_URL,
    GARMIN_UPLOAD_STRATEGY,
    LOG_LINES_STORAGE,
    MYWHOOSH_AUTH_STORAGE,
    MYWHOOSH_ACTIVITIES_URL,
    MYWHOOSH_APP_ENTRY_URL,
    MYWHOOSH_AES_KEY,
    MYWHOOSH_DEFAULT_SORT,
    MYWHOOSH_DEFAULT_TYPE,
    MYWHOOSH_DOWNLOAD_URL,
    MYWHOOSH_MAX_PAGES,
    PENDING_KEYS_STORAGE,
    PROCESSED_KEYS_STORAGE,
    SYNC_STATE_VERSION,
    SYNC_STATE_VERSION_STORAGE,
    activityKey,
    appendLog,
    clearStoredMyWhooshAuth,
    collectMyWhooshAuth,
    ensureStrictStateMigration,
    errorText,
    fitKey,
    flushLogs,
    getPendingActivityKeys,
    getStoredMyWhooshAuth,
    getProcessedKeysMap,
    hasUploadFailures,
    inferFilename,
    isGarminAuthRedirectResponse,
    isGarminSignInUrl,
    isMyWhooshUrl,
    looksLikeDuplicate,
    notify,
    resetRuntimeCaches,
    saveLastError,
    setPendingActivityKeys,
    setStoredMyWhooshAuth,
    setProcessedKeysMap,
    setUserStatus,
    wait,
    waitForTabComplete
  });
})();
