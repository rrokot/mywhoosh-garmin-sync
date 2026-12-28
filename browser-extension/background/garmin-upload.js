import { ensureGarminApiAuthorization } from "./garmin-session.js";
import { isGarminSignInUrl } from "./garmin-urls.js";
import { appendLog } from "./runtime.js";

export const GARMIN_CONNECTAPI_UPLOAD_URL = "https://connectapi.garmin.com/upload-service/upload";
const GARMIN_UPLOAD_STRATEGY = "connectapi/upload+oauth2-from-sso";

export function inferFilename(url, contentDisposition, index) {
  if (contentDisposition) {
    const utfMatch = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i);
    if (utfMatch?.[1]) {
      try {
        return decodeURIComponent(utfMatch[1]);
      } catch {
        return utfMatch[1];
      }
    }
    const plainMatch = contentDisposition.match(/filename="?([^"]+)"?/i);
    if (plainMatch?.[1]) {
      return plainMatch[1];
    }
  }

  try {
    const parsed = new URL(url);
    const name = parsed.pathname.split("/").pop();
    if (name) {
      return decodeURIComponent(name);
    }
  } catch {
  }

  return `mywhoosh_activity_${Date.now()}_${index}.fit`;
}

export function looksLikeDuplicate(status, bodyText) {
  const text = (bodyText || "").toLowerCase();
  return (
    status === 409 ||
    text.includes("duplicate") ||
    text.includes("already exists") ||
    text.includes("already uploaded")
  );
}

export function hasUploadFailures(bodyObj) {
  const failureLists = [bodyObj?.failures, bodyObj?.detailedImportResult?.failures];
  return bodyObj?.success === false || failureLists.some((failures) => Array.isArray(failures) && failures.length > 0);
}

async function uploadViaGarminConnectApi(filename, blob, authorization) {
  const formData = new FormData();
  formData.append("file", blob, filename);

  const response = await fetch(GARMIN_CONNECTAPI_UPLOAD_URL, {
    method: "POST",
    credentials: "include",
    headers: {
      Authorization: authorization
    },
    body: formData
  });

  const contentType = response.headers.get("content-type") || "";
  const bodyText = await response.text().catch(() => "");

  return {
    ok: true,
    response: {
      transport: "connectapi",
      requestUrl: GARMIN_CONNECTAPI_UPLOAD_URL,
      url: String(response.url || GARMIN_CONNECTAPI_UPLOAD_URL),
      status: Number(response.status || 0),
      contentType,
      bodyText
    }
  };
}

function downloadUrlWithoutCredentials(url) {
  const { host = "", pathname: path = "" } = URL.parse(url) ?? {};
  return { host, path };
}

async function downloadFit(url, index, { credentials = "omit", filename: knownFilename = "" } = {}) {
  const target = downloadUrlWithoutCredentials(url);
  await appendLog("info", "Downloading FIT file", {
    index,
    host: target.host,
    path: target.path
  });

  let response = await fetch(url, {
    method: "GET",
    credentials
  });

  const requiresSessionRetry =
    credentials === "omit" && (response.status === 401 || response.status === 403);
  if (requiresSessionRetry) {
    await appendLog("warn", "FIT download rejected without cookies, retrying with session", {
      index,
      host: target.host,
      status: response.status
    });
    response = await fetch(url, {
      method: "GET",
      credentials: "include"
    });
  }

  if (!response.ok) {
    throw new Error(`Download failed: HTTP ${response.status} @ ${target.host}`);
  }

  const filename =
    knownFilename || inferFilename(url, response.headers.get("content-disposition"), index);
  const blob = await response.blob();

  if (!filename.toLowerCase().endsWith(".fit")) {
    throw new Error(`Not a FIT file: ${filename}`);
  }

  return { filename, blob };
}

async function uploadToGarmin(filename, blob) {
  const totalAttempts = 2;
  await appendLog("info", "Garmin upload started", {
    filename,
    totalAttempts,
    strategies: [GARMIN_UPLOAD_STRATEGY]
  });

  let lastError = "Garmin upload failed";
  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    const forceRecapture = attempt > 1;
    const auth = await ensureGarminApiAuthorization(forceRecapture);
    const payload = await uploadViaGarminConnectApi(filename, blob, auth.authorization);

    if (!payload || !payload.ok) {
      lastError = `Garmin upload failed: ${payload?.error || "no API response"}`;
      continue;
    }

    const response = payload.response || {};
    const status = Number(response.status || 0);
    const endpoint = String(response.requestUrl || response.url || GARMIN_CONNECTAPI_UPLOAD_URL);
    const responseUrl = String(response.url || response.requestUrl || "");
    const contentType = String(response.contentType || "");
    const bodyText = String(response.bodyText || "");
    const detail = `HTTP ${status} @ ${endpoint}`;

    let bodyObj = null;
    try {
      bodyObj = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      bodyObj = null;
    }

    await appendLog("info", "Garmin upload attempt", {
      filename,
      attempt,
      totalAttempts,
      strategy: GARMIN_UPLOAD_STRATEGY,
      endpoint,
      status,
      responseUrl,
      contentType,
      authSource: auth.source,
      sample: bodyText.slice(0, 240)
    });

    if (isGarminSignInUrl(responseUrl)) {
      lastError = "Garmin upload failed: Garmin session is not authenticated";
      if (attempt < totalAttempts) {
        await appendLog("warn", "Garmin upload blocked by auth page, recapturing bearer", {
          filename,
          attempt,
          totalAttempts,
          responseUrl
        });
        continue;
      }
      throw new Error(lastError);
    }

    if (String(contentType || "").toLowerCase().includes("text/html")) {
      lastError = "Garmin upload failed: endpoint returned HTML instead of upload API response";
      if (attempt < totalAttempts) {
        await appendLog("warn", "Garmin upload returned HTML, recapturing bearer", {
          filename,
          attempt,
          totalAttempts,
          responseUrl
        });
        continue;
      }
      throw new Error(lastError);
    }

    const failureText = bodyObj ? JSON.stringify(bodyObj) : bodyText;
    if (looksLikeDuplicate(status, failureText)) {
      return { status: "duplicate", detail };
    }

    if (status === 401 || status === 403) {
      lastError = `Garmin upload failed: ${status} ${endpoint}`;
      if (attempt < totalAttempts) {
        await appendLog("warn", "Garmin API auth rejected, recapturing bearer", {
          filename,
          attempt,
          totalAttempts,
          status,
          endpoint
        });
        continue;
      }
    }

    if (status >= 200 && status < 300) {
      if (hasUploadFailures(bodyObj)) {
        if (looksLikeDuplicate(status, failureText)) {
          return { status: "duplicate", detail };
        }
        throw new Error(`Garmin upload failed: upload API returned failures (${detail})`);
      }
      return { status: "uploaded", detail, importResult: bodyObj?.detailedImportResult || null };
    }

    lastError = `Garmin upload failed: #${attempt}/${totalAttempts} ${status} ${endpoint}`;
    if (attempt < totalAttempts) {
      continue;
    }
  }

  await appendLog("error", "Garmin API upload failed", {
    filename,
    attempts: totalAttempts,
    chain: lastError
  });
  throw new Error(lastError);
}

export async function uploadOne(url, index, downloadOptions = {}) {
  const { filename, blob } = await downloadFit(url, index, downloadOptions);
  const uploadResult = await uploadToGarmin(filename, blob);
  return { filename, ...uploadResult };
}
