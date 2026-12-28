import { requestGarminApi } from "./garmin-session.js";
import { wait } from "./runtime.js";

const GARMIN_ACTIVITY_URL = "https://connectapi.garmin.com/activity-service/activity";
const GARMIN_IMPORT_POLL_DELAYS_MS = [1000, 2000, 3000, 5000, 8000];

function parseGarminImportTime(creationDate) {
  const [, day, time, unpaddedMilliseconds = "0"] =
    /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))? GMT$/.exec(String(creationDate || "")) || [];
  return day ? Date.parse(`${day}T${time}Z`) + Number(unpaddedMilliseconds) : null;
}

function buildGarminImportStatusUrl(importResult) {
  const importedAt = parseGarminImportTime(importResult?.creationDate);
  const uuid = String(importResult?.uploadUuid?.uuid || "").replaceAll("-", "");
  return importedAt && uuid ? `${GARMIN_ACTIVITY_URL}/status/${importedAt}/${uuid}` : null;
}

function importedActivityId(importResult) {
  return importResult?.successes?.[0]?.internalId || null;
}

async function waitForImportedActivityId(importResult) {
  const immediateId = importedActivityId(importResult);
  if (immediateId) {
    return immediateId;
  }

  const statusUrl = buildGarminImportStatusUrl(importResult);
  if (!statusUrl) {
    throw new Error("Garmin upload response has no import id");
  }

  for (const delay of GARMIN_IMPORT_POLL_DELAYS_MS) {
    await wait(delay);
    const response = await requestGarminApi(statusUrl);
    const stillImporting = response.status === 202 || response.status === 404;
    if (stillImporting) {
      continue;
    }
    if (!response.ok) {
      throw new Error(`Garmin import status failed: HTTP ${response.status}`);
    }

    const activityId = importedActivityId((await response.json())?.detailedImportResult);
    if (activityId) {
      return activityId;
    }
  }

  throw new Error("Garmin did not finish the import in time");
}

export async function nameUploadedActivity(importResult, name) {
  const activityId = await waitForImportedActivityId(importResult);
  const response = await requestGarminApi(`${GARMIN_ACTIVITY_URL}/${activityId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify({ activityId, activityName: name })
  });

  if (!response.ok) {
    throw new Error(`Garmin rename failed: HTTP ${response.status}`);
  }
  return activityId;
}
