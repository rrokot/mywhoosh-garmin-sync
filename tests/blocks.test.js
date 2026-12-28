"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadMwg, withoutVmPrototypes, EXTENSION_DIR } = require("./harness");

const TODAY = new Date(2026, 11, 27, 9, 0, 0);

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url: "",
    headers: { get: () => "application/json" },
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

function fitResponse(status = 200) {
  return {
    ok: status === 200,
    status,
    url: "",
    headers: { get: (name) => (name === "content-disposition" ? 'attachment; filename="ride.fit"' : null) },
    blob: async () => new Blob(["fit"])
  };
}

const LIST = {
  activities: {
    "2026-12-19": [{ id: "whoosh" }],
    "2026-12-24": [{ id: "road" }],
    "2026-12-26": [
      { id: "player", name: "Порог 3×5 · via BLOCKS", title: null, startLocal: "2026-12-26T17:22:31.000Z" },
      { id: "player2", name: "Default name", title: "Renamed by me", startLocal: "2026-12-26T19:00:00.000Z" }
    ]
  }
};
const SENDABLE = { player: true, player2: true };

function blocksServer({
  signedIn = () => true,
  detailStatus = {},
  fitStatus = {},
  stravaPage = () => jsonResponse({}, 401)
} = {}) {
  const requests = [];
  const fetch = async (rawUrl, init = {}) => {
    const url = new URL(rawUrl);
    requests.push({ url, credentials: init.credentials });

    if (url.host === "www.strava.com") {
      return stravaPage();
    }
    if (url.pathname === "/api/account/identity") {
      return signedIn() ? jsonResponse({ name: "x" }) : jsonResponse({ error: "unauthorized" }, 401);
    }
    if (url.pathname === "/api/activities") {
      return jsonResponse(signedIn() ? LIST : { activities: {} });
    }
    if (url.pathname === "/api/ride/fit") {
      return fitResponse(fitStatus[url.searchParams.get("activity")]);
    }
    const id = url.pathname.split("/").pop();
    if (detailStatus[id]) {
      return jsonResponse({}, detailStatus[id]);
    }
    return jsonResponse({ activity: { id, fitFile: true, ...(SENDABLE[id] ? { sendable: true } : {}) } });
  };
  return { fetch, requests };
}

test("only rides from the Blocks player are selected", async () => {
  const server = blocksServer();
  const { MWG } = loadMwg({ fetch: server.fetch });

  const scan = await MWG.fetchNewBlocksRides({ today: TODAY });

  assert.deepEqual(withoutVmPrototypes(scan.rides), [
    { id: "player", day: "2026-12-26", name: "Порог 3×5 · via BLOCKS", startLocal: "2026-12-26T17:22:31.000Z" },
    { id: "player2", day: "2026-12-26", name: "Renamed by me", startLocal: "2026-12-26T19:00:00.000Z" }
  ]);
  assert.equal(server.requests[0].url.search, "?from=2026-11-27&to=2026-12-27");
  assert.ok(server.requests.every((request) => request.credentials === "include"));
});

test("processed rides are not looked up again", async () => {
  const server = blocksServer();
  const { MWG } = loadMwg({ fetch: server.fetch });

  const scan = await MWG.fetchNewBlocksRides({
    today: TODAY,
    isProcessed: (key) => key === "blocks:player"
  });

  assert.deepEqual(withoutVmPrototypes(scan.rides).map((ride) => ride.id), ["player2"]);
  assert.equal(scan.alreadyProcessed, 1);
  assert.ok(!server.requests.some((request) => request.url.pathname.endsWith("/player")));
});

test("a ride that disappeared is skipped, any other API failure stops the sync", async () => {
  const gone = loadMwg({ fetch: blocksServer({ detailStatus: { player: 404 } }).fetch });
  const scan = await gone.MWG.fetchNewBlocksRides({ today: TODAY });
  assert.deepEqual(withoutVmPrototypes(scan.rides).map((ride) => ride.id), ["player2"]);

  const broken = loadMwg({ fetch: blocksServer({ detailStatus: { player: 500 } }).fetch });
  await assert.rejects(broken.MWG.fetchNewBlocksRides({ today: TODAY }), /HTTP 500/);
});

