(() => {
  const MWG = globalThis.MWG;
  const SIGN_IN_WAIT_TIMEOUT_MS = 180000;
  const SIGN_IN_POLL_INTERVAL_MS = 2500;
  const NO_ACTIVITIES_PROGRESS_INTERVAL_MS = 12000;
  const PROGRESS_NOTIFY_EVERY_N_ITEMS = 3;
  const STRAVA_ARRIVAL_CHECKS = 24;
  const STRAVA_ARRIVAL_CHECK_INTERVAL_MS = 5000;
  const {
    BLOCKS_APP_ENTRY_URL,
    blocksActivityKey,
    buildBlocksFitUrl,
    clearStoredMyWhooshAuth,
    chromeTabsCreate,
    chromeTabsGet,
    chromeTabsQuery,
    chromeTabsRemove,
    chromeTabsUpdate,
    EXTENSION_VERSION,
    LOG_LINES_STORAGE,
    MYWHOOSH_APP_ENTRY_URL,
    activityKey,
    appendLog,
    collectMyWhooshAuth,
    ensureStrictStateMigration,
    errorText,
    extractFileId,
    fetchAllMyWhooshActivities,
    fetchMyWhooshDownloadUrl,
    fetchNewBlocksRides,
    flushLogs,
    getPendingActivityKeys,
    getProcessedKeysMap,
    getStravaNamingQueue,
    getStoredMyWhooshAuth,
    isBlocksSignedIn,
    isMyWhooshUrl,
    nameQueuedRidesInStrava,
    nameUploadedActivity,
    notify,
    queueRideForStravaNaming,
    resetGarminCaches,
    resetRuntimeCaches,
    saveLastError,
    setPendingActivityKeys,
    setStoredMyWhooshAuth,
    setProcessedKeysMap,
    setUserStatus,
    uploadOne,
    wait,
    waitForTabComplete
  } = MWG;

  let activeSyncRun = null;

  function nowIso() {
    return new Date().toISOString();
  }

  function buildLastUserFields(message) {
    return {
      lastUserMessage: message,
      lastUserMessageAt: nowIso()
    };
  }

  function hasMyWhooshToken(auth) {
    return Boolean(String(auth?.webToken || "").trim());
  }

  function isMyWhooshAuthError(error) {
    return Boolean(error?.mywhooshAuth) || /MyWhoosh API failed: HTTP (401|403)/i.test(errorText(error));
  }

  async function tryCollectMyWhooshAuthFromTab(tab, source = "active-tab") {
    if (!tab?.id || !isMyWhooshUrl(tab.url)) {
      return null;
    }

    const authResponse = await collectMyWhooshAuth(tab.id);
    if (!authResponse?.ok) {
      throw new Error(authResponse?.error || "Could not read MyWhoosh auth from tab");
    }

    if (!hasMyWhooshToken(authResponse)) {
      return null;
    }

    const stored = await setStoredMyWhooshAuth(authResponse, source);
    return stored ? { ...stored, source } : null;
  }

  async function resolveMyWhooshAuth(tab) {
    if (tab?.id && isMyWhooshUrl(tab.url)) {
      try {
        const tabAuth = await tryCollectMyWhooshAuthFromTab(tab, "active-tab");
        if (tabAuth) {
          return tabAuth;
        }

        await appendLog("warn", "MyWhoosh auth missing in current tab, checking stored token", {
          tabUrl: tab.url || ""
        });
      } catch (error) {
        await appendLog("warn", "Could not refresh MyWhoosh auth from current tab, checking stored token", {
          tabUrl: tab?.url || "",
          error: errorText(error)
        });
      }
    }

    const stored = await getStoredMyWhooshAuth();
    if (hasMyWhooshToken(stored)) {
      await appendLog("info", "Using stored MyWhoosh auth token", {
        pageUrl: stored.pageUrl || "",
        capturedAt: stored.capturedAt || ""
      });
      return {
        ...stored,
        source: "storage"
      };
    }

    return null;
  }

  async function openSignInTab(url, service) {
    const [activeTab] = await chromeTabsQuery({
      active: true,
      lastFocusedWindow: true
    });
    const authTab = await chromeTabsCreate({
      url,
      active: true
    });

    if (!authTab?.id) {
      throw new Error(`Could not open ${service} sign-in tab`);
    }

    await waitForTabComplete(authTab.id, 90000);
    return {
      tabId: authTab.id,
      previousTabId: activeTab?.id ?? null,
      cleanupDone: false
    };
  }

  async function closeSignInTab(authTab) {
    if (!authTab || authTab.cleanupDone) {
      return;
    }
    authTab.cleanupDone = true;

    if (authTab.tabId) {
      try {
        await chromeTabsRemove(authTab.tabId);
      } catch (_) {
      }
    }

    if (authTab.previousTabId) {
      try {
        await chromeTabsUpdate(authTab.previousTabId, { active: true });
      } catch (_) {
      }
    }
  }

  async function ensureMyWhooshAuthInteractive(tab) {
    await appendLog("warn", "MyWhoosh login required, opening sign-in tab", {
      tabUrl: tab?.url || ""
    });
    notify("MyWhoosh login required. Complete sign-in in opened tab.");
    await setRunningStatus("Waiting for MyWhoosh login...", {
      syncProgress: {
        phase: "waiting_mywhoosh_login"
      }
    });

    let authTab = null;
    try {
      authTab = await openSignInTab(MYWHOOSH_APP_ENTRY_URL, "MyWhoosh");
    } catch (error) {
      throw new Error(`Could not open MyWhoosh sign-in tab: ${errorText(error)}`);
    }

    const startedAt = Date.now();
    while (Date.now() - startedAt < SIGN_IN_WAIT_TIMEOUT_MS) {
      await wait(SIGN_IN_POLL_INTERVAL_MS);

      let refreshedAuth = null;
      try {
        refreshedAuth = await tryCollectMyWhooshAuthFromTab(
          { id: authTab.tabId, url: MYWHOOSH_APP_ENTRY_URL },
          "interactive-auth-tab"
        );
      } catch (_) {
        refreshedAuth = null;
      }

      if (hasMyWhooshToken(refreshedAuth)) {
        await closeSignInTab(authTab);
        await setRunningStatus("MyWhoosh login detected. Continuing sync...", {
          syncProgress: {
            phase: "resuming_after_mywhoosh_login"
          }
        });
        await appendLog("info", "MyWhoosh auth confirmed after interactive sign-in", {
          waitedMs: Date.now() - startedAt
        });
        notify("MyWhoosh login detected. Continuing sync...");
        return refreshedAuth;
      }
    }

    throw new Error("MyWhoosh login not completed in time. Sign in on MyWhoosh tab and retry.");
  }

  async function ensureBlocksSignedIn() {
    if (await isBlocksSignedIn()) {
      return;
    }

    await appendLog("warn", "Blocks login required, opening sign-in tab");
    notify("Blocks login required. Complete sign-in in opened tab.");
    await setRunningStatus("Waiting for Blocks login...", {
      syncProgress: {
        phase: "waiting_blocks_login"
      }
    });

    const signInTab = await openSignInTab(BLOCKS_APP_ENTRY_URL, "Blocks");
    const startedAt = Date.now();
    while (Date.now() - startedAt < SIGN_IN_WAIT_TIMEOUT_MS) {
      await wait(SIGN_IN_POLL_INTERVAL_MS);

      if (await isBlocksSignedIn()) {
        await closeSignInTab(signInTab);
        await setRunningStatus("Blocks login detected. Continuing sync...", {
          syncProgress: {
            phase: "resuming_after_blocks_login"
          }
        });
        await appendLog("info", "Blocks login confirmed", {
          waitedMs: Date.now() - startedAt
        });
        notify("Blocks login detected. Continuing sync...");
        return;
      }

      try {
        await chromeTabsGet(signInTab.tabId);
      } catch (_) {
        throw new Error("Blocks sign-in tab was closed before login. Retry and sign in.");
      }
    }

    throw new Error("Blocks login not completed in time. Sign in on Blocks tab and retry.");
  }

  async function setRunningStatus(message, extra = {}) {
    await setUserStatus("running", message, {
      syncInProgress: true,
      ...extra
    });
  }

  async function setTerminalStatus(status, message, extra = {}) {
    await setUserStatus(status, message, {
      syncInProgress: false,
      syncProgress: null,
      ...buildLastUserFields(message),
      ...extra
    });
  }

  async function recoverInterruptedSyncRun() {
    let state = null;
    try {
      state = await chrome.storage.local.get([
        "syncInProgress",
        "syncStatus",
        "syncStatusAt",
        "syncStatusMessage"
      ]);
    } catch (_) {
      return;
    }

    if (!state?.syncInProgress) {
      return;
    }

    await setTerminalStatus("aborted", "Previous sync was interrupted. Start again.");
    await appendLog("warn", "Recovered interrupted sync state after worker restart", {
      previousStatus: String(state?.syncStatus || ""),
      previousMessage: String(state?.syncStatusMessage || ""),
      previousStatusAt: String(state?.syncStatusAt || "")
    });
  }

  function summarizeRunWithFirstFailure(summary) {
    const firstFailed = summary.items.find((item) => item.status === "failed");

    return {
      mode: summary.mode,
      scope: summary.scope,
      totalFound: summary.totalFound,
      totalNew: summary.totalNew,
      alreadyProcessed: summary.alreadyProcessed,
      uploaded: summary.uploaded,
      duplicate: summary.duplicate,
      failed: summary.failed,
      unnamed: summary.unnamed || 0,
      unnamedInStrava: summary.unnamedInStrava || 0,
      scannedPages: summary.scannedPages,
      stoppedEarly: summary.stoppedEarly,
      firstFailure: firstFailed ? `${firstFailed.fileId || firstFailed.key}: ${firstFailed.detail}` : ""
    };
  }

  function buildSummaryMessage(summary, migrationSuffix) {
    const firstFailed = summary.items.find((item) => item.status === "failed");
    const failSuffix = firstFailed?.detail ? ` | first fail: ${firstFailed.detail}` : "";
    const unnamedSuffix = summary.unnamed ? ` | not named in Garmin: ${summary.unnamed}` : "";
    const unnamedInStravaSuffix = summary.unnamedInStrava
      ? ` | not named in Strava: ${summary.unnamedInStrava}`
      : "";
    const noNewSuffix = Number(summary.totalNew || 0) <= 0 ? " | no new activities" : "";

    return `Uploaded: ${summary.uploaded}, Duplicate: ${summary.duplicate}, Failed: ${summary.failed}${migrationSuffix}${noNewSuffix}${unnamedSuffix}${unnamedInStravaSuffix}${failSuffix}`;
  }

  function createProgressReporter() {
    let lastProgressNotifiedAt = 0;
    let lastProgressCurrent = -1;

    return async (progress) => {
      const current = Number(progress?.current || 0);
      const total = Number(progress?.total || 0);
      const summary = progress?.summary || {};
      const phase = progress?.phase || "uploading";
      const now = Date.now();
      const shouldNotify =
        phase === "finished" ||
        current === 0 ||
        current === total ||
        current % PROGRESS_NOTIFY_EVERY_N_ITEMS === 0 ||
        now - lastProgressNotifiedAt >= NO_ACTIVITIES_PROGRESS_INTERVAL_MS;

      if (!shouldNotify || current === lastProgressCurrent) {
        return;
      }

      lastProgressCurrent = current;
      lastProgressNotifiedAt = now;

      const text =
        total <= 0
          ? "Sync: no activities"
          : `Sync: ${current}/${total} | Uploaded: ${summary.uploaded || 0}, Duplicate: ${summary.duplicate || 0}, Failed: ${summary.failed || 0}`;
      const progressSnapshot = {
        phase,
        mode: "new",
        current,
        total,
        totalFound: summary.totalFound || 0,
        uploaded: summary.uploaded || 0,
        duplicate: summary.duplicate || 0,
        failed: summary.failed || 0
      };

      notify(text);
      await appendLog("info", "Sync progress", {
        phase,
        current,
        total,
        uploaded: summary.uploaded || 0,
        duplicate: summary.duplicate || 0,
        failed: summary.failed || 0
      });
      await setRunningStatus(text, {
        syncProgress: progressSnapshot
      });
    };
  }

  async function carryNameToGarmin(name, importResult, summary, key) {
    const trimmedName = String(name || "").trim();
    if (!trimmedName) {
      return;
    }

    try {
      const garminActivityId = await nameUploadedActivity(importResult, trimmedName);
      await appendLog("info", "Garmin activity named", { key, garminActivityId, name: trimmedName });
    } catch (error) {
      summary.unnamed = (summary.unnamed || 0) + 1;
      await appendLog("warn", "Garmin activity uploaded but not named", {
        key,
        name: trimmedName,
        error: errorText(error)
      });
    }
  }

  async function waitUntilRidesAreNamedInStrava(maxChecks) {
    let { stillUnnamed } = await nameQueuedRidesInStrava();

    for (let checksDone = 1; stillUnnamed > 0 && checksDone < maxChecks; checksDone += 1) {
      await setRunningStatus(`Waiting for Strava to name rides: ${stillUnnamed}`);
      await wait(STRAVA_ARRIVAL_CHECK_INTERVAL_MS);
      ({ stillUnnamed } = await nameQueuedRidesInStrava());
    }

    return stillUnnamed;
  }

  async function carryNamesToStrava(summary) {
    const hasNewUploads = summary.uploaded > 0;

    try {
      summary.unnamedInStrava = await waitUntilRidesAreNamedInStrava(hasNewUploads ? STRAVA_ARRIVAL_CHECKS : 1);
      if (summary.unnamedInStrava) {
        await appendLog("warn", "Rides have not reached Strava yet", { waiting: summary.unnamedInStrava });
      }
    } catch (error) {
      summary.unnamedInStrava = (await getStravaNamingQueue()).length;
      await appendLog("warn", "Rides not named in Strava", {
        waiting: summary.unnamedInStrava,
        error: errorText(error)
      });
    }
  }

  async function uploadActivities({
    activities,
    keyOf,
    fileIdOf,
    nameOf,
    processed,
    summary,
    onProgress,
    uploadActivity,
    onUploaded = async () => {}
  }) {
    await onProgress({
      phase: "uploading",
      current: 0,
      total: activities.length,
      summary
    });

    for (let i = 0; i < activities.length; i += 1) {
      const activity = activities[i];
      const key = keyOf(activity);
      const fileId = fileIdOf(activity);

      try {
        const result = await uploadActivity(fileId, i + 1, activity);

        if (result.status === "uploaded") {
          summary.uploaded += 1;
        } else if (result.status === "duplicate") {
          summary.duplicate += 1;
        }

        processed[key] = true;
        await setProcessedKeysMap(processed);

        const item = {
          fileId,
          key,
          status: result.status,
          detail: result.detail,
          filename: result.filename
        };
        summary.items.push(item);
        await appendLog("info", "Activity processed", item);

        if (result.status === "uploaded") {
          await onUploaded(activity);
          await carryNameToGarmin(nameOf(activity), result.importResult, summary, key);
        }
      } catch (error) {
        summary.failed += 1;
        summary.items.push({
          fileId,
          key,
          status: "failed",
          detail: errorText(error)
        });
        await appendLog("error", "Activity failed", {
          fileId,
          key,
          error: errorText(error)
        });
      }

      await onProgress({
        phase: "uploading",
        current: i + 1,
        total: activities.length,
        summary
      });
    }
  }

  async function saveFinishedRun(service, summary, onProgress) {
    await chrome.storage.local.set({
      lastUploadSummary: summary,
      lastUploadAt: nowIso()
    });
    await appendLog("info", `${service} sync finished`, summarizeRunWithFirstFailure(summary));
    await onProgress({
      phase: "finished",
      current: summary.totalNew,
      total: summary.totalNew,
      summary
    });
  }

  async function handleUploadNewBlocksRides(onProgress) {
    await appendLog("info", "Blocks sync started");
    const processed = await getProcessedKeysMap();
    const { rides, alreadyProcessed } = await fetchNewBlocksRides({
      isProcessed: (key) => Boolean(processed[key])
    });
    const summary = {
      mode: "blocks_api",
      scope: "new",
      totalFound: alreadyProcessed + rides.length,
      totalNew: rides.length,
      alreadyProcessed,
      uploaded: 0,
      duplicate: 0,
      failed: 0,
      items: []
    };

    await uploadActivities({
      activities: rides,
      keyOf: blocksActivityKey,
      fileIdOf: (ride) => ride.id,
      nameOf: (ride) => ride.name,
      processed,
      summary,
      onProgress,
      uploadActivity: (rideId, index, ride) =>
        uploadOne(buildBlocksFitUrl(ride), index, {
          credentials: "include",
          filename: `blocks_${rideId}.fit`
        }),
      onUploaded: queueRideForStravaNaming
    });
    await carryNamesToStrava(summary);

    await saveFinishedRun("Blocks", summary, onProgress);
    return summary;
  }

  async function handleUploadNewMyWhooshActivities(token, onProgress) {
    await appendLog("info", "MyWhoosh sync started");
    const processed = await getProcessedKeysMap();
    const pendingRetryState = await getPendingActivityKeys();
    const scan = await fetchAllMyWhooshActivities(token, {
      isProcessed: (key) => Boolean(processed[key]),
      pendingKeys: pendingRetryState.keys,
      allowEarlyStop: pendingRetryState.ready
    });
    const activities = scan.activities;
    const selectedActivities = activities.filter((activity) => !processed[activityKey(activity)]);
    const alreadyProcessedCount = activities.length - selectedActivities.length;

    const summary = {
      mode: "mywhoosh_api",
      scope: "new",
      totalFound: alreadyProcessedCount + selectedActivities.length,
      totalNew: selectedActivities.length,
      alreadyProcessed: alreadyProcessedCount,
      uploaded: 0,
      duplicate: 0,
      failed: 0,
      scannedPages: scan.pagesRead,
      stoppedEarly: scan.stoppedEarly,
      items: []
    };

    if (alreadyProcessedCount > 0) {
      await appendLog("info", "Activities filtered before upload", {
        scope: summary.scope,
        alreadyProcessed: alreadyProcessedCount,
        selected: selectedActivities.length
      });
    }

    await uploadActivities({
      activities: selectedActivities,
      keyOf: activityKey,
      fileIdOf: extractFileId,
      nameOf: (activity) => activity?.title,
      processed,
      summary,
      onProgress,
      uploadActivity: async (fileId, index) => {
        if (!fileId) {
          throw new Error("Missing activity fileId");
        }

        return await uploadOne(await fetchMyWhooshDownloadUrl(token, fileId), index);
      }
    });

    await reconcilePendingKeysAfterScan(activities, processed, pendingRetryState, scan);

    await saveFinishedRun("MyWhoosh", summary, onProgress);
    return summary;
  }

  async function reconcilePendingKeysAfterScan(activities, processed, previousPending, scan) {
    const keysToRetry = new Set();

    if (!scan.completeScan) {
      const scannedKeys = new Set(activities.map((activity) => activityKey(activity)));
      for (const key of previousPending.keys) {
        if (!scannedKeys.has(key)) {
          keysToRetry.add(key);
        }
      }
    }

    for (const activity of activities) {
      const key = activityKey(activity);
      if (!processed[key]) {
        keysToRetry.add(key);
      }
    }

    await setPendingActivityKeys(Array.from(keysToRetry));
  }

  async function syncMyWhoosh(tab) {
    notify("Sync started: checking MyWhoosh auth...");
    await setRunningStatus("Checking MyWhoosh auth (new)");

    let myWhooshAuth = await resolveMyWhooshAuth(tab);
    if (!hasMyWhooshToken(myWhooshAuth)) {
      myWhooshAuth = await ensureMyWhooshAuthInteractive(tab);
    }

    notify("Sync started: loading MyWhoosh activities...");
    const onProgress = createProgressReporter();
    try {
      return await handleUploadNewMyWhooshActivities(myWhooshAuth.webToken, onProgress);
    } catch (error) {
      if (!isMyWhooshAuthError(error)) {
        throw error;
      }

      await clearStoredMyWhooshAuth("mywhoosh-api-auth-error");
      await appendLog("warn", "Stored MyWhoosh auth was rejected by API", {
        source: myWhooshAuth.source || "",
        tabUrl: tab?.url || ""
      });

      let refreshedAuth = null;
      try {
        refreshedAuth = await tryCollectMyWhooshAuthFromTab(tab, "auth-retry");
      } catch (refreshError) {
        await appendLog("warn", "Could not refresh MyWhoosh auth from tab after API auth error", {
          tabUrl: tab?.url || "",
          error: errorText(refreshError)
        });
      }

      if (!hasMyWhooshToken(refreshedAuth)) {
        refreshedAuth = await ensureMyWhooshAuthInteractive(tab);
      }

      await appendLog("info", "Retrying sync with refreshed MyWhoosh auth", {
        previousSource: myWhooshAuth.source || ""
      });
      return await handleUploadNewMyWhooshActivities(refreshedAuth.webToken, onProgress);
    }
  }

  async function syncBlocks() {
    notify("Sync started: checking Blocks login...");
    await setRunningStatus("Checking Blocks login (new)");
    await ensureBlocksSignedIn();

    notify("Sync started: loading Blocks rides...");
    return await handleUploadNewBlocksRides(createProgressReporter());
  }

  async function runOneClickSync(tab, source) {
    await appendLog("info", "Sync run started", {
      source,
      tabUrl: tab?.url || "",
      mode: "new"
    });
    await setUserStatus("started", "Started (new)", {
      syncInProgress: true,
      syncProgress: null
    });

    const migration = await ensureStrictStateMigration();
    let migrationSuffix = "";
    if (migration.migrated && migration.clearedKeys > 0) {
      migrationSuffix = ` | strict-state reset: ${migration.clearedKeys}`;
    }

    const summary = source === "blocks" ? await syncBlocks() : await syncMyWhoosh(tab);
    const message = buildSummaryMessage(summary, migrationSuffix);
    notify(message);
    await setTerminalStatus("finished", message);
  }

  async function reportSyncFailure(tab, error) {
    const message = errorText(error);
    const prefixedMessage = `Error: ${message}`;
    notify(prefixedMessage);
    saveLastError(message).catch(() => {});
    setTerminalStatus("error", prefixedMessage).catch(() => {});
    appendLog("error", "Sync run failed", {
      message,
      tabUrl: tab?.url || "",
      mode: "new"
    }).catch(() => {});
  }

  async function clearExtensionCache() {
    const state = await chrome.storage.local.get("syncInProgress");
    if (activeSyncRun || state?.syncInProgress) {
      throw new Error("Cannot clear cache while sync is running.");
    }

    resetGarminCaches();
    resetRuntimeCaches();
    await chrome.storage.local.clear();
  }

  function beginSyncRun(tab, source) {
    if (activeSyncRun) {
      return false;
    }

    activeSyncRun = runOneClickSync(tab, source)
      .catch((error) => reportSyncFailure(tab, error))
      .finally(() => {
        activeSyncRun = null;
      });
    return true;
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "GET_SYNC_LOG_LINES") {
      Promise.resolve(flushLogs())
        .catch(() => {})
        .then(() => chrome.storage.local.get(LOG_LINES_STORAGE))
        .then((data) => {
          sendResponse({
            ok: true,
            lines: Array.isArray(data?.[LOG_LINES_STORAGE]) ? data[LOG_LINES_STORAGE] : []
          });
        })
        .catch((error) => {
          sendResponse({ ok: false, error: errorText(error) });
        });
      return true;
    }

    if (message?.type === "CLEAR_EXTENSION_CACHE") {
      clearExtensionCache()
        .then(() => {
          sendResponse({ ok: true });
        })
        .catch((error) => {
          sendResponse({ ok: false, error: errorText(error) });
        });
      return true;
    }

    if (message?.type === "START_SYNC") {
      if (activeSyncRun) {
        sendResponse({ ok: false, error: "Sync is already running." });
        return false;
      }

      const source = message.source === "blocks" ? "blocks" : "mywhoosh";
      const rawTabId = message.tabId;
      const tabId =
        rawTabId === null || rawTabId === undefined || rawTabId === ""
          ? null
          : Number(rawTabId);
      if (tabId === null) {
        if (!beginSyncRun(null, source)) {
          sendResponse({ ok: false, error: "Sync is already running." });
          return false;
        }
        sendResponse({ ok: true });
        return false;
      }

      if (!Number.isFinite(tabId) || tabId <= 0) {
        sendResponse({ ok: false, error: "Invalid tabId" });
        return false;
      }

      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError || !tab) {
          sendResponse({
            ok: false,
            error: chrome.runtime.lastError?.message || "Tab not found"
          });
          return;
        }

        if (!beginSyncRun(tab, source)) {
          sendResponse({ ok: false, error: "Sync is already running." });
          return;
        }
        sendResponse({ ok: true });
      });
      return true;
    }

    return undefined;
  });

  recoverInterruptedSyncRun()
    .catch(() => {})
    .then(() =>
      appendLog("info", "Background worker initialized", {
        version: EXTENSION_VERSION
      }).catch(() => {})
    );
})();
