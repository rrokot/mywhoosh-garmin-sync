(() => {
  const MWG = globalThis.MWG;
  const STRAVA_TRAINING_URL = "https://www.strava.com/athlete/training";
  const STRAVA_ACTIVITIES_URL = "https://www.strava.com/athlete/training_activities";
  const STRAVA_NAMING_QUEUE_STORAGE = "stravaNamingQueue";
  const STRAVA_SESSION_SEEN_STORAGE = "stravaSessionSeen";
  const DAY_MS = 24 * 60 * 60 * 1000;
  const STRAVA_NAMING_RETRY_PERIOD_MS = 7 * DAY_MS;
  const STRAVA_MAX_PAGES = 5;
  const { appendLog, chromeTabsCreate, chromeTabsRemove, waitForTabComplete } = MWG;

  function isWithinRetryPeriod(queuedRide) {
    return Date.now() - queuedRide.queuedAt < STRAVA_NAMING_RETRY_PERIOD_MS;
  }

  async function getStravaNamingQueue() {
    const data = await chrome.storage.local.get(STRAVA_NAMING_QUEUE_STORAGE);
    const queue = Array.isArray(data?.[STRAVA_NAMING_QUEUE_STORAGE]) ? data[STRAVA_NAMING_QUEUE_STORAGE] : [];
    return queue.filter(isWithinRetryPeriod);
  }

  async function setStravaNamingQueue(queue) {
    await chrome.storage.local.set({ [STRAVA_NAMING_QUEUE_STORAGE]: queue });
  }

  async function removeFromStravaNamingQueue(rideId) {
    const queue = await getStravaNamingQueue();
    await setStravaNamingQueue(queue.filter((queuedRide) => queuedRide.id !== rideId));
  }

  async function queueRideForStravaNaming({ id, name, startLocal }) {
    const trimmedName = String(name || "").trim();
    const localStartSeconds = Date.parse(startLocal) / 1000;
    if (!trimmedName || !Number.isFinite(localStartSeconds)) {
      await appendLog("warn", "Ride cannot be named in Strava", { id, name, startLocal });
      return;
    }

    await removeFromStravaNamingQueue(id);
    const queue = await getStravaNamingQueue();
    await setStravaNamingQueue([...queue, { id, name: trimmedName, localStartSeconds, queuedAt: Date.now() }]);
  }

  async function rememberStravaSession() {
    await chrome.storage.local.set({ [STRAVA_SESSION_SEEN_STORAGE]: true });
  }

  async function wasStravaSessionSeen() {
    const data = await chrome.storage.local.get(STRAVA_SESSION_SEEN_STORAGE);
    return data?.[STRAVA_SESSION_SEEN_STORAGE] === true;
  }

  async function isStravaUnusedInThisChrome(error) {
    const isSignedOut = error.httpStatus === 401 || error.httpStatus === 403;
    return isSignedOut && !(await wasStravaSessionSeen());
  }

  async function fetchStravaActivitiesNewestFirst(page) {
    const response = await fetch(`${STRAVA_ACTIVITIES_URL}?page=${page}`, {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" }
    });

    if (!response.ok) {
      const error = new Error(`Strava activity list failed: HTTP ${response.status}`);
      error.httpStatus = response.status;
      throw error;
    }

    const data = await response.json();
    return Array.isArray(data?.models) ? data.models : [];
  }

  async function fetchStravaActivitiesSince(oldestLocalStartSeconds) {
    const activities = [];

    for (let page = 1; page <= STRAVA_MAX_PAGES; page += 1) {
      const pageActivities = await fetchStravaActivitiesNewestFirst(page);
      activities.push(...pageActivities);

      const oldestOnPage = pageActivities.at(-1);
      if (!oldestOnPage || oldestOnPage.start_date_local_raw < oldestLocalStartSeconds) {
        break;
      }
    }

    return activities;
  }

  async function saveActivityFromStravaPage(saveUrl, activity) {
    const csrfToken = document.querySelector('meta[name="csrf-token"]')?.content || "";
    const editFormHtml = document.querySelector("#activity-template")?.innerHTML || "";
    const editForm = new DOMParser().parseFromString(editFormHtml, "text/html");
    const indoorCheckbox = editForm.querySelector('input[name="activity[trainer]"]');
    if (!indoorCheckbox) {
      return { error: "edit form not found" };
    }

    const tagCheckboxes = Array.from(editForm.querySelectorAll('input[name="activity[tags][]"][data-tag-id]'));
    const currentTags = tagCheckboxes
      .filter((checkbox) => activity.tags?.[checkbox.dataset.tagId] === true)
      .map((checkbox) => checkbox.value);
    const hiddenTagsInput = "";
    const hiddenIndoorInput = "0";
    const checkedIndoorInput = "1";
    const fieldsStravaClearsWhenMissing = {
      "activity[tags][]": [hiddenTagsInput, ...currentTags],
      "activity[trainer]": activity.trainer ? [hiddenIndoorInput, checkedIndoorInput] : hiddenIndoorInput
    };

    const response = await fetch(saveUrl, {
      method: "PUT",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest"
      },
      body: JSON.stringify({ ...activity, ...fieldsStravaClearsWhenMissing })
    });
    return response.ok ? { saved: true } : { error: `HTTP ${response.status}` };
  }

  async function renameStravaActivity(stravaTabId, activity, name) {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: stravaTabId },
      func: saveActivityFromStravaPage,
      args: [`${STRAVA_ACTIVITIES_URL}/${activity.id}`, { ...activity, name }]
    });
    if (!injection?.result?.saved) {
      throw new Error(`Strava rename failed: ${injection?.result?.error || "no response from the page"}`);
    }
  }

  async function withBackgroundStravaTab(useTab) {
    const tab = await chromeTabsCreate({ url: STRAVA_TRAINING_URL, active: false });
    try {
      await waitForTabComplete(tab.id);
      return await useTab(tab.id);
    } finally {
      await chromeTabsRemove(tab.id).catch(() => {});
    }
  }

  function matchRidesWithStravaCopies(rides, stravaActivities) {
    return rides
      .map((ride) => ({
        ride,
        copies: stravaActivities.filter((activity) => activity.start_date_local_raw === ride.localStartSeconds)
      }))
      .filter(({ copies }) => copies.length > 0);
  }

  function hasCopyWithRideName({ ride, copies }) {
    return copies.some((copy) => String(copy.name).startsWith(ride.name));
  }

  async function skipAlreadyNamedRides(matches) {
    for (const { ride } of matches) {
      await removeFromStravaNamingQueue(ride.id);
      await appendLog("info", "Strava activity already has the ride name", { id: ride.id, name: ride.name });
    }
  }

  async function renameStravaCopies(matches) {
    if (!matches.length) {
      return;
    }

    await withBackgroundStravaTab(async (stravaTabId) => {
      for (const { ride, copies: [stravaCopy] } of matches) {
        await renameStravaActivity(stravaTabId, stravaCopy, ride.name);
        await removeFromStravaNamingQueue(ride.id);
        await appendLog("info", "Strava activity named", {
          id: ride.id,
          stravaActivityId: stravaCopy.id,
          previousName: stravaCopy.name,
          name: ride.name
        });
      }
    });
  }

  async function nameQueuedRidesInStrava() {
    const queue = await getStravaNamingQueue();
    if (!queue.length) {
      return { stillUnnamed: 0 };
    }

    let stravaActivities = [];
    try {
      const oldestQueuedStart = Math.min(...queue.map((ride) => ride.localStartSeconds));
      stravaActivities = await fetchStravaActivitiesSince(oldestQueuedStart);
    } catch (error) {
      if (!(await isStravaUnusedInThisChrome(error))) {
        throw error;
      }
      await setStravaNamingQueue([]);
      await appendLog("info", "Strava is not used in this Chrome, naming skipped");
      return { stillUnnamed: 0 };
    }
    await rememberStravaSession();

    const matches = matchRidesWithStravaCopies(queue, stravaActivities);
    await skipAlreadyNamedRides(matches.filter(hasCopyWithRideName));
    await renameStravaCopies(matches.filter((match) => !hasCopyWithRideName(match)));

    return { stillUnnamed: (await getStravaNamingQueue()).length };
  }

  Object.assign(MWG, {
    STRAVA_ACTIVITIES_URL,
    STRAVA_TRAINING_URL,
    getStravaNamingQueue,
    nameQueuedRidesInStrava,
    queueRideForStravaNaming
  });
})();