test("signed-out is told apart from a broken API by identity, as the activity list answers 200 when signed out", async () => {
  const signedOut = loadMwg({ fetch: blocksServer({ signedIn: () => false }).fetch });
  assert.equal(await signedOut.MWG.isBlocksSignedIn(), false);

  const broken = loadMwg({ fetch: async () => jsonResponse({}, 503) });
  await assert.rejects(broken.MWG.isBlocksSignedIn(), /HTTP 503/);
});

test("the FIT url carries the timezone offset of the ride day", () => {
  const { MWG } = loadMwg();
  const url = new URL(MWG.buildBlocksFitUrl({ id: "player", day: "2026-12-26" }));

  assert.equal(url.searchParams.get("activity"), "player");
  assert.equal(
    Number(url.searchParams.get("tzOffsetMin")),
    -new Date("2026-12-26T12:00:00").getTimezoneOffset()
  );
});

async function runBlocksSync({
  server,
  storage = {},
  uploadStatus = () => "uploaded",
  nameActivity = async () => 1
}) {
  const loaded = loadMwg({ fetch: server.fetch, storage: { syncStateVersion: 2, ...storage } });
  const { MWG, chrome, context } = loaded;
  const openedTabs = [];
  const closedTabs = [];
  const uploads = [];
  const named = [];
  const stravaRenames = [];
  let onMessage = null;

  chrome.scripting.executeScript = async ({ args: [url, activity] }) => {
    stravaRenames.push([url.split("/").pop(), activity.name]);
    return [{ result: { saved: true } }];
  };
  chrome.runtime.onMessage = { addListener: (fn) => { onMessage = fn; } };
  chrome.tabs.create = async (props) => { openedTabs.push(props.url); return { id: 7 }; };
  chrome.tabs.remove = async (id) => { closedTabs.push(id); };
  MWG.wait = async () => {};
  MWG.uploadOne = async (url, index, options) => {
    uploads.push({ url: new URL(url), options: withoutVmPrototypes(options) });
    const status = uploadStatus(new URL(url).searchParams.get("activity"));
    if (status === "failed") {
      throw new Error("Garmin upload failed");
    }
    return { status, detail: "HTTP 200", filename: options.filename, importResult: { for: options.filename } };
  };
  MWG.nameUploadedActivity = async (importResult, name) => {
    named.push([importResult.for, name]);
    return await nameActivity(name);
  };
  const fetchRidesUpTo = MWG.fetchNewBlocksRides;
  const todayWithinRideLookback = TODAY;
  MWG.fetchNewBlocksRides = (options) => fetchRidesUpTo({ ...options, today: todayWithinRideLookback });

  vm.runInContext(
    fs.readFileSync(path.join(EXTENSION_DIR, "background/service-worker.js"), "utf8"),
    context
  );
  onMessage({ type: "START_SYNC", source: "blocks" }, null, () => {});

  const state = chrome.storage.local.data;
  for (let i = 0; i < 200 && !["finished", "error"].includes(state.syncStatus); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return { state, uploads, named, stravaRenames, openedTabs, closedTabs };
}

test("a Blocks run marks only uploaded and duplicate rides as processed", async () => {
  const run = await runBlocksSync({
    server: blocksServer(),
    storage: { processedFitKeys: { "activity:1": true }, pendingActivityKeys: ["activity:2"] },
    uploadStatus: (id) => (id === "player" ? "duplicate" : "failed")
  });

  assert.equal(run.state.syncStatus, "finished");
  assert.deepEqual(withoutVmPrototypes(run.state.processedFitKeys), { "activity:1": true, "blocks:player": true });
  assert.deepEqual(withoutVmPrototypes(run.state.pendingActivityKeys), ["activity:2"], "MyWhoosh retry state is untouched");
  assert.equal(run.state.lastUploadSummary.duplicate, 1);
  assert.equal(run.state.lastUploadSummary.failed, 1);
  assert.deepEqual(run.uploads[0].options, { credentials: "include", filename: "blocks_player.fit" });
  assert.deepEqual(run.openedTabs, []);
  assert.deepEqual(run.named, [], "a duplicate keeps the name it already has in Garmin");
});

test("uploaded rides keep their Blocks names, and a failed rename does not fail the upload", async () => {
  const run = await runBlocksSync({
    server: blocksServer(),
    nameActivity: async (name) => {
      if (name === "Renamed by me") {
        throw new Error("Garmin rename failed: HTTP 500");
      }
      return 1;
    }
  });

  assert.deepEqual(run.named, [
    ["blocks_player.fit", "Порог 3×5 · via BLOCKS"],
    ["blocks_player2.fit", "Renamed by me"]
  ]);
  assert.deepEqual(withoutVmPrototypes(run.state.processedFitKeys), { "blocks:player": true, "blocks:player2": true });
  assert.equal(run.state.lastUploadSummary.uploaded, 2);
  assert.equal(run.state.lastUploadSummary.failed, 0);
  assert.match(run.state.syncStatusMessage, /not named in Garmin: 1/);
});

test("uploaded rides are named in Strava once they arrive, the rest is reported", async () => {
  let checks = 0;
  const run = await runBlocksSync({
    server: blocksServer({
      stravaPage: () => {
        checks += 1;
        const arrived = { id: 100, name: "Evening Ride", start_date_local_raw: Date.UTC(2026, 11, 26, 17, 22, 31) / 1000 };
        return jsonResponse({ models: checks > 2 ? [arrived] : [] });
      }
    })
  });

  assert.equal(run.state.syncStatus, "finished");
  assert.deepEqual(run.stravaRenames, [["100", "Порог 3×5 · via BLOCKS"]]);
  assert.equal(run.state.lastUploadSummary.uploaded, 2);
  assert.equal(run.state.lastUploadSummary.failed, 0);
  assert.match(run.state.syncStatusMessage, /not named in Strava: 1/);
  assert.deepEqual(withoutVmPrototypes(run.state.stravaNamingQueue).map((ride) => ride.id), ["player2"]);
});

test("a broken Strava does not fail the upload", async () => {
  const run = await runBlocksSync({
    server: blocksServer({ stravaPage: () => jsonResponse({}, 503) })
  });

  assert.equal(run.state.syncStatus, "finished");
  assert.equal(run.state.lastUploadSummary.failed, 0);
  assert.deepEqual(withoutVmPrototypes(run.state.processedFitKeys), { "blocks:player": true, "blocks:player2": true });
  assert.match(run.state.syncStatusMessage, /not named in Strava: 2/);
});

test("a signed-out Blocks run opens the login tab and resumes by itself", async () => {
  let checks = 0;
  const run = await runBlocksSync({
    server: blocksServer({ signedIn: () => (checks += 1) > 2 })
  });

  assert.equal(run.state.syncStatus, "finished");
  assert.deepEqual(run.openedTabs, ["https://blocks.zone/?signin=1"]);
  assert.deepEqual(run.closedTabs, [7]);
  assert.equal(run.state.lastUploadSummary.uploaded, 2);
});

test("the FIT download sends cookies at once and keeps the ASCII filename", async () => {
  const requests = [];
  const { MWG } = loadMwg({
    fetch: async (url, init) => {
      requests.push({ host: new URL(url).host, credentials: init.credentials });
      return fitResponse(401);
    }
  });

  await assert.rejects(
    MWG.uploadOne("https://blocks.zone/api/ride/fit?activity=a", 1, {
      credentials: "include",
      filename: "blocks_a.fit"
    }),
    /HTTP 401 @ blocks\.zone/
  );
  assert.deepEqual(requests, [{ host: "blocks.zone", credentials: "include" }], "no pointless second attempt");
});
