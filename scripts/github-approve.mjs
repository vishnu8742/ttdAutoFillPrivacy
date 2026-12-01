#!/usr/bin/env node
// Handle /approve, /reject, /pending, /verified, /help comments on the
// labelled "TTD date approvals" issue. Event-driven: no polling.
//
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH (set by Actions)

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data");
const PENDING = path.join(DATA, "pending.json");
const VERIFIED = path.join(DATA, "verified.json");

const TOKEN = process.env.GITHUB_TOKEN || "";
const REPO = process.env.GITHUB_REPOSITORY || "";
const EVENT_PATH = process.env.GITHUB_EVENT_PATH || "";
const DRY = process.argv.includes("--dry");

if (!TOKEN || !REPO) {
  console.log("GitHub token/repo not set; skipping.");
  process.exit(0);
}

let event = {};
try { event = JSON.parse(await readFile(EVENT_PATH, "utf8")); } catch {}
const issue = event.issue || {};
const comment = event.comment || {};
const labels = (issue.labels || []).map((l) => (typeof l === "string" ? l : l.name));
const owner = REPO.split("/")[0];
const login = (comment.user && comment.user.login) || "";
const assoc = comment.author_association || "";
const issueAuthor = (issue.user && issue.user.login) || "";
const authorized = issueAuthor === "github-actions[bot]" && (login === owner || assoc === "OWNER");

if (!labels.includes("ttd-approval") || !authorized) {
  console.log("Issue or commenter not authorised; skipping.");
  process.exit(0);
}

const text = (comment.body || "").trim();
const match = text.match(/^\/(approve|reject|pending|verified|help)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/i);
if (!match) {
  console.log("Not a command; skipping.");
  process.exit(0);
}
const cmd = match[1].toLowerCase();
const arg = (match[2] || "").trim();

