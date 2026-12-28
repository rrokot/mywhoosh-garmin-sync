import CryptoJS from "../vendor/crypto-js.js";
import { GARMIN_SSO_EMBED_URL } from "./garmin-urls.js";
import { appendLog, errorText } from "./runtime.js";

export const GARMIN_OAUTH_CONSUMER_URL = "https://thegarth.s3.amazonaws.com/oauth_consumer.json";
const GARMIN_OAUTH_USER_AGENT = "com.garmin.android.apps.connectmobile";
const GARMIN_OAUTH_CONSUMER_STORAGE = "garminOauthConsumer";
const GARMIN_OAUTH_CONSUMER_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

let cachedOauthConsumer = null;

export function resetGarminOauthCache() {
  cachedOauthConsumer = null;
}

export function encodeRfc3986(value) {
  return encodeURIComponent(String(value ?? "")).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function generateOauthNonce(bytesCount = 16) {
  return crypto.getRandomValues(new Uint8Array(bytesCount)).toHex();
}

export function buildGarminOAuth1AuthorizationHeader(config) {
  const {
    method,
    url,
    consumerKey,
    consumerSecret,
    token = "",
    tokenSecret = "",
    bodyParams = {}
  } = config || {};

  if (!method || !url || !consumerKey || !consumerSecret) {
    throw new Error("OAuth1 header config is incomplete");
  }

  const parsedUrl = new URL(url);
  const oauthParams = {
    oauth_consumer_key: String(consumerKey),
    oauth_nonce: String(config.nonce || generateOauthNonce()),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(config.timestamp || Math.floor(Date.now() / 1000)),
    oauth_version: "1.0"
  };
  if (token) {
    oauthParams.oauth_token = String(token);
  }

  const signaturePairs = [];
  parsedUrl.searchParams.forEach((value, key) => {
    signaturePairs.push([String(key), String(value)]);
  });
  Object.entries(bodyParams || {}).forEach(([key, value]) => {
    if (value === undefined || value === null || value === "") {
      return;
    }
    signaturePairs.push([String(key), String(value)]);
  });
  Object.entries(oauthParams).forEach(([key, value]) => {
    signaturePairs.push([String(key), String(value)]);
  });
  signaturePairs.sort((a, b) => {
    if (a[0] === b[0]) {
      return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
    }
    return a[0] < b[0] ? -1 : 1;
  });

  const normalizedParams = signaturePairs
    .map(([key, value]) => `${encodeRfc3986(key)}=${encodeRfc3986(value)}`)
    .join("&");
  const baseUrl = `${parsedUrl.protocol}//${parsedUrl.host}${parsedUrl.pathname}`;
  const baseString = [
    String(method).toUpperCase(),
    encodeRfc3986(baseUrl),
    encodeRfc3986(normalizedParams)
  ].join("&");
  const signingKey = `${encodeRfc3986(consumerSecret)}&${encodeRfc3986(tokenSecret || "")}`;
  const signature = CryptoJS.enc.Base64.stringify(CryptoJS.HmacSHA1(baseString, signingKey));

  const headerParams = {
    ...oauthParams,
    oauth_signature: signature
  };
  const header = `OAuth ${Object.entries(headerParams)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([key, value]) => `${encodeRfc3986(key)}="${encodeRfc3986(value)}"`)
    .join(", ")}`;
  return header;
}

function isValidOauthConsumer(value) {
  return Boolean(
    value &&
      typeof value.consumer_key === "string" &&
      value.consumer_key !== "" &&
      typeof value.consumer_secret === "string" &&
      value.consumer_secret !== ""
  );
}

async function readStoredGarminOauthConsumer() {
  try {
    const data = await chrome.storage.local.get(GARMIN_OAUTH_CONSUMER_STORAGE);
    const stored = data?.[GARMIN_OAUTH_CONSUMER_STORAGE];
    if (!isValidOauthConsumer(stored?.consumer)) {
      return null;
    }
    return {
      consumer: stored.consumer,
      fetchedAt: Number(stored.fetchedAt || 0)
    };
  } catch {
    return null;
  }
}

async function tryPersistGarminOauthConsumerFallback(consumer) {
  try {
    await chrome.storage.local.set({
      [GARMIN_OAUTH_CONSUMER_STORAGE]: {
        consumer,
        fetchedAt: Date.now()
      }
    });
  } catch {
  }
}

async function fetchGarminOauthConsumer() {
  const response = await fetch(GARMIN_OAUTH_CONSUMER_URL, {
    method: "GET",
    credentials: "omit"
  });
  const bodyText = await response.text().catch(() => "");
  if (!response.ok) {
    throw new Error(
      `Could not load Garmin OAuth consumer: HTTP ${response.status} (${bodyText.slice(0, 120)})`
    );
  }

  let parsed = null;
  try {
    parsed = bodyText ? JSON.parse(bodyText) : null;
  } catch {
    parsed = null;
  }
  if (!isValidOauthConsumer(parsed)) {
    throw new Error("Garmin OAuth consumer payload is invalid");
  }

  return parsed;
}

async function getGarminOauthConsumer() {
  if (isValidOauthConsumer(cachedOauthConsumer)) {
    return cachedOauthConsumer;
  }

  const stored = await readStoredGarminOauthConsumer();
  if (stored && Date.now() - stored.fetchedAt < GARMIN_OAUTH_CONSUMER_MAX_AGE_MS) {
    cachedOauthConsumer = stored.consumer;
    return stored.consumer;
  }

  try {
    const consumer = await fetchGarminOauthConsumer();
    cachedOauthConsumer = consumer;
    await tryPersistGarminOauthConsumerFallback(consumer);
    return consumer;
  } catch (error) {
    if (stored) {
      await appendLog("warn", "Using stored Garmin OAuth consumer after fetch failure", {
        error: errorText(error),
        cachedAgeMs: Date.now() - stored.fetchedAt
      });
      cachedOauthConsumer = stored.consumer;
      return stored.consumer;
    }
    throw error;
  }
}

export async function fetchGarminOAuth1Token(ticket) {
  const consumer = await getGarminOauthConsumer();
  const preauthUrl =
    "https://connectapi.garmin.com/oauth-service/oauth/preauthorized" +
    `?ticket=${encodeURIComponent(ticket)}` +
    `&login-url=${encodeURIComponent(GARMIN_SSO_EMBED_URL)}` +
    "&accepts-mfa-tokens=true";
  const authHeader = buildGarminOAuth1AuthorizationHeader({
    method: "GET",
    url: preauthUrl,
    consumerKey: consumer.consumer_key,
    consumerSecret: consumer.consumer_secret
  });

  const response = await fetch(preauthUrl, {
    method: "GET",
    credentials: "omit",
    headers: {
      Authorization: authHeader,
      "User-Agent": GARMIN_OAUTH_USER_AGENT
    }
  });
  const bodyText = await response.text().catch(() => "");
  if (!response.ok) {
    throw new Error(
      `Garmin OAuth1 preauthorized failed: HTTP ${response.status} (${bodyText.slice(0, 180)})`
    );
  }

  const params = new URLSearchParams(bodyText);
  const oauthToken = params.get("oauth_token");
  const oauthTokenSecret = params.get("oauth_token_secret");
  const mfaToken = params.get("mfa_token");
  if (!oauthToken || !oauthTokenSecret) {
    throw new Error("Garmin OAuth1 token payload is missing token fields");
  }

  return {
    oauth_token: oauthToken,
    oauth_token_secret: oauthTokenSecret,
    mfa_token: mfaToken || ""
  };
}

export async function fetchGarminOAuth2Token(oauth1Token) {
  const consumer = await getGarminOauthConsumer();
  const exchangeUrl = "https://connectapi.garmin.com/oauth-service/oauth/exchange/user/2.0";
  const bodyParams = {};
  if (oauth1Token?.mfa_token) {
    bodyParams.mfa_token = String(oauth1Token.mfa_token);
  }
  const bodyString = new URLSearchParams(bodyParams).toString();
  const authHeader = buildGarminOAuth1AuthorizationHeader({
    method: "POST",
    url: exchangeUrl,
    consumerKey: consumer.consumer_key,
    consumerSecret: consumer.consumer_secret,
    token: oauth1Token?.oauth_token || "",
    tokenSecret: oauth1Token?.oauth_token_secret || "",
    bodyParams
  });

  const response = await fetch(exchangeUrl, {
    method: "POST",
    credentials: "omit",
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": GARMIN_OAUTH_USER_AGENT
    },
    body: bodyString
  });
  const bodyText = await response.text().catch(() => "");
  if (!response.ok) {
    throw new Error(
      `Garmin OAuth2 exchange failed: HTTP ${response.status} (${bodyText.slice(0, 180)})`
    );
  }

  let token = null;
  try {
    token = bodyText ? JSON.parse(bodyText) : null;
  } catch {
    token = null;
  }
  if (!token || typeof token.access_token !== "string") {
    throw new Error("Garmin OAuth2 exchange returned invalid JSON token");
  }

  const tokenTypeRaw = String(token.token_type || "Bearer").trim();
  const tokenType =
    tokenTypeRaw.length > 0
      ? `${tokenTypeRaw.slice(0, 1).toUpperCase()}${tokenTypeRaw.slice(1)}`
      : "Bearer";
  const authorization = `${tokenType} ${token.access_token}`;

  return {
    authorization,
    expiresIn: Number(token.expires_in || 0),
    tokenType,
    token
  };
}
