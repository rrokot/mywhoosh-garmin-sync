"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadMwg, plain } = require("./harness");

const LIST_URL = "https://www.strava.com/athlete/training_activities";
const RIDE = { id: "r1", name: "Порог 3×5", startLocal: "2026-12-26T17:22:31.000Z" };
const RIDE_START = Date.UTC(2026, 11, 26, 17, 22, 31) / 1000;
const DAY = 24 * 60 * 60;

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

function loadWithStrava({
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
  const { MWG, chrome, context } = loadMwg({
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
  chrome.tabs.create = (props, cb) => { openedTabs.push(plain(props)); cb({ id: 7 }); };
  chrome.tabs.remove = (id, cb) => { closedTabs.push(id); cb(); };
  chrome.scripting.executeScript = async ({ func, args }) => [{ result: await func(...args) }];
  return { MWG, chrome, listed, saved, openedTabs, closedTabs };
}

test("a ride that came through Garmin gets its source name, tags and the indoor mark stay", async () => {
  const strava = loadWithStrava({
    pages: [[
      stravaActivity({ id: 101, name: "Morning Run", start_date_local_raw: RIDE_START + 1 }),
      stravaActivity(),
      stravaActivity({ id: 99, start_date_local_raw: RIDE_START - DAY })
    ]]
  });
  await strava.MWG.queueStravaName(RIDE);

  assert.equal(await strava.MWG.nameQueuedRidesInStrava(), 0);

  assert.equal(strava.saved.length, 1);
  assert.equal(strava.saved[0].url, `${LIST_URL}/100`);
  assert.deepEqual(strava.saved[0].body, {
    ...plain(stravaActivity({ name: "Порог 3×5" })),
    "activity[tags][]": ["", "Race"],
    "activity[trainer]": ["0", "1"]
  });
  assert.equal(strava.saved[0].headers["X-CSRF-Token"], "csrf");
  assert.deepEqual(strava.listed, [{ page: 1, credentials: "include" }]);
  assert.deepEqual(strava.openedTabs, [{ url: "https://www.strava.com/athlete/training", active: false }]);
  assert.deepEqual(strava.closedTabs, [7]);
  assert.deepEqual(plain(await strava.MWG.getStravaNamingQueue()), []);
});

test("a copy sent by Blocks itself is left alone together with its duplicate", async () => {
  const strava = loadWithStrava({
    pages: [[stravaActivity(), stravaActivity({ id: 102, name: "Порог 3×5 · via BLOCKS" })]]
  });
  await strava.MWG.queueStravaName(RIDE);

  assert.equal(await strava.MWG.nameQueuedRidesInStrava(), 0);
  assert.deepEqual(strava.saved, []);
  assert.deepEqual(strava.openedTabs, []);
});

test("a ride that has not arrived stays queued, and older pages are read until its date", async () => {
  const strava = loadWithStrava({
    pages: [
      [stravaActivity({ id: 103, start_date_local_raw: RIDE_START + DAY })],
      [stravaActivity({ id: 99, start_date_local_raw: RIDE_START - DAY })],
      [stravaActivity({ id: 98, start_date_local_raw: RIDE_START - 2 * DAY })]
    ]
  });
  await strava.MWG.queueStravaName(RIDE);

  assert.equal(await strava.MWG.nameQueuedRidesInStrava(), 1);
  assert.deepEqual(strava.listed.map((request) => request.page), [1, 2]);
  assert.deepEqual(strava.saved, []);
  assert.equal((await strava.MWG.getStravaNamingQueue()).length, 1);
});

test("a rejected rename keeps the ride queued and closes the tab", async () => {
  const strava = loadWithStrava({ pages: [[stravaActivity()]], saveStatus: 422 });
  await strava.MWG.queueStravaName(RIDE);

  await assert.rejects(strava.MWG.nameQueuedRidesInStrava(), /Strava rename failed: HTTP 422/);
  assert.equal((await strava.MWG.getStravaNamingQueue()).length, 1);
  assert.deepEqual(strava.closedTabs, [7]);
});

test("nothing is saved when the Strava edit form is missing, as that would drop tags", async () => {
  const strava = loadWithStrava({ pages: [[stravaActivity()]], hasEditForm: false });
  await strava.MWG.queueStravaName(RIDE);

  await assert.rejects(strava.MWG.nameQueuedRidesInStrava(), /edit form not found/);
  assert.deepEqual(strava.saved, []);
});

test("signed out of Strava: ignored if it was never used here, reported otherwise", async () => {
  const unused = loadWithStrava({ listStatus: 401 });
  await unused.MWG.queueStravaName(RIDE);
  assert.equal(await unused.MWG.nameQueuedRidesInStrava(), 0);
  assert.deepEqual(plain(await unused.MWG.getStravaNamingQueue()), []);

  const expired = loadWithStrava({ listStatus: 401, storage: { stravaSessionSeen: true } });
  await expired.MWG.queueStravaName(RIDE);
  await assert.rejects(expired.MWG.nameQueuedRidesInStrava(), /HTTP 401/);
  assert.equal((await expired.MWG.getStravaNamingQueue()).length, 1);
});

test("nothing is requested without queued rides; nameless and week-old rides are not queued", async () => {
  const strava = loadWithStrava({
    storage: {
      stravaNamingQueue: [{ id: "old", name: "Old", localStart: 1, queuedAt: Date.now() - 8 * DAY * 1000 }]
    }
  });
  await strava.MWG.queueStravaName({ ...RIDE, name: " " });
  await strava.MWG.queueStravaName({ ...RIDE, startLocal: "" });

  assert.equal(await strava.MWG.nameQueuedRidesInStrava(), 0);
  assert.deepEqual(strava.listed, []);
});
