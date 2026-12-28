"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadMwg, withoutVmPrototypes } = require("./harness");

const ACTIVITY_URL = "https://connectapi.garmin.com/activity-service/activity";
const IMPORT = {
  uploadId: 100000000001,
  uploadUuid: { uuid: "00000000-1111-2222-3333-444444444444" },
  creationDate: "2026-12-27 15:10:17.10 GMT",
  successes: [],
  failures: []
};
const STATUS_URL = `${ACTIVITY_URL}/status/${Date.UTC(2026, 11, 27, 15, 10, 17, 10)}/00000000111122223333444444444444`;

function response(status, body = null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url: "",
    headers: { get: (name) => (name === "content-type" ? "application/json" : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
    blob: async () => new Blob(["fit"])
  };
}

function loadWithGarmin({ importStatuses = [], renameStatus = 204 } = {}) {
  const requests = [];
  const loaded = loadMwg({
    fetch: async (url, init = {}) => {
      requests.push({ url, method: init.method || "GET", headers: init.headers, body: init.body });
      if (url.startsWith("https://files.test/")) {
        return response(200);
      }
      if (url.endsWith("/upload-service/upload")) {
        return response(202, { detailedImportResult: IMPORT });
      }
      if (init.method === "PUT") {
        return response(renameStatus);
      }
      const status = importStatuses.shift() ?? 202;
      return response(status, {
        detailedImportResult: { ...IMPORT, successes: status === 201 ? [{ internalId: 42 }] : [] }
      });
    }
  });
  loaded.context.setTimeout = (fn) => setTimeout(fn, 0);
  loaded.MWG.garminState.garminApiAuthHeaderCache = "Bearer test";
  loaded.MWG.garminState.garminApiAuthHeaderCapturedAt = Date.now();
  return { MWG: loaded.MWG, requests };
}

test("an uploaded activity gets its name once Garmin finishes the import", async () => {
  const { MWG, requests } = loadWithGarmin({ importStatuses: [202, 404, 201] });

  const upload = await MWG.uploadOne("https://files.test/a.fit", 1, { filename: "a.fit" });
  assert.equal(upload.status, "uploaded");
  await MWG.nameUploadedActivity(upload.importResult, "Порог 250 Вт, 3×5");

  const afterUpload = requests.slice(2);
  assert.deepEqual(
    afterUpload.map((request) => `${request.method} ${request.url}`),
    [`GET ${STATUS_URL}`, `GET ${STATUS_URL}`, `GET ${STATUS_URL}`, `PUT ${ACTIVITY_URL}/42`]
  );
  assert.ok(afterUpload.every((request) => request.headers.Authorization === "Bearer test"));
  assert.deepEqual(JSON.parse(afterUpload.at(-1).body), {
    activityId: 42,
    activityName: "Порог 250 Вт, 3×5"
  });
});

test("an activity id in the upload response is used without polling", async () => {
  const { MWG, requests } = loadWithGarmin();

  await MWG.nameUploadedActivity({ ...IMPORT, successes: [{ internalId: 7 }] }, "Ride");

  assert.deepEqual(requests.map((request) => request.url), [`${ACTIVITY_URL}/7`]);
});

test("a stuck import, a rejected status and a rejected rename are reported", async () => {
  await assert.rejects(loadWithGarmin().MWG.nameUploadedActivity(withoutVmPrototypes(IMPORT), "Ride"), /in time/);
  await assert.rejects(
    loadWithGarmin({ importStatuses: [500] }).MWG.nameUploadedActivity(withoutVmPrototypes(IMPORT), "Ride"),
    /import status failed: HTTP 500/
  );
  await assert.rejects(
    loadWithGarmin({ importStatuses: [201], renameStatus: 403 }).MWG.nameUploadedActivity(withoutVmPrototypes(IMPORT), "Ride"),
    /rename failed: HTTP 403/
  );
  await assert.rejects(loadWithGarmin().MWG.nameUploadedActivity(null, "Ride"), /no import id/);
});
