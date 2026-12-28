import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadExtension, EXTENSION_DIR } from "./harness.js";

const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, "manifest.json"), "utf8"));

test("the service worker loads as a module and registers one message listener", async () => {
  assert.equal(manifest.background.type, "module");
  assert.ok(fs.existsSync(path.join(EXTENSION_DIR, manifest.background.service_worker)));

  const { chrome, startServiceWorker } = await loadExtension();
  await startServiceWorker();
  assert.equal(chrome.messageListeners.length, 1);
});

test("the manifest matches the hosts the code talks to", async () => {
  const { extension } = await loadExtension();

  assert.ok(!manifest.host_permissions.includes("<all_urls>"), "no blanket host permission");

  const patterns = manifest.host_permissions.map((pattern) => {
    const host = new URL(pattern.replace("*.", "wildcard.")).host;
    return host.startsWith("wildcard.") ? host.slice("wildcard.".length) : host;
  });
  const covered = (url) => {
    const host = new URL(url).host;
    return patterns.some((pattern) => host === pattern || host.endsWith(`.${pattern}`));
  };

  for (const url of [
    extension.MYWHOOSH_ACTIVITIES_URL,
    extension.MYWHOOSH_DOWNLOAD_URL,
    extension.MYWHOOSH_APP_ENTRY_URL,
    extension.BLOCKS_APP_ENTRY_URL,
    extension.BLOCKS_IDENTITY_URL,
    extension.BLOCKS_ACTIVITIES_URL,
    extension.BLOCKS_FIT_URL,
    extension.STRAVA_ACTIVITIES_URL,
    extension.STRAVA_TRAINING_URL,
    extension.GARMIN_CONNECTAPI_UPLOAD_URL,
    extension.GARMIN_SSO_SIGNIN_URL,
    extension.GARMIN_OAUTH_CONSUMER_URL
  ]) {
    assert.ok(covered(url), `${url} is not covered by host_permissions`);
  }

  const presignedFitUrl = "https://mywhooshprod.s3.eu-west-1.amazonaws.com/ride/x.fit";
  assert.ok(
    covered(presignedFitUrl),
    "FIT download bucket is not covered by host_permissions"
  );
});
