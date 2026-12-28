"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadMwg, withoutVmPrototypes, EXTENSION_DIR } = require("./harness");

const TAB_ID = 7;

function loadWithTab(status) {
  const listeners = new Set();
  const loaded = loadMwg();
  loaded.chrome.tabs.get = async (id) => ({ id, status, url: "https://blocks.zone/" });
  loaded.chrome.tabs.onUpdated = {
    addListener: (listener) => listeners.add(listener),
    removeListener: (listener) => listeners.delete(listener)
  };
  return { ...loaded, listeners };
}

test("an already loaded tab needs no waiting", async () => {
  const { MWG, listeners } = loadWithTab("complete");
  await MWG.waitForTabComplete(TAB_ID);
  assert.equal(listeners.size, 0);
});

test("a loading tab is awaited, updates of other tabs are ignored", async () => {
  const { MWG, listeners } = loadWithTab("loading");
  let completed = false;
  const waiting = MWG.waitForTabComplete(TAB_ID).then(() => { completed = true; });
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
  const stuck = loadWithTab("loading");
  await assert.rejects(stuck.MWG.waitForTabComplete(TAB_ID, 5), /Timed out waiting for tab 7/);
  assert.equal(stuck.listeners.size, 0);

  const gone = loadWithTab("loading");
  gone.chrome.tabs.get = async () => { throw new Error("No tab with id: 7."); };
  await assert.rejects(gone.MWG.waitForTabComplete(TAB_ID), /No tab with id: 7/);
  assert.equal(gone.listeners.size, 0);
});

test("a sync starts from an open tab once, and a closed tab is reported", async () => {
  const { chrome, context } = loadWithTab("complete");
  let onMessage = null;
  chrome.runtime.onMessage = { addListener: (listener) => { onMessage = listener; } };
  vm.runInContext(
    fs.readFileSync(path.join(EXTENSION_DIR, "background/service-worker.js"), "utf8"),
    context
  );
  const startSync = () =>
    new Promise((resolve) => {
      const keepsChannelOpen = onMessage({ type: "START_SYNC", source: "blocks", tabId: TAB_ID }, null, resolve);
      assert.equal(keepsChannelOpen, true);
    });

  const [first, second] = await Promise.all([startSync(), startSync()]);
  assert.deepEqual(withoutVmPrototypes(first), { ok: true });
  assert.deepEqual(withoutVmPrototypes(second), { ok: false, error: "Sync is already running." });

  const closed = loadWithTab("complete");
  closed.chrome.runtime.onMessage = { addListener: (listener) => { onMessage = listener; } };
  closed.chrome.tabs.get = async () => { throw new Error("No tab with id: 7."); };
  vm.runInContext(
    fs.readFileSync(path.join(EXTENSION_DIR, "background/service-worker.js"), "utf8"),
    closed.context
  );
  assert.deepEqual(withoutVmPrototypes(await startSync()), { ok: false, error: "No tab with id: 7." });
});

test("a generated OAuth nonce is 32 hex characters", () => {
  const { MWG } = loadMwg();
  const header = MWG.buildGarminOAuth1AuthorizationHeader({
    method: "GET",
    url: "https://connectapi.garmin.com/x",
    consumerKey: "key",
    consumerSecret: "secret"
  });
  assert.match(header, /oauth_nonce="[0-9a-f]{32}"/);
});
