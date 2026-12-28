import { appendLog, errorText } from "./runtime.js";

export const MYWHOOSH_APP_ENTRY_URL = "https://event.mywhoosh.com/user/activities#profile";
const MYWHOOSH_AUTH_STORAGE = "mywhooshAuth";

export function isMyWhooshUrl(url) {
  return Boolean(URL.parse(url)?.hostname.endsWith(".mywhoosh.com"));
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

export async function collectMyWhooshAuth(tabId) {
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

export async function getStoredMyWhooshAuth() {
  const data = await chrome.storage.local.get(MYWHOOSH_AUTH_STORAGE);
  return normalizeStoredMyWhooshAuth(data?.[MYWHOOSH_AUTH_STORAGE]);
}

export async function setStoredMyWhooshAuth(auth, source = "tab") {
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

export async function clearStoredMyWhooshAuth(reason = "") {
  await chrome.storage.local.remove(MYWHOOSH_AUTH_STORAGE);
  if (reason) {
    await appendLog("warn", "Cleared stored MyWhoosh auth token", {
      reason
    });
  }
}
