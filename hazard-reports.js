import { localClock } from "./model.js";

export const xHazardQuery = '(NYC OR "New York City" OR Manhattan OR Brooklyn OR Queens OR Bronx OR "Staten Island") '
  + '(flooding OR "flood warning" OR "flash flood" OR blizzard OR "snow squall" OR "ice storm" '
  + 'OR "heat advisory" OR "heat warning" OR "extreme heat") lang:en';

const retryMs = 60_000;
const postId = /^[0-9]{1,19}$/;

export function setupHazardReports() {
  const section = document.querySelector("#x-reports");
  const status = document.querySelector("#x-reports-status");
  const links = document.querySelector("#x-report-links");
  const search = new URL("https://x.com/search");
  search.search = new URLSearchParams({ q: xHazardQuery, f: "live" });
  document.querySelector("#x-report-search").href = search.href;

  let timer;
  let pending = false;
  let refreshAfter = 0;
  const visible = () => section.open && !document.hidden;

  function scheduleRefresh() {
    clearTimeout(timer);
    if (visible()) timer = setTimeout(refresh, Math.max(1000, refreshAfter - Date.now()));
  }

  async function refresh() {
    if (!visible() || pending) return;
    if (refreshAfter > Date.now()) return scheduleRefresh();

    pending = true;
    links.replaceChildren();
    links.hidden = true;
    status.textContent = "Checking recent posts…";
    try {
      const response = await fetch("./api/x-reports", { signal: AbortSignal.timeout(10_000) });
      const result = response.status === 404 ? { state: "disabled" } : await response.json();
      refreshAfter = result.refreshAfter ?? Date.now() + retryMs;
      if (result.state === "disabled") {
        status.textContent = "Use the X search link for live posts.";
        refreshAfter = Date.now() + 15 * retryMs;
        return;
      }
      if (result.state !== "ready") {
        status.textContent = "X reports are temporarily unavailable.";
        return;
      }
      const items = result.posts.filter(({ id }) => postId.test(id)).map(({ id, topic, postedAt }) => {
        const item = document.createElement("li");
        const link = document.createElement("a");
        link.href = `https://x.com/i/web/status/${id}`;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = `${topic} mention · ${localClock.format(postedAt)} NYC time`;
        item.append(link);
        return item;
      });
      links.replaceChildren(...items);
      links.hidden = items.length === 0;
      const checked = `Checked at ${localClock.format(result.checkedAt)} NYC time.`;
      status.textContent = items.length ? checked : `No matching posts in the past six hours. ${checked}`;
    } catch {
      status.textContent = "X reports are temporarily unavailable.";
      refreshAfter = Date.now() + retryMs;
    } finally {
      pending = false;
      scheduleRefresh();
    }
  }

  function syncRefresh() {
    clearTimeout(timer);
    void refresh();
  }

  section.addEventListener("toggle", syncRefresh);
  document.addEventListener("visibilitychange", syncRefresh);
}
