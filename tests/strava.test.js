import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, withoutVmPrototypes } from "./harness.js";

const LIST_URL = "https://www.strava.com/athlete/training_activities";
const RIDE = { id: "r1", name: "Порог 3×5", startLocal: "2026-12-26T17:22:31.000Z" };
const RIDE_START = Date.UTC(2026, 11, 26, 17, 22, 31) / 1000;
const DAY_SECONDS = 24 * 60 * 60;

function stravaActivity(overrides = {}) {
  return {
    id: 100,
    name: "Evening Ride",
    description: "kept as is",
    visibility: "everyone",
    trainer: true,
    tags: { 1: true, 2: false, 4: true },
    start_date_local_raw: RIDE_START,
    ...overrides
  };
}

function editFormStub() {
  const tagInputs = [["1", "Race"], ["2", "Workout"]].map(([tagId, value]) => ({ dataset: { tagId }, value }));
  return {
    querySelector: (selector) => (selector.includes("activity[trainer]") ? {} : null),
    querySelectorAll: () => tagInputs
  };
}

async function loadWithStrava({
  pages = [[]],
  listStatus = 200,
  saveStatus = 200,
  hasEditForm = true,
  storage = {}
} = {}) {
  const listed = [];
  const saved = [];
  const openedTabs = [];
  const closedTabs = [];
  const { extension, chrome, context } = await loadExtension({
    storage,
    fetch: async (url, init = {}) => {
      if (init.method === "PUT") {
        saved.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        return { ok: saveStatus < 300, status: saveStatus };
      }
      const page = Number(new URL(url).searchParams.get("page"));
      listed.push({ page, credentials: init.credentials });
      return {
        ok: listStatus === 200,
        status: listStatus,
        json: async () => ({ models: pages[page - 1] || [] })
      };
    }
  });

  context.document = {
    querySelector: (selector) => {
      if (selector === "#activity-template") {
        return hasEditForm ? { innerHTML: "form" } : null;
      }
      return { content: "csrf" };
    }
  };
  context.DOMParser = class {
    parseFromString(html) {
      return html ? editFormStub() : { querySelector: () => null };
    }
  };
  chrome.tabs.create = async (props) => { openedTabs.push(withoutVmPrototypes(props)); return { id: 7 }; };
  chrome.tabs.remove = async (id) => { closedTabs.push(id); };
  chrome.scripting.executeScript = async ({ func, args }) => [{ result: await func(...args) }];
  return { extension, chrome, listed, saved, openedTabs, closedTabs };
}

test("a ride that came through Garmin gets its source name, tags and the indoor mark stay", async () => {
  const strava = await loadWithStrava({
    pages: [[
      stravaActivity({ id: 101, name: "Morning Run", start_date_local_raw: RIDE_START + 1 }),
      stravaActivity(),
      stravaActivity({ id: 99, start_date_local_raw: RIDE_START - DAY_SECONDS })
    ]]
  });
  await strava.extension.queueRideForStravaNaming(RIDE);

  assert.equal((await strava.extension.nameQueuedRidesInStrava()).stillUnnamed, 0);

  assert.equal(strava.saved.length, 1);
  assert.equal(strava.saved[0].url, `${LIST_URL}/100`);
  assert.deepEqual(strava.saved[0].body, {
    ...withoutVmPrototypes(stravaActivity({ name: "Порог 3×5" })),
    "activity[tags][]": ["", "Race"],
    "activity[trainer]": ["0", "1"]
  });
  assert.equal(strava.saved[0].headers["X-CSRF-Token"], "csrf");
  assert.deepEqual(strava.listed, [{ page: 1, credentials: "include" }]);
  assert.deepEqual(strava.openedTabs, [{ url: "https://www.strava.com/athlete/training", active: false }]);
  assert.deepEqual(strava.closedTabs, [7]);
  assert.deepEqual(withoutVmPrototypes(await strava.extension.getStravaNamingQueue()), []);
});

test("a copy sent by Blocks itself is left alone together with its duplicate", async () => {
  const strava = await loadWithStrava({
    pages: [[stravaActivity(), stravaActivity({ id: 102, name: "Порог 3×5 · via BLOCKS" })]]
  });
  await strava.extension.queueRideForStravaNaming(RIDE);

  assert.equal((await strava.extension.nameQueuedRidesInStrava()).stillUnnamed, 0);
  assert.deepEqual(strava.saved, []);
  assert.deepEqual(strava.openedTabs, []);
});

test("a ride that has not arrived stays queued, and older pages are read until its date", async () => {
  const strava = await loadWithStrava({
    pages: [
      [stravaActivity({ id: 103, start_date_local_raw: RIDE_START + DAY_SECONDS })],
      [stravaActivity({ id: 99, start_date_local_raw: RIDE_START - DAY_SECONDS })],
      [stravaActivity({ id: 98, start_date_local_raw: RIDE_START - 2 * DAY_SECONDS })]
    ]
  });
  await strava.extension.queueRideForStravaNaming(RIDE);

  assert.equal((await strava.extension.nameQueuedRidesInStrava()).stillUnnamed, 1);
  assert.deepEqual(strava.listed.map((request) => request.page), [1, 2]);
  assert.deepEqual(strava.saved, []);
  assert.equal((await strava.extension.getStravaNamingQueue()).length, 1);
});

test("a rejected rename keeps the ride queued and closes the tab", async () => {
  const strava = await loadWithStrava({ pages: [[stravaActivity()]], saveStatus: 422 });
  await strava.extension.queueRideForStravaNaming(RIDE);

  await assert.rejects(strava.extension.nameQueuedRidesInStrava(), /Strava rename failed: HTTP 422/);
  assert.equal((await strava.extension.getStravaNamingQueue()).length, 1);
  assert.deepEqual(strava.closedTabs, [7]);
});

test("nothing is saved when the Strava edit form is missing, as that would drop tags", async () => {
  const strava = await loadWithStrava({ pages: [[stravaActivity()]], hasEditForm: false });
  await strava.extension.queueRideForStravaNaming(RIDE);

  await assert.rejects(strava.extension.nameQueuedRidesInStrava(), /edit form not found/);
  assert.deepEqual(strava.saved, []);
});

test("signed out of Strava: ignored if it was never used here, reported otherwise", async () => {
  const unused = await loadWithStrava({ listStatus: 401 });
  await unused.extension.queueRideForStravaNaming(RIDE);
  assert.equal((await unused.extension.nameQueuedRidesInStrava()).stillUnnamed, 0);
  assert.deepEqual(withoutVmPrototypes(await unused.extension.getStravaNamingQueue()), []);

  const expired = await loadWithStrava({ listStatus: 401, storage: { stravaSessionSeen: true } });
  await expired.extension.queueRideForStravaNaming(RIDE);
  await assert.rejects(expired.extension.nameQueuedRidesInStrava(), /HTTP 401/);
  assert.equal((await expired.extension.getStravaNamingQueue()).length, 1);
});

test("nothing is requested without queued rides; nameless and week-old rides are not queued", async () => {
  const strava = await loadWithStrava({
    storage: {
      stravaNamingQueue: [{ id: "old", name: "Old", localStartSeconds: 1, queuedAt: Date.now() - 8 * DAY_SECONDS * 1000 }]
    }
  });
  await strava.extension.queueRideForStravaNaming({ ...RIDE, name: " " });
  await strava.extension.queueRideForStravaNaming({ ...RIDE, startLocal: "" });

  assert.equal((await strava.extension.nameQueuedRidesInStrava()).stillUnnamed, 0);
  assert.deepEqual(strava.listed, []);
});
