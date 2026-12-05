import { DurableObject } from "cloudflare:workers";
import { xHazardQuery } from "./hazard-reports.js";

const cacheKey = "recent-x-reports";
const cacheMs = 15 * 60_000;
const windowMs = 6 * 60 * 60_000;
const resultLimit = 10;
const postId = /^[0-9]{1,19}$/;
const reportTopics = [
  ["Flood", /\bflood(?:ing|ed|s)?\b/i],
  ["Winter weather", /\b(?:blizzard|snow squall|ice storm)\b/i],
  ["Heat", /\bheat\b/i],
];

async function searchRecentReports(token, checkedAt) {
  const endpoint = new URL("https://api.x.com/2/tweets/search/recent");
  endpoint.search = new URLSearchParams({
    query: `${xHazardQuery} -is:retweet`,
    start_time: new Date(checkedAt - windowMs).toISOString(),
    max_results: String(resultLimit),
    "tweet.fields": "created_at",
  });
  const response = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`X recent search HTTP ${response.status}`);

  const result = await response.json();
  if (!Array.isArray(result.data) && result.meta?.result_count !== 0) throw new Error("Invalid X search result");
  return (result.data ?? []).slice(0, resultLimit).flatMap(({ id, text, created_at }) => {
    const postedAt = Date.parse(created_at);
    const topic = reportTopics.find(([, pattern]) => pattern.test(text))?.[0];
    if (typeof id !== "string" || !postId.test(id) || !Number.isFinite(postedAt) || !topic) return [];
    return [{ id, topic, postedAt }];
  });
}

export class XReportsCache extends DurableObject {
  #pending;

  async getReports() {
    if (!this.#pending) {
      this.#pending = this.#readOrRefresh().finally(() => { this.#pending = undefined; });
    }
    return this.#pending;
  }

  async #readOrRefresh() {
    const storage = this.ctx.storage;
    const cached = await storage.get(cacheKey);
    const now = Date.now();
    const closesAt = Date.parse(this.env.X_REPORTS_UNTIL);
    if (!(closesAt > now)) return { state: "disabled" };
    if (cached?.refreshAfter > now) return { ...cached, refreshAfter: Math.min(cached.refreshAfter, closesAt) };

    // Persist the cooldown first so a failed search or restarted object cannot bypass it.
    const refreshAfter = Math.min(now + cacheMs, closesAt);
    const cooldown = { state: "unavailable", refreshAfter };
    await storage.transaction(async (txn) => {
      await txn.put(cacheKey, cooldown);
      await txn.setAlarm(refreshAfter);
    });

    try {
      const posts = await searchRecentReports(this.env.X_BEARER_TOKEN, now);
      const refreshed = { state: "ready", checkedAt: now, refreshAfter, posts };
      await storage.put(cacheKey, refreshed);
      return refreshed;
    } catch (error) {
      console.warn("X hazard search unavailable", { reason: error.message });
      return cooldown;
    }
  }

  async alarm() {
    await this.ctx.storage.transaction(async (txn) => {
      const cached = await txn.get(cacheKey);
      if (cached && cached.refreshAfter <= Date.now()) await txn.delete(cacheKey);
    });
  }
}

const responseOptions = { headers: { "Cache-Control": "no-store" } };

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== "/api/x-reports") return env.ASSETS.fetch(request);
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
    if (!env.X_BEARER_TOKEN || !(Date.parse(env.X_REPORTS_UNTIL) > Date.now())) {
      return Response.json({ state: "disabled" }, responseOptions);
    }

    try {
      const result = await env.X_REPORTS_CACHE.getByName("nyc").getReports();
      return Response.json(result, responseOptions);
    } catch (error) {
      console.warn("X hazard reports cache unavailable", { reason: error.message });
      return Response.json({ state: "unavailable" }, { ...responseOptions, status: 503 });
    }
  },
};
