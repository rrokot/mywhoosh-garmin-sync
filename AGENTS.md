# AGENTS.md

Chrome extension that uploads MyWhoosh and Blocks (blocks.zone) rides to Garmin Connect. Code: `browser-extension/`. Tests: `tests/`.

## Rules

- Write self-documenting code: descriptive names and small functions, no comments.
- Background code is ES modules in `browser-extension/background/`, entry `service-worker.js`: import what you use, export only what other modules or tests need. Sign-in tabs go through `signInThroughTab`.
- Upload to Garmin through `connectapi`; process only activities not already marked as processed.
- Mark an activity processed only after `uploaded` or `duplicate`, and persist `processedFitKeys` after each activity.
- After `uploaded`, copy the source name to the Garmin activity; a failed rename never fails the upload. Leave names of `duplicate` activities alone.
- Garmin does not pass names on to Strava. Queue each uploaded Blocks ride in `stravaNamingQueue` and rename its Strava copy, matched by local start time, from a background strava.com tab. Send tags and `activity[trainer]` as the site's edit form does, or Strava clears them. Never fail the upload or ask for a Strava login because of it.
- Reuse stored `mywhooshAuth` and the current Chrome Garmin and Blocks sessions. When login is needed, open the relevant tab and resume automatically.
- From Blocks, upload only rides from its own player (`sendable: true`); its other activities come from Garmin, Strava or MyWhoosh.
- Keep flat `MWGLOG` entries in `chrome.storage.local.syncLogLines`. Debounce writes; flush errors immediately.
- Restrict `host_permissions` to required hosts. Never use `<all_urls>`.
- Collect input in the popup or login tab; do not use page `prompt()`.
- Keep the popup minimal: MyWhoosh → Garmin and Blocks → Garmin buttons, Uploaded count, date. Logs and cache clearing belong in a collapsed, arrow-only block.

## Validation

Run `npm run verify` before finishing (Node 26+); GitHub Actions runs it on every push. Bump `browser-extension/manifest.json` when extension behavior changes.

For runtime checks, reload in `chrome://extensions`, start an upload and complete any requested login. Read diagnostics with `tools/tail_extension_logs.ps1` (`-ErrorsOnly` filters errors).
