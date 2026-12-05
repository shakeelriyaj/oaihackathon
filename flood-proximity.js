import { distanceToSegmentM } from "./routing.js";

const enterMeters = 120;
const exitMeters = 160;
const maxAccuracyMeters = 100;

export function setupFloodProximity(requestPlan) {
  const toggle = document.querySelector("#flood-proximity-toggle");
  const notifications = document.querySelector("#flood-notifications");
  const status = document.querySelector("#flood-proximity-status");
  const warning = document.querySelector("#flood-proximity-warning");
  const geolocation = navigator.geolocation;
  let watchId;
  let watchGeneration = 0;
  let position;
  let plan;
  let wasNear = false;
  let lastNotificationAt = -Infinity;

  function showMessage(message) {
    if (status.textContent !== message) status.textContent = message;
  }

  function evaluateLocation() {
    if (!position) return;
    if (position.accuracy > maxAccuracyMeters) {
      showMessage("Waiting for a more accurate location…");
      return;
    }
    if (!plan?.floodState) return showMessage("Checking flood conditions along this walk…");
    if (plan.floodState === "unavailable") {
      wasNear = false;
      warning.hidden = true;
      return showMessage("Live flood check unavailable.");
    }

    const here = [position.latitude, position.longitude];
    const radius = wasNear ? exitMeters : enterMeters;
    const near = (plan.floodSegments ?? []).some(line => line.some((point, i) =>
      i > 0 && distanceToSegmentM(here, line[i - 1], point) <= radius));
    const entering = near && !wasNear;
    wasNear = near;
    warning.hidden = !near;
    showMessage("Watching for possible flooding near this walk.");

    if (entering && Date.now() - lastNotificationAt >= 120_000 && window.Notification?.permission === "granted") {
      try {
        new Notification("Possible flooding near your walk", {
          body: "Avoid the flood-prone stretch and follow official alerts.",
          tag: "climateroute-flood",
        });
        lastNotificationAt = Date.now();
      } catch {
        // The in-app alert also works in browsers without page notifications.
      }
    }
  }

  function stop(message) {
    if (watchId != null) geolocation.clearWatch(watchId);
    watchGeneration++;
    watchId = undefined;
    position = undefined;
    plan = undefined;
    wasNear = false;
    lastNotificationAt = -Infinity;
    warning.hidden = true;
    notifications.hidden = true;
    toggle.setAttribute("aria-pressed", "false");
    showMessage(message);
  }

  toggle.addEventListener("click", () => {
    if (watchId != null) return stop("Location stays in this tab.");
    if (!geolocation) return showMessage("Location access is unavailable in this browser.");
    toggle.setAttribute("aria-pressed", "true");
    showMessage("Waiting for location access…");
    const generation = ++watchGeneration;
    watchId = geolocation.watchPosition(({ coords }) => {
      if (generation !== watchGeneration) return;
      position = coords;
      notifications.hidden = window.Notification?.permission !== "default";
      evaluateLocation();
    }, ({ code }) => {
      if (generation !== watchGeneration) return;
      if (code === 1) return stop("Location permission is required for proximity alerts.");
      position = undefined;
      warning.hidden = true;
      showMessage("Waiting for a location fix…");
    }, { enableHighAccuracy: true, maximumAge: 15_000, timeout: 10_000 });
    requestPlan();
  });

  notifications.addEventListener("click", async () => {
    try { await Notification.requestPermission(); } catch {
      // The in-app alert stays active when browser notifications are unavailable.
    } finally {
      notifications.hidden = true;
    }
  });
  window.addEventListener("pagehide", () => stop("Location stays in this tab."));

  return {
    get enabled() { return watchId != null; },
    update(result) {
      if (watchId == null) return;
      plan = result;
      evaluateLocation();
    },
    reset() {
      plan = undefined;
      wasNear = false;
      warning.hidden = true;
      evaluateLocation();
    },
  };
}
