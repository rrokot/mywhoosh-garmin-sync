import { appendLog, errorText, notify, setUserStatus, wait, waitForTabComplete } from "./runtime.js";

const SIGN_IN_TIMEOUT_MS = 180000;
const SIGN_IN_POLL_INTERVAL_MS = 2500;
const TAB_LOAD_TIMEOUT_MS = 90000;

async function showSignInPhase(message, phase) {
  const { syncProgress } = await chrome.storage.local.get("syncProgress");
  await setUserStatus("running", message, {
    syncInProgress: true,
    syncProgress: { ...syncProgress, phase }
  });
}

async function openSignInTab(service, url) {
  try {
    const [previousTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const signInTab = await chrome.tabs.create({ url, active: true });
    await waitForTabComplete(signInTab.id, TAB_LOAD_TIMEOUT_MS);
    return { signInTabId: signInTab.id, previousTabId: previousTab?.id };
  } catch (error) {
    throw new Error(`Could not open ${service} sign-in tab: ${errorText(error)}`);
  }
}

async function returnToPreviousTab({ signInTabId, previousTabId }) {
  await chrome.tabs.remove(signInTabId).catch(() => {});
  if (previousTabId) {
    await chrome.tabs.update(previousTabId, { active: true }).catch(() => {});
  }
}

async function isTabOpen(tabId) {
  return await chrome.tabs.get(tabId).then(() => true, () => false);
}

async function waitForSignIn(service, signInTabId, detectSignIn) {
  const deadline = Date.now() + SIGN_IN_TIMEOUT_MS;

  while (Date.now() < deadline) {
    await wait(SIGN_IN_POLL_INTERVAL_MS);
    const wasTabOpenBeforeCheck = await isTabOpen(signInTabId);
    const signIn = await detectSignIn(signInTabId);
    if (signIn) {
      return signIn;
    }
    if (!wasTabOpenBeforeCheck) {
      throw new Error(`${service} sign-in tab was closed before login. Retry and sign in.`);
    }
  }

  throw new Error(`${service} login not completed in time. Sign in on ${service} tab and retry.`);
}

export async function signInThroughTab({ service, url, detectSignIn, watchTab = () => () => {} }) {
  const phaseSuffix = `${service.toLowerCase()}_login`;
  await appendLog("warn", `${service} login required, opening sign-in tab`);
  notify(`${service} login required. Complete sign-in in opened tab.`);
  await showSignInPhase(`Waiting for ${service} login...`, `waiting_${phaseSuffix}`);

  const tabs = await openSignInTab(service, url);
  const startedAt = Date.now();
  const stopWatchingTab = watchTab(tabs.signInTabId);
  let signIn = null;
  try {
    signIn = await waitForSignIn(service, tabs.signInTabId, detectSignIn);
  } finally {
    stopWatchingTab();
  }

  await returnToPreviousTab(tabs);
  await showSignInPhase(`${service} login detected. Continuing sync...`, `resuming_after_${phaseSuffix}`);
  await appendLog("info", `${service} login confirmed`, { waitedMs: Date.now() - startedAt });
  notify(`${service} login detected. Continuing sync...`);
  return signIn;
}
