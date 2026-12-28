import CryptoJS from "../vendor/crypto-js.js";
import { appendLog } from "./runtime.js";

export const MYWHOOSH_ACTIVITIES_URL = "https://service14.mywhoosh.com/v2/rider/profile/activities";
export const MYWHOOSH_DOWNLOAD_URL = "https://service14.mywhoosh.com/v2/rider/profile/download-activity-file";
const MYWHOOSH_AES_KEY = "D9436E508087E863";
const MYWHOOSH_DEFAULT_TYPE = "";
const MYWHOOSH_DEFAULT_SORT = "DESC";
const MYWHOOSH_MAX_PAGES = 100;

export function fitKey(url) {
  try {
    const parsed = new URL(url);
    const path = decodeURIComponent(parsed.pathname || "").toLowerCase();
    if (path) {
      return path;
    }
  } catch {
  }

  const noQuery = String(url || "").split("?")[0].trim().toLowerCase();
  return noQuery || String(url || "").trim().toLowerCase();
}

export function activityKey(activity) {
  const id = String(
    activity?.activityFileId ?? activity?.fileId ?? activity?.activity_file_id ?? activity?.id ?? ""
  ).trim();
  if (id) {
    return `activity:${id}`;
  }

  const url = activity?.downloadUrl || activity?.url || "";
  return `url:${fitKey(url)}`;
}

export function normalizeActivitiesPayload(data) {
  if (Array.isArray(data)) {
    return { results: data, totalPages: 1 };
  }

  if (Array.isArray(data?.results)) {
    return { results: data.results, totalPages: Number(data.totalPages || data.lastPage || 1) || 1 };
  }

  if (Array.isArray(data?.data?.results)) {
    return {
      results: data.data.results,
      totalPages: Number(data.data.totalPages || data.data.lastPage || 1) || 1
    };
  }

  if (Array.isArray(data?.data)) {
    return { results: data.data, totalPages: Number(data.totalPages || data.lastPage || 1) || 1 };
  }

  return { results: [], totalPages: 1 };
}

export function resolveDownloadUrl(data) {
  if (typeof data === "string" && data.startsWith("http")) {
    return data;
  }

  const candidates = [
    data?.data,
    data?.url,
    data?.downloadUrl,
    data?.fileUrl,
    data?.data?.url,
    data?.data?.downloadUrl,
    data?.data?.fileUrl
  ];

  return candidates.find((candidate) => typeof candidate === "string" && candidate.startsWith("http")) ?? null;
}

export function extractFileId(activity) {
  const candidates = [
    activity?.activityFileId,
    activity?.fileId,
    activity?.activity_file_id,
    activity?.id
  ];

  return candidates.map((id) => String(id ?? "").trim()).find(Boolean) ?? null;
}

export function uniqueActivities(activities) {
  const activitiesByKey = new Map();

  for (const activity of activities || []) {
    const key = activityKey(activity);
    if (!activitiesByKey.has(key)) {
      activitiesByKey.set(key, activity);
    }
  }

  return [...activitiesByKey.values()];
}

function encryptMyWhooshPayload(payload) {
  return CryptoJS.AES.encrypt(JSON.stringify(payload), MYWHOOSH_AES_KEY).toString();
}

async function requestMyWhooshApi(url, token, payload) {
  const encryptedPayload = encryptMyWhooshPayload(payload);

  const response = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(encryptedPayload)
  });

  const rawText = await response.text();
  let data;

  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = rawText;
  }

  if (!response.ok) {
    const detail = typeof data === "string" ? data.slice(0, 200) : JSON.stringify(data).slice(0, 200);
    await appendLog("error", "MyWhoosh API error", {
      url,
      status: response.status,
      detail
    });
    const authLike =
      response.status === 401 ||
      response.status === 403 ||
      /unauthorized|forbidden|invalid token|token expired|jwt|not logged in/i.test(detail);
    const error = new Error(
      `MyWhoosh API failed: HTTP ${response.status}${detail ? ` (${detail})` : ""}`
    );
    error.mywhooshAuth = authLike;
    error.httpStatus = response.status;
    throw error;
  }

  return data;
}

async function fetchMyWhooshActivitiesPage(token, page) {
  const payload = {
    type: MYWHOOSH_DEFAULT_TYPE,
    page,
    sortDate: MYWHOOSH_DEFAULT_SORT
  };

  const data = await requestMyWhooshApi(MYWHOOSH_ACTIVITIES_URL, token, payload);
  const normalized = normalizeActivitiesPayload(data);
  await appendLog("info", "MyWhoosh activities page fetched", {
    page,
    fetched: normalized.results.length,
    totalPages: normalized.totalPages || 1
  });

  return normalized;
}

export async function fetchAllMyWhooshActivities(token, options = {}) {
  const isProcessed = typeof options.isProcessed === "function" ? options.isProcessed : null;
  const allowEarlyStop = Boolean(isProcessed) && options.allowEarlyStop !== false;
  const pendingKeysNotYetSeen = new Set(options.pendingKeys || []);
  const fetchedActivities = [];
  let page = 1;
  let totalPages = 1;
  let pagesRead = 0;
  let stoppedEarly = false;

  while (page <= totalPages && page <= MYWHOOSH_MAX_PAGES) {
    const normalized = await fetchMyWhooshActivitiesPage(token, page);
    fetchedActivities.push(...normalized.results);
    pagesRead += 1;
    totalPages = Math.max(totalPages, normalized.totalPages || 1);

    let pageContainsOnlyProcessedActivities = normalized.results.length > 0;
    for (const activity of normalized.results) {
      const key = activityKey(activity);
      pendingKeysNotYetSeen.delete(key);
      if (isProcessed && !isProcessed(key)) {
        pageContainsOnlyProcessedActivities = false;
      }
    }

    page += 1;
    if (page > totalPages || page > MYWHOOSH_MAX_PAGES) {
      break;
    }

    if (allowEarlyStop && pageContainsOnlyProcessedActivities && pendingKeysNotYetSeen.size === 0) {
      stoppedEarly = true;
      break;
    }
  }

  const completeScan = !stoppedEarly && pagesRead >= Math.min(totalPages, MYWHOOSH_MAX_PAGES);
  const deduplicatedActivities = uniqueActivities(fetchedActivities);
  await appendLog("info", "MyWhoosh activities fetch complete", {
    rawCount: fetchedActivities.length,
    uniqueCount: deduplicatedActivities.length,
    pagesRead,
    totalPages,
    stoppedEarly,
    completeScan
  });

  return {
    activities: deduplicatedActivities,
    pagesRead,
    totalPages,
    stoppedEarly,
    completeScan
  };
}

export async function fetchMyWhooshDownloadUrl(token, fileId) {
  const data = await requestMyWhooshApi(MYWHOOSH_DOWNLOAD_URL, token, { fileId });
  const url = resolveDownloadUrl(data);

  if (!url) {
    throw new Error(`Download URL not found for fileId ${fileId}`);
  }

  return url;
}
