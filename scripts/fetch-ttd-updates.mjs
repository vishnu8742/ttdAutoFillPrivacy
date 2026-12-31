#!/usr/bin/env node
// Fetch official TTD news, extract booking-related announcements and
// date/time candidates. Writes data/announcements.json and data/pending.json.
// It never writes data/verified.json: that file is human-approved only.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const SITE = "https://news.tirumala.org";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data");
const DAYS_BACK = 21;
const MAX_POSTS = 30;
const MAX_PENDING = 80;
const UA = "ttdbooking.in updates bot (unofficial; +https://ttdbooking.in/)";

const SENIOR_RULE = /senior\s*citizens?|old\s*age|elderly/i;
const ANGA_RULE = /anga\s*pradakshinam/i;

const STRONG = [
  /release/i, /booking/i, /tickets?\b/i, /quota/i, /e-?dip/i,
  /srivani/i, ANGA_RULE, /special entry/i,
  /accommodation/i, /room booking/i, /darshan tickets?/i, /seva tickets?/i,
  /\bsevas?\b/i, /arjitha/i, SENIOR_RULE,
];
const NEGATIVE = [
  /^total pilgrims/i, /pilgrims who had darshan/i, /^tonsures/i, /national library/i,
];
const THEME = [
  /darshan/i, /seva/i, /room/i, /accommodation/i,
  /srivani/i, /vaikun/i, /tirumala/i, /tirupati/i, /devotees?/i,
  ANGA_RULE, SENIOR_RULE,
];

const QUOTA_RULES = [
  [/srivani/i, "Srivani"],
  [/(?:₹|rs\.?\s*)300|300\s*rupees/i, "₹300 Special Entry"],
  [/(?:₹|rs\.?\s*)500|500\s*rupees/i, "₹500 quota"],
  [/e-?dip/i, "E-DIP / Slotted Sarva Darshan"],
  [ANGA_RULE, "Angapradakshinam"],
  [SENIOR_RULE, "Senior citizen / old age"],
  [/\bnri\b/i, "NRI"],
  [/room|accommodation/i, "Accommodation"],
  [/donor/i, "Donor darshan"],
  [/break darshan/i, "Break Darshan"],
  [/token/i, "Tokens"],
  [/\bsevas?\b|arjitha/i, "Seva"],
];

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function log(...a) { console.log("[ttd-updates]", ...a); }

