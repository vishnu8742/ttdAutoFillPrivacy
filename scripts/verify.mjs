#!/usr/bin/env node
// Review extracted TTD date candidates and approve the ones you have
// verified against the official TTD post and portal.
//
//   node scripts/verify.mjs            # interactive review
//   node scripts/verify.mjs --list     # print candidates only
//   node scripts/verify.mjs --approve 1,3
//
// Approved entries are written to data/verified.json. The website only
// shows dates from that file, never the raw candidates.

import { readFile, writeFile } from "node:fs/promises";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data");
const PENDING = path.join(DATA, "pending.json");
const VERIFIED = path.join(DATA, "verified.json");

const args = process.argv.slice(2);
const listOnly = args.includes("--list");
const approveArg = args.find((a) => a.startsWith("--approve="))?.split("=")[1]
  || (args.includes("--approve") ? args[args.indexOf("--approve") + 1] : "");

function line(n, item) {
  const when = [item.date, item.time].filter(Boolean).join(" ");
  const quota = item.quota ? ` | ${item.quota}` : "";
  const conf = item.confidence ? ` | ${Math.round(item.confidence * 100)}%` : "";
  return `${String(n).padStart(2)}. ${when}${quota}${conf}\n    ${item.titleEn || item.titleTe || ""}\n    ${item.link}`;
}

async function main() {
  let pending;
  try {
    pending = JSON.parse(await readFile(PENDING, "utf8"));
  } catch {
    console.error("No data/pending.json yet. Run: node scripts/fetch-ttd-updates.mjs");
    process.exit(1);
  }
  const items = pending.items || [];
  if (!items.length) {
    console.log("Nothing pending. All caught up.");
    return;
  }

  if (listOnly) {
    items.forEach((it, i) => console.log(line(i + 1, it)));
    return;
  }

  let verified = { updatedAt: null, source: "https://news.tirumala.org", items: [] };
  try { verified = JSON.parse(await readFile(VERIFIED, "utf8")); } catch {}
  verified.items = Array.isArray(verified.items) ? verified.items : [];

  let selection = approveArg;
  if (!selection) {
    items.forEach((it, i) => console.log(line(i + 1, it)));
    const rl = readline.createInterface({ input, output });
    selection = (await rl.question('\nApprove which numbers? (e.g. 1,3 or "all"; Enter to cancel): ')).trim();
    await rl.close();
  }
  if (!selection) { console.log("Cancelled."); return; }

  const chosen = selection.toLowerCase() === "all"
    ? items.map((_, i) => i + 1)
    : selection.split(/[\s,]+/).map(Number).filter((n) => n >= 1 && n <= items.length);

  if (!chosen.length) { console.log("No valid selection."); return; }

  const now = new Date();
  const byId = new Map(verified.items.map((i) => [i.id, i]));
  const approved = [];
  for (const n of chosen) {
    const it = items[n - 1];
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
      verifiedBy: "owner",
      note: "",
    };
    byId.set(entry.id, entry);
    approved.push(entry);
  }

  verified.items = [...byId.values()]
    .sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
  verified.updatedAt = now.toISOString();

  const approvedIds = new Set(approved.map((a) => a.id));
  pending.items = items.filter((it) => !approvedIds.has(it.id));
  pending.generatedAt = now.toISOString();

  await writeFile(VERIFIED, JSON.stringify(verified, null, 2) + "\n");
  await writeFile(PENDING, JSON.stringify(pending, null, 2) + "\n");
  console.log(`\nApproved ${approved.length}. ${pending.items.length} left in pending.`);
  console.log("Review data/verified.json, then commit and push.");
}

main().catch((e) => { console.error(e); process.exit(1); });
