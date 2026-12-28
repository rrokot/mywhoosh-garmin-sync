import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "./harness.js";

const PREVIOUS_TAB_ID = 3;
const SIGN_IN_TAB_ID = 7;
const EMBED_TICKET_URL = "https://sso.garmin.com/sso/embed?ticket=ST-from-tab";

async function loadWithSignInTab({ fetch, isTabOpen = () => true, tabUrl = () => "https://service.test/" } = {}) {
  const loaded = await loadExtension({ fetch, skipWaiting: true });
  const tabActions = [];
  Object.assign(loaded.chrome.tabs, {
    query: async () => [{ id: PREVIOUS_TAB_ID }],
    create: async ({ url }) => {
      tabActions.push(`open ${new URL(url).host}`);
      return { id: SIGN_IN_TAB_ID };
    },
    get: async (id) => {
      if (!isTabOpen()) {
        throw new Error(`No tab with id: ${id}.`);
      }
      return { id, status: "complete", url: tabUrl() };
    },
    remove: async (id) => { tabActions.push(`close ${id}`); },
    update: async (id) => { tabActions.push(`activate ${id}`); }
  });
  return { ...loaded, tabActions };
}

test("a detected sign-in closes the tab, returns to the previous one and keeps the progress counters", async () => {
  const { extension, chrome, tabActions } = await loadWithSignInTab();
  await chrome.storage.local.set({ syncProgress: { phase: "uploading", current: 2, total: 5 } });
  const phases = [];
  let checks = 0;

  const signIn = await extension.signInThroughTab({
    service: "Garmin",
    url: "https://service.test/",
    detectSignIn: async (tabId) => {
      assert.equal(tabId, SIGN_IN_TAB_ID);
      phases.push(chrome.storage.local.data.syncProgress.phase);
      checks += 1;
      return checks === 3 ? { token: "t" } : null;
    }
  });

  assert.deepEqual(signIn, { token: "t" });
  assert.deepEqual(tabActions, ["open service.test", `close ${SIGN_IN_TAB_ID}`, `activate ${PREVIOUS_TAB_ID}`]);
  assert.deepEqual(new Set(phases), new Set(["waiting_garmin_login"]));
  assert.deepEqual({ ...chrome.storage.local.data.syncProgress }, {
    phase: "resuming_after_garmin_login",
    current: 2,
    total: 5
  });
});

test("closing the tab stops the wait, unless the sign-in had already happened", async () => {
  let isOpen = true;
  let stoppedWatching = 0;
  const { extension } = await loadWithSignInTab({ isTabOpen: () => isOpen });
  const signInWith = (detectSignIn) => {
    isOpen = true;
    return extension.signInThroughTab({
      service: "Blocks",
      url: "https://service.test/",
      detectSignIn: async () => {
        const result = await detectSignIn();
        isOpen = false;
        return result;
      },
      watchTab: () => () => { stoppedWatching += 1; }
    });
  };

  await assert.rejects(signInWith(async () => false), /Blocks sign-in tab was closed before login/);
  assert.equal(await signInWith(async () => !isOpen), true);
  assert.equal(stoppedWatching, 2);
});

test("the Garmin ticket from the sign-in tab is spent on the upload authorization", async () => {
  const requests = [];
  let signedIn = false;
  const { extension, tabActions } = await loadWithSignInTab({
    tabUrl: () => {
      signedIn = true;
      return EMBED_TICKET_URL;
    },
    fetch: async (url) => {
      requests.push(new URL(url));
      if (url.includes("/sso/")) {
        assert.equal(signedIn && requests.some(({ pathname }) => pathname.includes("preauthorized")), false);
        return Response.json({}, { status: 200 });
      }
      if (url === extension.GARMIN_OAUTH_CONSUMER_URL) {
        return Response.json({ consumer_key: "key", consumer_secret: "secret" });
      }
      if (url.includes("/preauthorized")) {
        return new Response("oauth_token=token&oauth_token_secret=token-secret");
      }
      return Response.json({ access_token: "access", token_type: "Bearer", expires_in: 3600 });
    }
  });

  const { authorization } = await extension.ensureGarminApiAuthorization();

  assert.equal(authorization, "Bearer access");
  const preauthorized = requests.filter(({ pathname }) => pathname.endsWith("/preauthorized"));
  assert.deepEqual(preauthorized.map(({ searchParams }) => searchParams.get("ticket")), ["ST-from-tab"]);
  assert.deepEqual(tabActions, ["open sso.garmin.com", `close ${SIGN_IN_TAB_ID}`, `activate ${PREVIOUS_TAB_ID}`]);

  const requestsSoFar = requests.length;
  assert.equal((await extension.ensureGarminApiAuthorization()).authorization, "Bearer access");
  assert.equal(requests.length, requestsSoFar, "the second activity reuses the cached authorization");
});
