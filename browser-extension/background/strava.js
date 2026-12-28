(() => {
  const MWG = globalThis.MWG;
  const STRAVA_TRAINING_URL = "https://www.strava.com/athlete/training";
  const STRAVA_ACTIVITIES_URL = "https://www.strava.com/athlete/training_activities";
  const STRAVA_NAMING_QUEUE_STORAGE = "stravaNamingQueue";
  const STRAVA_SESSION_SEEN_STORAGE = "stravaSessionSeen";
  const STRAVA_NAMING_QUEUE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  const STRAVA_MAX_PAGES = 5;
  const { appendLog, chromeTabsCreate, chromeTabsRemove, waitForTabComplete } = MWG;

  async function getStravaNamingQueue() {
    const data = await chrome.storage.local.get(STRAVA_NAMING_QUEUE_STORAGE);
    const queue = Array.isArray(data?.[STRAVA_NAMING_QUEUE_STORAGE]) ? data[STRAVA_NAMING_QUEUE_STORAGE] : [];
    return queue.filter((ride) => Date.now() - ride.queuedAt < STRAVA_NAMING_QUEUE_MAX_AGE_MS);
  }

  async function setStravaNamingQueue(queue) {
    await chrome.storage.local.set({ [STRAVA_NAMING_QUEUE_STORAGE]: queue });
  }

  async function queueStravaName(ride) {
    const name = String(ride?.name || "").trim();
    const localStart = Date.parse(ride?.startLocal) / 1000;
    if (!name || !Number.isFinite(localStart)) {
      await appendLog("warn", "Ride cannot be named in Strava", { id: ride?.id, name, startLocal: ride?.startLocal });
      return;
    }

    const others = (await getStravaNamingQueue()).filter((queued) => queued.id !== ride.id);
    await setStravaNamingQueue([...others, { id: ride.id, name, localStart, queuedAt: Date.now() }]);
  }

  async function fetchStravaActivitiesPage(page) {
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

  async function fetchStravaActivitiesSince(oldestLocalStart) {
    const activities = [];

    for (let page = 1; page <= STRAVA_MAX_PAGES; page += 1) {
      const newestFirst = await fetchStravaActivitiesPage(page);
      activities.push(...newestFirst);
      if (!newestFirst.length || newestFirst.at(-1).start_date_local_raw < oldestLocalStart) {
        break;
      }
    }

    return activities;
  }

  async function wasStravaSessionSeen() {
    const data = await chrome.storage.local.get(STRAVA_SESSION_SEEN_STORAGE);
    return data?.[STRAVA_SESSION_SEEN_STORAGE] === true;
  }

  async function saveActivityFromStravaPage(url, activity) {
    const formHtml = document.querySelector("#activity-template")?.innerHTML || "";
    const editForm = new DOMParser().parseFromString(formHtml, "text/html");
    if (!editForm.querySelector('input[name="activity[trainer]"]')) {
      return { error: "edit form not found" };
    }

    const checkedTags = Array.from(editForm.querySelectorAll('input[name="activity[tags][]"][data-tag-id]'))
      .filter((input) => activity.tags?.[input.dataset.tagId] === true)
      .map((input) => input.value);
    const editedActivity = {
      ...activity,
      "activity[tags][]": ["", ...checkedTags],
      "activity[trainer]": activity.trainer ? ["0", "1"] : "0"
    };

    const response = await fetch(url, {
      method: "PUT",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || "",
        "X-Requested-With": "XMLHttpRequest"
      },
      body: JSON.stringify(editedActivity)
    });
    return response.ok ? { saved: true } : { error: `HTTP ${response.status}` };
  }

  async function renameStravaActivity(tabId, activity, name) {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: saveActivityFromStravaPage,
      args: [`${STRAVA_ACTIVITIES_URL}/${activity.id}`, { ...activity, name }]
    });
    if (!injection?.result?.saved) {
      throw new Error(`Strava rename failed: ${injection?.result?.error || "no response from the page"}`);
    }
  }

  async function withStravaTab(useTab) {
    const tab = await chromeTabsCreate({ url: STRAVA_TRAINING_URL, active: false });
    try {
      await waitForTabComplete(tab.id);
      return await useTab(tab.id);
    } finally {
      await chromeTabsRemove(tab.id).catch(() => {});
    }
  }

  async function nameQueuedRidesInStrava() {
    let queue = await getStravaNamingQueue();
    if (!queue.length) {
      return 0;
    }

    let activities = [];
    try {
      activities = await fetchStravaActivitiesSince(Math.min(...queue.map((ride) => ride.localStart)));
    } catch (error) {
      const signedOut = error.httpStatus === 401 || error.httpStatus === 403;
      if (signedOut && !(await wasStravaSessionSeen())) {
        await setStravaNamingQueue([]);
        await appendLog("info", "Strava is not used in this Chrome, naming skipped");
        return 0;
      }
      throw error;
    }
    await chrome.storage.local.set({ [STRAVA_SESSION_SEEN_STORAGE]: true });

    const copiesOf = (ride) => activities.filter((activity) => activity.start_date_local_raw === ride.localStart);
    const hasSourceName = (ride) => copiesOf(ride).some((copy) => String(copy.name).startsWith(ride.name));
    const dequeue = async (finishedRide) => {
      queue = queue.filter((ride) => ride !== finishedRide);
      await setStravaNamingQueue(queue);
    };

    for (const ride of queue.filter(hasSourceName)) {
      await dequeue(ride);
      await appendLog("info", "Strava activity already has the ride name", { id: ride.id, name: ride.name });
    }

    const arrived = queue.filter((ride) => copiesOf(ride).length > 0);
    if (arrived.length) {
      await withStravaTab(async (tabId) => {
        for (const ride of arrived) {
          const [activity] = copiesOf(ride);
          await renameStravaActivity(tabId, activity, ride.name);
          await dequeue(ride);
          await appendLog("info", "Strava activity named", {
            id: ride.id,
            stravaActivityId: activity.id,
            previousName: activity.name,
            name: ride.name
          });
        }
      });
    }

    return queue.length;
  }

  Object.assign(MWG, {
    STRAVA_ACTIVITIES_URL,
    STRAVA_TRAINING_URL,
    getStravaNamingQueue,
    nameQueuedRidesInStrava,
    queueStravaName
  });
})();