function decodeEntities(s) {
  if (!s) return "";
  return s
    .replace(/&#8217;|&#039;|&#39;/g, "'")
    .replace(/&#8211;/g, "–")
    .replace(/&#8212;/g, "—")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&nbsp;/g, " ")
    .replace(/&hellip;/g, "…");
}

function stripHtml(html) {
  return decodeEntities(
    String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  ).replace(/\s+/g, " ").trim();
}

function htmlToLines(html) {
  return String(html || "")
    .split(/<\/p>|<br\s*\/?>|<\/li>|<\/div>/i)
    .map(stripHtml)
    .filter((l) => l.length > 0);
}

function splitTitle(raw) {
  const clean = decodeEntities(raw).replace(/\s+/g, " ").trim();
  const parts = clean.split(/\s+_\s+|\s+\|\s+/).filter(Boolean);
  if (parts.length >= 2) return { titleEn: parts[0].trim(), titleTe: parts.slice(1).join(" ").trim() };
  if (/[\u0C00-\u0C7F]/.test(clean)) return { titleEn: "", titleTe: clean };
  return { titleEn: clean, titleTe: "" };
}

function quotaFor(line) {
  for (const [re, label] of QUOTA_RULES) if (re.test(line)) return label;
  return "";
}

function findTime(line) {
  let m = line.match(/(\d{1,2})(?:[:.](\d{2}))?\s*(AM|PM)\b/i);
  if (m) {
    let h = Number(m[1]); const min = m[2] ? Number(m[2]) : 0;
    const pm = /PM/i.test(m[3]);
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
    return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  }
  m = line.match(/(\d{1,2})(?:[.:](\d{2}))?\s*(?:hrs|hrs\.|గంటల)/i);
  if (m) return `${String(Number(m[1])).padStart(2, "0")}:${m[2] ? m[2] : "00"}`;
  return "";
}

function inferYear(month, day, postDate) {
  const postYear = postDate.getUTCFullYear();
  let d = new Date(Date.UTC(postYear, month - 1, day));
  if (d.getTime() < postDate.getTime() - 45 * 864e5) {
    d = new Date(Date.UTC(postYear + 1, month - 1, day));
  }
  return d.toISOString().slice(0, 10);
}

function isDateline(line) {
  return /^(Tirumala|Tirupati|Tiruchanoor|Tirupathi|Hyderabad|Vijayawada|New Delhi|Delhi|Chennai|Bengaluru|Bangalore)\s*,?\s*\d{1,2}\s+[A-Za-z]+\s+\d{4}\s*:/i.test(line);
}

function extractCandidates(lines, post, titleStrong) {
  const out = [];
  const seen = new Set();

  for (const line of lines) {
    if (!STRONG.some((re) => re.test(line))) continue;
    if (!THEME.some((re) => re.test(line))) continue;
    if (isDateline(line)) continue;

    const time = findTime(line);
    const dates = [];

    const re1 = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?!\d)(?:,?\s*(\d{4}))?/gi;
    let m;
    while ((m = re1.exec(line))) {
      const month = MONTHS[m[1].toLowerCase()];
      const day = Number(m[2]);
      if (!month || day < 1 || day > 31) continue;
      const iso = m[3]
        ? `${m[3]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
        : inferYear(month, day, post.date);
      dates.push({ iso, matched: m[0] });
    }

    const re2 = /\b(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})\b/g;
    while ((m = re2.exec(line))) {
      const day = Number(m[1]);
      const month = Number(m[2]);
      let year = Number(m[3]);
      if (year < 100) year += 2000;
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        dates.push({
          iso: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
          matched: m[0],
        });
      }
    }

    if (!dates.length) continue;

    const isRange = /(\bto\b|\buntil\b|\btill\b|–|—|నుంచి|వరకు)/i.test(line) && dates.length >= 2;
    const keep = isRange ? [dates[0]] : dates;
    const rangeEnd = isRange ? dates[dates.length - 1].iso : "";

    for (const d of keep) {
      const key = `${d.iso}|${time}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let confidence = 0.35;
      if (titleStrong) confidence += 0.15;
      if (time) confidence += 0.2;
      const quota = quotaFor(line);
      if (quota) confidence += 0.1;
      out.push({
        date: d.iso,
        time,
        rangeEnd,
        quota,
        confidence: Math.min(0.95, Number(confidence.toFixed(2))),
        label: line.slice(0, 160),
        matched: d.matched,
      });
    }
  }

  // If a date has a timed entry, drop its untimed heading duplicate.
  const timedDates = new Set(out.filter((c) => c.time).map((c) => c.date));
  return out.filter((c) => c.time || !timedDates.has(c.date));
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

function relevant(title, excerpt) {
  if (NEGATIVE.some((re) => re.test(title))) return false;
  const text = `${title} ${excerpt}`;
  const strong = STRONG.some((re) => re.test(text));
  const theme = THEME.some((re) => re.test(text));
  return strong && theme;
}

async function getCategories() {
  try {
    const list = await fetchJson(`${SITE}/wp-json/wp/v2/categories?per_page=100&_fields=id,name,slug`);
    const map = new Map();
    for (const c of list) map.set(c.id, c.name);
    return map;
  } catch {
    return new Map();
  }
}

async function loadRssFallback() {
  const xml = await fetchText(`${SITE}/category/press-releases/feed/`);
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml))) {
    const block = m[1];
    const title = (block.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "";
    const link = (block.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || "";
    const pub = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || "";
    const content = (block.match(/<content:encoded><!\[CDATA\[([\s\S]*?)\]\]><\/content:encoded>/) || [])[1] || "";
    const excerpt = (block.match(/<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/) || [])[1] || "";
    const dt = pub ? new Date(pub) : new Date();
    items.push({
      id: Number((link.match(/\/(\d+)\//) || [])[1]) || link,
      date: dt.toISOString(),
      link: link.trim(),
      title: { rendered: title },
      excerpt: { rendered: excerpt },
      content: { rendered: content },
      categories: [],
    });
  }
  return items;
}

async function main() {
  const dry = process.argv.includes("--dry");
  await mkdir(DATA, { recursive: true });

  let verified = { items: [] };
  try { verified = JSON.parse(await readFile(path.join(DATA, "verified.json"), "utf8")); } catch {}
  const verifiedIds = new Set((verified.items || []).map((i) => i.id));

  const after = new Date(Date.now() - DAYS_BACK * 864e5).toISOString();
  let posts = [];
  let usedRss = false;
  try {
    posts = await fetchJson(
      `${SITE}/wp-json/wp/v2/posts?per_page=100&after=${encodeURIComponent(after)}` +
      `&_fields=id,date,link,title,excerpt,categories&orderby=date&order=desc`
    );
  } catch (e) {
    log("REST failed, falling back to RSS:", e.message);
    posts = await loadRssFallback();
    usedRss = true;
  }

  const categories = await getCategories();
  const shortlist = posts
    .map((p) => ({
      p,
      title: p.title?.rendered || "",
      excerpt: p.excerpt?.rendered || p.content?.rendered || "",
    }))
    .filter(({ title, excerpt }) => relevant(stripHtml(title), stripHtml(excerpt)))
    .slice(0, MAX_POSTS);

  log(`fetched ${posts.length} posts, ${shortlist.length} booking-related${usedRss ? " (RSS)" : ""}`);

  const announcements = [];
  const pending = [];

  for (const { p, title, excerpt } of shortlist) {
    let content = p.content?.rendered || "";
    if (!content) {
      try {
        const full = await fetchJson(`${SITE}/wp-json/wp/v2/posts/${p.id}?_fields=id,date,link,title,content`);
        content = full.content?.rendered || "";
        await sleep(250);
      } catch (e) {
        log("detail fetch failed for", p.id, e.message);
      }
    }
    const { titleEn, titleTe } = splitTitle(title);
    const plainTitle = stripHtml(title);
    const postDate = new Date(p.date);
    const titleStrong = /release|booking|tickets?|quota|e-?dip|srivani|token|sevas?|arjitha|anga\s*pradakshinam|senior\s*citizens?|old\s*age|elderly/i.test(plainTitle);
    const lines = htmlToLines(content || excerpt);
    const candidates = extractCandidates(lines, { date: postDate }, titleStrong);

    // Keep only booking/release posts for the public announcement list.
    const keepForPage = candidates.length > 0
      || /release|booking|quota|tickets?|e-?dip|srivani|accommodation|sevas?|arjitha|anga\s*pradakshinam|senior\s*citizens?|old\s*age|elderly/i.test(plainTitle);
    if (!keepForPage) continue;

    const cats = (p.categories || []).map((id) => categories.get(id)).filter(Boolean);
    announcements.push({
      id: p.id,
      titleEn,
      titleTe,
      link: p.link,
      published: p.date,
      categories: cats,
      snippet: stripHtml(excerpt).slice(0, 240),
      candidates,
    });

    for (const c of candidates) {
      const id = `${p.id}-${c.date}-${c.time || "na"}`;
      if (verifiedIds.has(id)) continue;
      pending.push({
        id,
        postId: p.id,
        titleEn,
        titleTe,
        link: p.link,
        published: p.date,
        date: c.date,
        time: c.time,
        rangeEnd: c.rangeEnd || "",
        quota: c.quota,
        confidence: c.confidence,
        labelEn: c.label,
        labelTe: "",
        sourceLine: c.label,
      });
    }
  }

  // Merge with existing pending, keeping recent relevant items.
  let oldPending = [];
  try { oldPending = JSON.parse(await readFile(path.join(DATA, "pending.json"), "utf8")).items || []; } catch {}
  const today = new Date(Date.now() + 5.5 * 3600e3); // IST date
  const minDate = today.toISOString().slice(0, 10);
  const byId = new Map();
  for (const item of [...oldPending, ...pending]) {
    if (!item || !item.id) continue;
    if (item.date < minDate) continue;
    const prev = byId.get(item.id);
    if (!prev || (item.confidence || 0) > (prev.confidence || 0)) byId.set(item.id, item);
  }
  const pendingItems = [...byId.values()]
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))
    .slice(0, MAX_PENDING);

  announcements.sort((a, b) => new Date(b.published) - new Date(a.published));

  if (dry) {
    console.log(JSON.stringify({ announcements: announcements.length, pending: pendingItems.length, candidates: pendingItems }, null, 2));
    return;
  }

  let prevAnn = null;
  let prevPendingFile = null;
  try { prevAnn = JSON.parse(await readFile(path.join(DATA, "announcements.json"), "utf8")); } catch {}
  try { prevPendingFile = JSON.parse(await readFile(path.join(DATA, "pending.json"), "utf8")); } catch {}

  const now = new Date().toISOString();

  const annChanged = !prevAnn || JSON.stringify(prevAnn.items) !== JSON.stringify(announcements);
  if (annChanged) {
    await writeFile(path.join(DATA, "announcements.json"),
      JSON.stringify({ generatedAt: now, source: SITE, usedRssFallback: usedRss, items: announcements }, null, 2) + "\n");
    log(`wrote ${announcements.length} announcements`);
  } else {
    log("announcements unchanged");
  }

  const pendingChanged = !prevPendingFile || JSON.stringify(prevPendingFile.items) !== JSON.stringify(pendingItems);
  if (pendingChanged) {
    await writeFile(path.join(DATA, "pending.json"),
      JSON.stringify({ generatedAt: now, source: SITE, items: pendingItems }, null, 2) + "\n");
    log(`wrote ${pendingItems.length} pending candidates`);
  } else {
    log("pending unchanged");
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
