import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, withoutVmPrototypes } from "./harness.js";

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

async function loadWithGarmin({ importStatuses = [], renameStatus = 204 } = {}) {
  const requests = [];
  const { extension } = await loadExtension({
    skipWaiting: true,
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
  extension.setGarminApiAuthorizationHeader("Bearer test");
  return { extension, requests };
}

test("an uploaded activity gets its name once Garmin finishes the import", async () => {
  const { extension, requests } = await loadWithGarmin({ importStatuses: [202, 404, 201] });

  const upload = await extension.uploadOne("https://files.test/a.fit", 1, { filename: "a.fit" });
  assert.equal(upload.status, "uploaded");
  await extension.nameUploadedActivity(upload.importResult, "Порог 250 Вт, 3×5");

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
  const { extension, requests } = await loadWithGarmin();

  await extension.nameUploadedActivity({ ...IMPORT, successes: [{ internalId: 7 }] }, "Ride");

  assert.deepEqual(requests.map((request) => request.url), [`${ACTIVITY_URL}/7`]);
});

test("a stuck import, a rejected status and a rejected rename are reported", async () => {
  await assert.rejects((await loadWithGarmin()).extension.nameUploadedActivity(withoutVmPrototypes(IMPORT), "Ride"), /in time/);
  await assert.rejects(
    (await loadWithGarmin({ importStatuses: [500] })).extension.nameUploadedActivity(withoutVmPrototypes(IMPORT), "Ride"),
    /import status failed: HTTP 500/
  );
  await assert.rejects(
    (await loadWithGarmin({ importStatuses: [201], renameStatus: 403 })).extension.nameUploadedActivity(withoutVmPrototypes(IMPORT), "Ride"),
    /rename failed: HTTP 403/
  );
  await assert.rejects((await loadWithGarmin()).extension.nameUploadedActivity(null, "Ride"), /no import id/);
});
