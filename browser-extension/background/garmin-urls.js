export const GARMIN_SSO_BASE_URL = "https://sso.garmin.com/sso";
export const GARMIN_SSO_EMBED_URL = `${GARMIN_SSO_BASE_URL}/embed`;
export const GARMIN_SSO_SIGNIN_URL = `${GARMIN_SSO_BASE_URL}/signin`;

export function isGarminSignInUrl(url) {
  const text = String(url || "").toLowerCase();
  return text.includes("/signin") || text.includes("sso.garmin.com/portal/sso");
}

export function isGarminSsoEmbedTicketUrl(url) {
  const text = String(url || "").toLowerCase();
  return text.includes("sso.garmin.com/sso/embed") && text.includes("ticket=");
}
