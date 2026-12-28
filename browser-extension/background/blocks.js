(() => {
  const MWG = globalThis.MWG;
  const BLOCKS_APP_ENTRY_URL = "https://blocks.zone/?signin=1";
  const BLOCKS_IDENTITY_URL = "https://blocks.zone/api/account/identity";
  const BLOCKS_ACTIVITIES_URL = "https://blocks.zone/api/activities";
  const BLOCKS_FIT_URL = "https://blocks.zone/api/ride/fit";
  const BLOCKS_LOOKBACK_DAYS = 30;
  const BLOCKS_PARALLEL_LOOKUPS = 4;
  const { appendLog } = MWG;

  function blocksActivityKey(ride) {
    return `blocks:${ride.id}`;
  }

  function localDay(date) {
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${date.getFullYear()}-${month}-${day}`;
  }

  function buildBlocksFitUrl(ride) {
    const tzOffsetMin = -new Date(`${ride.day}T12:00:00`).getTimezoneOffset();
    const params = new URLSearchParams({ activity: ride.id, tzOffsetMin: String(tzOffsetMin) });
    return `${BLOCKS_FIT_URL}?${params.toString()}`;
  }

  async function requestBlocksApi(url) {
    const response = await fetch(url, {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json" }
    });

    if (!response.ok) {
      const error = new Error(`Blocks API failed: HTTP ${response.status} @ ${new URL(url).pathname}`);
      error.httpStatus = response.status;
      throw error;
    }

    return await response.json();
  }

  async function isBlocksSignedIn() {
    try {
      await requestBlocksApi(BLOCKS_IDENTITY_URL);
      return true;
    } catch (error) {
      if (error.httpStatus === 401 || error.httpStatus === 403) {
        return false;
      }
      throw error;
    }
  }

  function flattenBlocksActivities(data) {
    return Object.entries(data?.activities || {}).flatMap(([day, activities]) =>
      (Array.isArray(activities) ? activities : [])
        .filter((activity) => activity?.id)
        .map((activity) => ({
          id: String(activity.id),
          day,
          name: activity.title || activity.name || "",
          startLocal: activity.startLocal || ""
        }))
    );
  }

  async function wasRiddenInBlocksPlayer(activity) {
    try {
      const data = await requestBlocksApi(`${BLOCKS_ACTIVITIES_URL}/${encodeURIComponent(activity.id)}`);
      return data?.activity?.sendable === true;
    } catch (error) {
      if (error.httpStatus === 404) {
        return false;
      }
      throw error;
    }
  }

  async function fetchNewBlocksRides(options = {}) {
    const isProcessed = typeof options.isProcessed === "function" ? options.isProcessed : () => false;
    const today = options.today || new Date();
    const oldest = new Date(today.getFullYear(), today.getMonth(), today.getDate() - BLOCKS_LOOKBACK_DAYS);
    const params = new URLSearchParams({ from: localDay(oldest), to: localDay(today) });
    const data = await requestBlocksApi(`${BLOCKS_ACTIVITIES_URL}?${params.toString()}`);
    const activities = flattenBlocksActivities(data);
    const candidates = activities.filter((activity) => !isProcessed(blocksActivityKey(activity)));
    const rides = [];

    for (let start = 0; start < candidates.length; start += BLOCKS_PARALLEL_LOOKUPS) {
      const batch = candidates.slice(start, start + BLOCKS_PARALLEL_LOOKUPS);
      const riddenInPlayer = await Promise.all(batch.map(wasRiddenInBlocksPlayer));
      rides.push(...batch.filter((_, index) => riddenInPlayer[index]));
    }

    const alreadyProcessed = activities.length - candidates.length;
    await appendLog("info", "Blocks activities fetch complete", {
      from: params.get("from"),
      to: params.get("to"),
      listed: activities.length,
      alreadyProcessed,
      newRides: rides.length
    });

    return { rides, alreadyProcessed };
  }

  Object.assign(MWG, {
    BLOCKS_ACTIVITIES_URL,
    BLOCKS_APP_ENTRY_URL,
    BLOCKS_FIT_URL,
    BLOCKS_IDENTITY_URL,
    blocksActivityKey,
    buildBlocksFitUrl,
    fetchNewBlocksRides,
    isBlocksSignedIn
  });
})();