async function api(pathname, method = "POST", body) {
  const res = await fetch(`https://api.github.com${pathname}`, {
    method,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "content-type": "application/json",
      "user-agent": "ttdbooking.in updates bot",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${pathname} -> ${res.status} ${(data && data.message) || ""}`);
  return data;
}

function reply(body) {
  if (DRY) { console.log("REPLY:\n" + body); return Promise.resolve(); }
  return api(`/repos/${REPO}/issues/${issue.number}/comments`, "POST", { body });
}

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return fallback; }
}
async function writeJson(file, data) {
  await writeFile(file, JSON.stringify(data, null, 2) + "\n");
}

function fmtDate(iso) {
  if (!iso) return "";
  const p = String(iso).slice(0, 10).split("-").map(Number);
  if (!p[0] || !p[1] || !p[2]) return String(iso);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2]))
    .toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
function fmtTime(t) {
  if (!t) return "Time TBA";
  const [h, m] = String(t).split(":").map(Number);
  const ap = h >= 12 ? "PM" : "AM";
  return `${h % 12 || 12}:${String(m || 0).padStart(2, "0")} ${ap} IST`;
}

function helpText() {
  return [
    "**TTD date approvals**",
    "",
    "- `/pending` - list candidates",
    "- `/approve 1,3` - approve by number",
    "- `/approve all` - approve everything",
    "- `/reject 1` - drop candidates",
    "- `/verified` - upcoming verified dates",
    "- `/help` - this message",
    "",
    "Always confirm on the official TTD portal before approving.",
  ].join("\n");
}

function pendingText(items) {
  if (!items.length) return "Nothing pending. All caught up.";
  const shown = items.slice(0, 12);
  const lines = shown.map((it, i) =>
    `${i + 1}. **${fmtDate(it.date)}, ${fmtTime(it.time)}** - ${it.quota || "Darshan"}\n` +
    `   ${(it.titleEn || it.titleTe || "").slice(0, 100)}\n` +
    `   ${it.link || ""}`);
  if (items.length > shown.length) lines.push(`...and ${items.length - shown.length} more.`);
  lines.push("", "Comment `/approve 1,3` or `/reject 1`.");
  return lines.join("\n").slice(0, 60000);
}

function verifiedText(items) {
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const upcoming = (items || []).filter((i) => i.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  if (!upcoming.length) return "No verified upcoming dates yet.";
  return "**Verified upcoming dates**\n\n" + upcoming.slice(0, 15)
    .map((i) => `- ${fmtDate(i.date)}, ${fmtTime(i.time)} - ${i.quota || i.labelEn || "Darshan"}`)
    .join("\n");
}

function parseSelection(arg, items) {
  if (!arg) return [];
  if (/^all$/i.test(arg)) return items.map((_, i) => i);
  const out = new Set();
  for (const token of arg.split(/[\s,]+/).filter(Boolean)) {
    if (token.includes("-")) {
      const idx = items.findIndex((i) => i.id === token);
      if (idx >= 0) out.add(idx);
    } else {
      const n = Number(token);
      if (n >= 1 && n <= items.length) out.add(n - 1);
    }
  }
  return [...out].sort((a, b) => a - b);
}

async function approveSelected(indices, pending, verified) {
  const now = new Date();
  const byId = new Map((verified.items || []).map((i) => [i.id, i]));
  const approved = [];
  for (const idx of indices) {
    const it = pending.items[idx];
    if (!it) continue;
    const entry = {
      id: it.id,
      date: it.date,
      time: it.time || "",
      quota: it.quota || "",
      labelEn: it.labelEn || it.quota || "",
      labelTe: it.labelTe || "",
      titleEn: it.titleEn || "",
      titleTe: it.titleTe || "",
      source: it.link,
      verifiedAt: now.toISOString().slice(0, 10),
      verifiedBy: "github-issue",
      note: "",
    };
    byId.set(entry.id, entry);
    approved.push(entry);
    pending.items[idx] = null;
  }
  pending.items = pending.items.filter(Boolean);
  verified.items = [...byId.values()].sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
  verified.updatedAt = now.toISOString();
  pending.generatedAt = now.toISOString();
  await writeJson(PENDING, pending);
  await writeJson(VERIFIED, verified);
  return approved;
}

async function main() {
  const pending = await readJson(PENDING, { items: [] });
  const verified = await readJson(VERIFIED, { items: [] });
  pending.items = Array.isArray(pending.items) ? pending.items : [];
  verified.items = Array.isArray(verified.items) ? verified.items : [];

  if (cmd === "help") {
    await reply(helpText());
  } else if (cmd === "pending") {
    await reply(pendingText(pending.items));
  } else if (cmd === "verified") {
    await reply(verifiedText(verified.items));
  } else if (cmd === "approve") {
    const idx = parseSelection(arg, pending.items);
    if (!idx.length) {
      await reply("Usage: `/approve 1,3` or `/approve all`\n\n" + pendingText(pending.items));
      return;
    }
    const approved = await approveSelected(idx, pending, verified);
    await reply("Approved " + approved.length + ":\n\n" + approved
      .map((a) => `- ${fmtDate(a.date)}, ${fmtTime(a.time)} - ${a.quota || "Darshan"}`).join("\n"));
  } else if (cmd === "reject") {
    const idx = parseSelection(arg, pending.items);
    if (!idx.length) {
      await reply("Usage: `/reject 1,3`");
      return;
    }
    const removed = idx.map((i) => pending.items[i]).filter(Boolean);
    pending.items = pending.items.filter((_, i) => !idx.includes(i));
    pending.generatedAt = new Date().toISOString();
    await writeJson(PENDING, pending);
    await reply("Rejected " + removed.length + ": " + removed.map((r) => fmtDate(r.date)).join(", "));
  }
}

main().catch(async (e) => {
  console.error(e.message || e);
  try { await reply("Error: " + (e.message || "command failed")); } catch {}
  process.exit(1);
});
