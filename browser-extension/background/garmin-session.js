import { fetchGarminOAuth1Token, fetchGarminOAuth2Token, resetGarminOauthCache } from "./garmin-oauth.js";
import {
  GARMIN_SSO_BASE_URL,
  GARMIN_SSO_EMBED_URL,
  GARMIN_SSO_SIGNIN_URL,
  isGarminSignInUrl,
  isGarminSsoEmbedTicketUrl
} from "./garmin-urls.js";
import { appendLog, errorText } from "./runtime.js";
import { signInThroughTab } from "./sign-in-tab.js";

const GARMIN_API_AUTH_MAX_AGE_MS = 15 * 60 * 1000;
const GARMIN_SSO_TICKET_MAX_AGE_MS = 2 * 60 * 1000;

const garminSession = {
  authorization: null,
  authorizationCapturedAt: 0,
  authorizationLoggedAt: 0,
  ssoTicket: null,
  ssoTicketCapturedAt: 0
};

export function resetGarminCaches() {
  Object.assign(garminSession, {
    authorization: null,
    authorizationCapturedAt: 0,
    authorizationLoggedAt: 0,
    ssoTicket: null,
    ssoTicketCapturedAt: 0
  });
  resetGarminOauthCache();
}

function isGarminBearer(value) {
  return /^Bearer\s+.+/i.test(String(value || "").trim());
}

function getFreshGarminSsoTicket() {
  const value = String(garminSession.ssoTicket || "").trim();
  if (!value) {
    return null;
  }
  if (Date.now() - garminSession.ssoTicketCapturedAt > GARMIN_SSO_TICKET_MAX_AGE_MS) {
    garminSession.ssoTicket = null;
    garminSession.ssoTicketCapturedAt = 0;
    return null;
  }
  return value;
}

function setGarminSsoTicket(ticket, source = "interactive-auth-tab", ticketUrl = "") {
  const normalized = String(ticket || "").trim();
  if (!normalized) {
    return;
  }

  garminSession.ssoTicket = normalized;
  garminSession.ssoTicketCapturedAt = Date.now();
  appendLog("info", "Captured Garmin SSO ticket", {
    source,
    ticketUrl,
    length: normalized.length
  }).catch(() => {});
}

function consumeFreshGarminSsoTicket() {
  const ticket = getFreshGarminSsoTicket();
  garminSession.ssoTicket = null;
  garminSession.ssoTicketCapturedAt = 0;
  return ticket;
}

function getFreshGarminApiAuthorization() {
  if (!isGarminBearer(garminSession.authorization)) {
    return null;
  }
  if (Date.now() - garminSession.authorizationCapturedAt > GARMIN_API_AUTH_MAX_AGE_MS) {
    return null;
  }
  return String(garminSession.authorization);
}

export function setGarminApiAuthorizationHeader(value, source = "oauth2") {
  const normalized = String(value || "").trim();
  if (!isGarminBearer(normalized)) {
    return;
  }

  const previous = String(garminSession.authorization || "");
  garminSession.authorization = normalized;
  garminSession.authorizationCapturedAt = Date.now();

  const shouldLog =
    previous !== normalized || Date.now() - garminSession.authorizationLoggedAt > 60 * 1000;
  if (shouldLog) {
    garminSession.authorizationLoggedAt = Date.now();
    appendLog("info", "Captured Garmin API bearer token", {
      source,
      length: normalized.length
    }).catch(() => {});
  }
}

export function parseHtmlTitle(text) {
  const match = String(text || "").match(/<title>([^<]*)<\/title>/i);
  return match?.[1] ? match[1].trim() : "";
}

function safeDecodeURIComponent(text) {
  try {
    return decodeURIComponent(String(text || ""));
  } catch {
    return String(text || "");
  }
}

