#!/usr/bin/env node
// Create or refresh the single "TTD date approvals" issue from pending.json.
// Run by the fetch workflow after data changes. No-op locally without a token.
//
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, NOTIFY=1 (comment when the list changes)

import { readFile } from "node:fs/promises";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data");

const TOKEN = process.env.GITHUB_TOKEN || "";
const REPO = process.env.GITHUB_REPOSITORY || "";
const NOTIFY = process.env.NOTIFY === "1";
const TITLE = "TTD date approvals";
const LABEL = "ttd-approval";

if (!TOKEN || !REPO) {
  console.log("GitHub token/repo not set; skipping review issue.");
  process.exit(0);
}

async function api(pathname, method = "GET", body) {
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
  if (!res.ok) {
    const err = new Error(`${method} ${pathname} -> ${res.status} ${(data && data.message) || ""}`);
    err.status = res.status;
    throw err;
  }
  return data;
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

function renderBody(items, hash) {
  const lines = [
    "## TTD date approvals",
    "",
    "Review these official TTD candidates. Confirm on the official TTD portal, then comment:",
    "",
    "- `/approve 1,3` to publish",
    "- `/reject 1` to drop",
    "- `/pending`, `/verified`, `/help`",
    "",
  ];
  if (!items.length) {
    lines.push("Nothing pending right now.");
  } else {
    lines.push(`### Pending (${items.length})`, "");
    items.slice(0, 15).forEach((it, i) => {
      lines.push(`${i + 1}. **${fmtDate(it.date)}, ${fmtTime(it.time)}** - ${it.quota || "Darshan"}`);
      if (it.titleEn) lines.push(`   ${it.titleEn.slice(0, 120)}`);
      if (it.titleTe) lines.push(`   ${it.titleTe.slice(0, 120)}`);
      if (it.link) lines.push(`   [Official post](${it.link})`);
      lines.push("");
    });
    if (items.length > 15) lines.push(`...and ${items.length - 15} more. Comment \`/pending\` to list them.`, "");
  }
  lines.push(
    "Only the repository owner and collaborators can approve. This issue is maintained by the official-updates workflow.",
    "",
    `<!-- pending-hash: ${hash} -->`
  );
  return lines.join("\n");
}

async function main() {
  const pending = JSON.parse(await readFile(path.join(DATA, "pending.json"), "utf8")).items || [];
  const hash = crypto.createHash("sha1").update(JSON.stringify(pending)).digest("hex").slice(0, 12);
  const body = renderBody(pending, hash);

  try {
    await api(`/repos/${REPO}/labels`, "POST", { name: LABEL, color: "fbca04", description: "TTD date approvals" });
  } catch { /* label already exists or no permission; ignore */ }

  const issues = (await api(`/repos/${REPO}/issues?state=open&labels=${LABEL}&per_page=20`)) || [];
  const issue = issues.find((i) => !i.pull_request && i.title === TITLE);

  if (!issue) {
    const created = await api(`/repos/${REPO}/issues`, "POST", { title: TITLE, body, labels: [LABEL] });
    console.log("created review issue #" + created.number);
    return;
  }

  if (!(issue.body || "").includes(`<!-- pending-hash: ${hash} -->`)) {
    await api(`/repos/${REPO}/issues/${issue.number}`, "PATCH", { body });
    if (NOTIFY) {
      await api(`/repos/${REPO}/issues/${issue.number}/comments`, "POST", {
        body: `Candidates updated (${pending.length} pending). Review the issue body and comment /approve 1,3.`,
      });
    }
    console.log("updated review issue #" + issue.number);
  } else {
    console.log("review issue unchanged");
  }
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
