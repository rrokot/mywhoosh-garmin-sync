import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "./harness.js";

const TOTAL_PAGES = 4;

function pageActivitiesNewestFirst(page) {
  return [{ activityFileId: `${page}0` }, { activityFileId: `${page}1` }];
}

function keyOf(page, slot) {
  return `activity:${page}${slot}`;
}

async function setup() {
  const requestedPages = [];
  const loaded = await loadExtension({
    fetch: async (_url, init) => {
      const page = requestedPages.length + 1;
      requestedPages.push(page);
      const body = JSON.stringify({ results: pageActivitiesNewestFirst(page), totalPages: TOTAL_PAGES });
      assert.equal(init.method, "POST");
      return {
        ok: true,
        status: 200,
        url: String(_url),
        headers: { get: () => "application/json" },
        text: async () => body
      };
    }
  });

  return { extension: loaded.extension, requestedPages };
}

function processedSetFor(pages) {
  const processed = new Set();
  for (const page of pages) {
    processed.add(keyOf(page, 0));
    processed.add(keyOf(page, 1));
  }
  return processed;
}

test("a full scan is made when nothing is processed yet", async () => {
  const { extension, requestedPages } = await setup();

  const scan = await extension.fetchAllMyWhooshActivities("token", {
    isProcessed: () => false,
    pendingKeys: [],
    allowEarlyStop: true
  });

  assert.deepEqual(requestedPages, [1, 2, 3, 4]);
  assert.equal(scan.activities.length, 8);
  assert.equal(scan.stoppedEarly, false);
  assert.equal(scan.completeScan, true);
});

test("paging stops after the first fully processed page", async () => {
  const { extension, requestedPages } = await setup();
  const processed = processedSetFor([1, 2, 3, 4]);

  const scan = await extension.fetchAllMyWhooshActivities("token", {
    isProcessed: (key) => processed.has(key),
    pendingKeys: [],
    allowEarlyStop: true
  });

  assert.deepEqual(requestedPages, [1], "page 1 fully processed means every older page is too");
  assert.equal(scan.stoppedEarly, true);
  assert.equal(scan.completeScan, false);
});

test("paging continues past processed pages while new activities appear", async () => {
  const { extension, requestedPages } = await setup();
  const processed = processedSetFor([2, 3, 4]);

  const scan = await extension.fetchAllMyWhooshActivities("token", {
    isProcessed: (key) => processed.has(key),
    pendingKeys: [],
    allowEarlyStop: true
  });

  assert.deepEqual(requestedPages, [1, 2], "page 1 is new, so page 2 must still be checked");
  assert.equal(scan.stoppedEarly, true);
});

test("a pending key from an older page keeps the scan going", async () => {
  const { extension, requestedPages } = await setup();
  const neverUploadedKey = keyOf(2, 1);
  const processed = processedSetFor([1, 2, 3, 4]);
  processed.delete(neverUploadedKey);

  const scan = await extension.fetchAllMyWhooshActivities("token", {
    isProcessed: (key) => processed.has(key),
    pendingKeys: [neverUploadedKey],
    allowEarlyStop: true
  });

  assert.deepEqual(
    requestedPages,
    [1, 2, 3],
    "page 1 alone would have stopped the scan; the pending key forces page 2, then page 3 stops it"
  );
  assert.equal(scan.stoppedEarly, true);
  assert.ok(
    scan.activities.some((activity) => extension.activityKey(activity) === neverUploadedKey),
    "the pending activity is part of the result"
  );
});

test("early stop is disabled until the pending set is known", async () => {
  const { extension, requestedPages } = await setup();
  const processed = processedSetFor([1, 2, 3, 4]);

  const scan = await extension.fetchAllMyWhooshActivities("token", {
    isProcessed: (key) => processed.has(key),
    pendingKeys: [],
    allowEarlyStop: false
  });

  assert.deepEqual(requestedPages, [1, 2, 3, 4]);
  assert.equal(scan.stoppedEarly, false);
  assert.equal(scan.completeScan, true);
});

test("the last page never counts as an early stop", async () => {
  const { extension, requestedPages } = await setup();
  const processed = processedSetFor([4]);

  const scan = await extension.fetchAllMyWhooshActivities("token", {
    isProcessed: (key) => processed.has(key),
    pendingKeys: [],
    allowEarlyStop: true
  });

  assert.deepEqual(requestedPages, [1, 2, 3, 4]);
  assert.equal(scan.stoppedEarly, false);
  assert.equal(scan.completeScan, true, "a complete scan lets stale pending keys be pruned");
});
