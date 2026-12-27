# MyWhoosh and Blocks to Garmin Connect sync

Chrome extension that uploads new MyWhoosh and [Blocks](https://blocks.zone) workouts to Garmin Connect.

![MyWhoosh to Garmin popup](docs/popup.png)

## Install

1. Download or clone this repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select `browser-extension/`.

## Use

Click the extension icon, then **MyWhoosh → Garmin** or **Blocks → Garmin**. If a sign-in tab opens, complete login; the upload continues automatically.

**Uploaded** shows how many workouts were uploaded in the last run. Previously processed workouts are skipped.

Garmin does not take the workout name from an uploaded file, so each new activity is renamed to match its source. If that fails, the workout stays uploaded and the final notification says **not named in Garmin**.

From Blocks, only rides done in its trainer player during the last 30 days are uploaded. Activities Blocks imported from Garmin, Strava or MyWhoosh are ignored.

Expand the arrow below the result for **Copy logs** and **Clear Cache**. Clearing the cache resets saved sign-in, processing history and logs; click again to confirm.
