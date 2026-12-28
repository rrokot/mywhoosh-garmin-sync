import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, withoutVmPrototypes } from "./harness.js";

const TAB_ID = 7;

async function loadWithTab(status) {
  const listeners = new Set();
  const loaded = await loadExtension();
  loaded.chrome.tabs.get = async (id) => ({ id, status, url: "https://blocks.zone/" });
  loaded.chrome.tabs.onUpdated = {
    addListener: (listener) => listeners.add(listener),
    removeListener: (listener) => listeners.delete(listener)
  };
  return { ...loaded, listeners };
}

test("an already loaded tab needs no waiting", async () => {
  const { extension, listeners } = await loadWithTab("complete");
  await extension.waitForTabComplete(TAB_ID);
  assert.equal(listeners.size, 0);
});

test("a loading tab is awaited, updates of other tabs are ignored", async () => {
  const { extension, listeners } = await loadWithTab("loading");
  let completed = false;
  const waiting = extension.waitForTabComplete(TAB_ID).then(() => { completed = true; });
  const [notifyUpdated] = listeners;

  notifyUpdated(TAB_ID + 1, { status: "complete" });
  notifyUpdated(TAB_ID, { status: "loading" });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(completed, false);

  notifyUpdated(TAB_ID, { status: "complete" });
  await waiting;
  assert.equal(listeners.size, 0);
});

test("a tab that never loads or is gone rejects and leaves no listener", async () => {
  const stuck = await loadWithTab("loading");
  await assert.rejects(stuck.extension.waitForTabComplete(TAB_ID, 5), /Timed out waiting for tab 7/);
  assert.equal(stuck.listeners.size, 0);

  const gone = await loadWithTab("loading");
  gone.chrome.tabs.get = async () => { throw new Error("No tab with id: 7."); };
  await assert.rejects(gone.extension.waitForTabComplete(TAB_ID), /No tab with id: 7/);
  assert.equal(gone.listeners.size, 0);
});

function startSyncFromTab(sendMessage) {
  return new Promise((resolve) => {
    const keepsChannelOpen = sendMessage({ type: "START_SYNC", source: "blocks", tabId: TAB_ID }, null, resolve);
    assert.equal(keepsChannelOpen, true);
  });
}

test("a sync starts from an open tab once, and a closed tab is reported", async () => {
  const open = await loadWithTab("complete");
  const sendToOpen = await open.startServiceWorker();
  const [first, second] = await Promise.all([startSyncFromTab(sendToOpen), startSyncFromTab(sendToOpen)]);
  assert.deepEqual(withoutVmPrototypes(first), { ok: true });
  assert.deepEqual(withoutVmPrototypes(second), { ok: false, error: "Sync is already running." });

  const closed = await loadWithTab("complete");
  closed.chrome.tabs.get = async () => { throw new Error("No tab with id: 7."); };
  const sendToClosed = await closed.startServiceWorker();
  assert.deepEqual(withoutVmPrototypes(await startSyncFromTab(sendToClosed)), { ok: false, error: "No tab with id: 7." });
});

test("a generated OAuth nonce is 32 hex characters", async () => {
  const { extension } = await loadExtension();
  const header = extension.buildGarminOAuth1AuthorizationHeader({
    method: "GET",
    url: "https://connectapi.garmin.com/x",
    consumerKey: "key",
    consumerSecret: "secret"
  });
  assert.match(header, /oauth_nonce="[0-9a-f]{32}"/);
});