export function extractGarminSsoTicket(responseUrl, bodyText) {
  const fromUrl = URL.parse(responseUrl)?.searchParams.get("ticket");
  if (fromUrl) {
    return fromUrl;
  }

  const body = String(bodyText || "");
  const specific = body.match(/embed\?ticket=([^"'&<\s]+)/i);
  if (specific?.[1]) {
    return safeDecodeURIComponent(String(specific[1]).replace(/&amp;/g, "&"));
  }

  const generic = body.match(/[?&]ticket=([^"'&<\s]+)/i);
  if (generic?.[1]) {
    return safeDecodeURIComponent(String(generic[1]).replace(/&amp;/g, "&"));
  }

  return null;
}

function buildGarminSsoEmbedParams() {
  return new URLSearchParams({
    id: "gauth-widget",
    embedWidget: "true",
    gauthHost: GARMIN_SSO_BASE_URL
  });
}

function buildGarminSsoSignInParams() {
  return new URLSearchParams({
    id: "gauth-widget",
    embedWidget: "true",
    gauthHost: GARMIN_SSO_EMBED_URL,
    service: GARMIN_SSO_EMBED_URL,
    source: GARMIN_SSO_EMBED_URL,
    redirectAfterAccountLoginUrl: GARMIN_SSO_EMBED_URL,
    redirectAfterAccountCreationUrl: GARMIN_SSO_EMBED_URL
  });
}

async function fetchGarminSsoTicketFromSession() {
  const embedUrl = `${GARMIN_SSO_EMBED_URL}?${buildGarminSsoEmbedParams().toString()}`;
  await fetch(embedUrl, {
    method: "GET",
    credentials: "include"
  });

  const signInUrl = `${GARMIN_SSO_SIGNIN_URL}?${buildGarminSsoSignInParams().toString()}`;
  const response = await fetch(signInUrl, {
    method: "GET",
    credentials: "include"
  });
  const bodyText = await response.text().catch(() => "");
  const title = parseHtmlTitle(bodyText);
  const ticket = extractGarminSsoTicket(response.url, bodyText);
  const loginLikePage =
    isGarminSignInUrl(response.url) &&
    (String(title || "").toLowerCase().includes("sign in") ||
      String(bodyText || "").toLowerCase().includes("name=\"username\""));

  await appendLog("info", "Garmin SSO ticket probe", {
    status: response.status,
    responseUrl: response.url,
    title,
    ticketFound: Boolean(ticket)
  });

  if (ticket) {
    return {
      ticket,
      status: response.status,
      responseUrl: response.url,
      title
    };
  }
  if (loginLikePage) {
    throw new Error("Garmin SSO session is not authenticated");
  }
  throw new Error("Garmin SSO ticket not found");
}

async function getGarminSsoAuthState(silent = false) {
  const cachedTicket = getFreshGarminSsoTicket();
  if (cachedTicket) {
    return {
      authenticated: true,
      ticket: cachedTicket,
      reason: "interactive-ticket-cache"
    };
  }

  try {
    const ticketProbe = await fetchGarminSsoTicketFromSession();
    return {
      authenticated: true,
      ticket: ticketProbe.ticket,
      responseUrl: ticketProbe.responseUrl,
      title: ticketProbe.title,
      reason: "sso-ticket-probe"
    };
  } catch (error) {
    const message = errorText(error);
    if (!silent) {
      await appendLog("warn", "Garmin SSO session is not authenticated", {
        error: message
      });
    }
    return {
      authenticated: false,
      error: message
    };
  }
}

function captureGarminSsoTicketFromTabUrl(url) {
  if (!isGarminSsoEmbedTicketUrl(url)) {
    return;
  }

  const ticket = extractGarminSsoTicket(url, "");
  if (ticket && ticket !== garminSession.ssoTicket) {
    setGarminSsoTicket(ticket, "interactive-auth-tab", url);
  }
}

function watchTabForGarminSsoTicket(tabId) {
  const onUpdated = (updatedTabId, changeInfo, tab) => {
    if (updatedTabId === tabId) {
      captureGarminSsoTicketFromTabUrl(changeInfo.url || tab?.url);
    }
  };

  chrome.tabs.onUpdated.addListener(onUpdated);
  return () => chrome.tabs.onUpdated.removeListener(onUpdated);
}

async function detectGarminSignIn(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  captureGarminSsoTicketFromTabUrl(tab?.url);
  const { authenticated } = await getGarminSsoAuthState(true);
  return authenticated;
}

export async function ensureGarminAuthenticatedInteractive() {
  const state = await getGarminSsoAuthState(true);
  if (state.authenticated) {
    await appendLog("info", "Garmin auth verified", {
      source: state.reason || "sso-ticket-probe"
    });
    return;
  }

  await signInThroughTab({
    service: "Garmin",
    url: `${GARMIN_SSO_SIGNIN_URL}?${buildGarminSsoSignInParams().toString()}`,
    watchTab: watchTabForGarminSsoTicket,
    detectSignIn: detectGarminSignIn
  });
}

export async function ensureGarminApiAuthorization(forceRecapture = false) {
  if (!forceRecapture) {
    const cached = getFreshGarminApiAuthorization();
    if (cached) {
      return {
        authorization: cached,
        source: "cache"
      };
    }
  }

  const tryIssueAuthorization = async (source) => {
    const cachedTicket = consumeFreshGarminSsoTicket();
    const ticketProbe = cachedTicket
      ? {
          ticket: cachedTicket,
          responseUrl: "interactive-auth-tab",
          title: "interactive-auth-tab"
        }
      : await fetchGarminSsoTicketFromSession();
    const oauth1Token = await fetchGarminOAuth1Token(ticketProbe.ticket);
    const oauth2Token = await fetchGarminOAuth2Token(oauth1Token);
    setGarminApiAuthorizationHeader(oauth2Token.authorization, "oauth2-exchange");
    await appendLog("info", "Garmin OAuth2 authorization issued", {
      source,
      ticketUrl: ticketProbe.responseUrl,
      expiresIn: oauth2Token.expiresIn || 0
    });
    return {
      authorization: oauth2Token.authorization,
      source
    };
  };

  try {
    return await tryIssueAuthorization("oauth2-from-sso-session");
  } catch (firstError) {
    await appendLog("warn", "Garmin OAuth2 issue from active session failed", {
      error: errorText(firstError)
    });

    const text = errorText(firstError).toLowerCase();
    const isAuthIssue =
      text.includes("not authenticated") ||
      text.includes("ticket not found") ||
      text.includes("signin");
    if (!isAuthIssue) {
      throw firstError;
    }

    await ensureGarminAuthenticatedInteractive();
    try {
      return await tryIssueAuthorization("oauth2-after-interactive-signin");
    } catch (secondError) {
      await appendLog("error", "Garmin OAuth2 issue failed after interactive sign-in", {
        error: errorText(secondError)
      });
      throw secondError;
    }
  }
}

export async function requestGarminApi(url, init = {}) {
  const { authorization } = await ensureGarminApiAuthorization();
  return await fetch(url, {
    credentials: "include",
    ...init,
    headers: { Accept: "application/json", ...init.headers, Authorization: authorization }
  });
}
