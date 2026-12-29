import assert from "node:assert/strict";
import test from "node:test";
import { countFromText, fetchStats, qualifyingRating } from "./fetch-extension-stats.mjs";

test("reads a store-reported count from listing text", () => {
  assert.equal(countFromText("<p>1.2K users</p>", "test store"), 1200);
});

test("reads the Edge Add-ons user count from its microdata meta tag", () => {
  assert.equal(
    countFromText('<span itemscope><meta itemProp="userInteractionCount" content="41" /></span>', "Microsoft Edge Add-ons"),
    41,
  );
});

test("only keeps ratings strictly greater than 4.5", () => {
  assert.equal(qualifyingRating(4.5), null);
  assert.equal(qualifyingRating(4.6), 4.6);
  assert.equal(qualifyingRating(null), null);
});

test("combines store counts and filters ratings from public listing responses", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (url) => {
    if (url.includes("chromewebstore.google.com")) {
      return new Response('<p>1,200 users</p><script>{"ratingValue":4.8}</script>');
    }
    if (url.includes("microsoftedge.microsoft.com")) {
      return new Response('<meta itemProp="userInteractionCount" content="41" /><script>{"ratingValue":4.5}</script>');
    }
    return Response.json({ average_daily_users: 250, ratings: { average: 4.9 } });
  };

  const stats = await fetchStats();
  assert.equal(stats.totalUsers, 1491);
  assert.equal(stats.countsReported, 3);
  assert.equal(stats.countsComplete, true);
  assert.equal(stats.stores.chrome.rating, 4.8);
  assert.equal(stats.stores.edge.rating, null);
  assert.equal(stats.stores.edge.users, 41);
  assert.equal(stats.stores.firefox.rating, 4.9);
});
