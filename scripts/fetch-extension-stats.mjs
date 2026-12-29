#!/usr/bin/env node

import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = path.join(ROOT, "data", "extension-stats.json");
const USER_AGENT = "ttdbooking.in extension stats updater (https://ttdbooking.in/)";
const STORES = {
  chrome: "https://chromewebstore.google.com/detail/genalfpafblaephdhdnbdfehfphgkalj",
  edge: "https://microsoftedge.microsoft.com/addons/detail/auto-fill-for-ttd-booking/fnbfkcioembmflmmddignolebacphpcg",
  firefox: "https://addons.mozilla.org/api/v5/addons/addon/auto-fill-for-ttd-bookings/",
};

async function fetchText(url) {
  const response = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "text/html,application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Request failed (${response.status}) for ${url}`);
  return response.text();
}

export function countFromText(html, storeName) {
  const microdataTag = html.match(/<meta\b[^>]*\bitemprop=["']userInteractionCount["'][^>]*>/i);
  if (microdataTag) {
    const content = microdataTag[0].match(/\bcontent=["']([^"']+)["']/i);
    if (content) return parseCount(content[1], storeName);
  }
  const text = html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, " ");
  const match = text.match(/\b([\d][\d,.]*\s*[KMB]?)\s+(?:users?|installs?)\b/i);
  if (!match) return null;
  return parseCount(match[1], storeName);
}

export function parseCount(raw, storeName) {
  const match = raw.replace(/,/g, "").match(/^(\d+(?:\.\d+)?)\s*([KMB])?$/i);
  if (!match) throw new Error(`Invalid user count on the ${storeName} listing`);
  const multiplier = { K: 1_000, M: 1_000_000, B: 1_000_000_000 }[match[2]?.toUpperCase()] || 1;
  const users = Math.round(Number(match[1]) * multiplier);
  if (!Number.isSafeInteger(users) || users < 0) {
    throw new Error(`Invalid user count on the ${storeName} listing`);
  }
  return users;
}

export function ratingFromText(html) {
  const structuredRating = html.match(/"ratingValue"\s*:\s*"?(\d+(?:\.\d+)?)"?/i);
  const visibleRating = html.match(/\b(\d(?:\.\d{1,2})?)\s*(?:out of 5|\/\s*5)\b/i);
  const raw = structuredRating?.[1] || visibleRating?.[1];
  if (!raw) return null;
  const rating = Number(raw);
  return Number.isFinite(rating) && rating >= 0 && rating <= 5 ? rating : null;
}

export function qualifyingRating(rating) {
  return Number.isFinite(rating) && rating > 4.5 ? rating : null;
}

async function fetchHtmlStore(storeName, url) {
  const html = await fetchText(url);
  const users = countFromText(html, storeName);
  if (users === null) console.warn(`No public user count found on the ${storeName} listing`);
  return {
    users,
    rating: qualifyingRating(ratingFromText(html)),
  };
}

async function fetchFirefox() {
  const response = await fetch(STORES.firefox, {
    headers: { "user-agent": USER_AGENT, accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Request failed (${response.status}) for Firefox Add-ons`);
  const addon = await response.json();
  const users = Number(addon.average_daily_users);
  if (!Number.isSafeInteger(users) || users < 0) {
    throw new Error("Firefox Add-ons did not return a valid active-user count");
  }
  const rating = Number(addon.ratings?.average);
  return {
    users,
    rating: qualifyingRating(rating),
  };
}

export async function fetchStats() {
  const [chrome, edge, firefox] = await Promise.all([
    fetchHtmlStore("Chrome Web Store", STORES.chrome),
    fetchHtmlStore("Microsoft Edge Add-ons", STORES.edge),
    fetchFirefox(),
  ]);
  const stores = { chrome, edge, firefox };
  const countsReported = Object.values(stores).filter((store) => store.users !== null).length;
  const totalUsers = countsReported
    ? Object.values(stores).reduce((sum, store) => sum + (store.users ?? 0), 0)
    : null;
  if (totalUsers !== null && !Number.isSafeInteger(totalUsers)) {
    throw new Error("Combined store-reported user count is invalid");
  }
  return {
    updatedAt: new Date().toISOString(),
    totalUsers,
    countsReported,
    countsComplete: countsReported === Object.keys(stores).length,
    stores,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const stats = await fetchStats();
  await writeFile(OUTPUT, `${JSON.stringify(stats, null, 2)}\n`);
  console.log(`Updated extension stats: ${stats.totalUsers ?? "no"} reported users from ${stats.countsReported} stores`);
}
