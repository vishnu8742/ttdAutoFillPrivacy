# TTD official updates: how it works and how to verify

This folder holds data used by the site, including generated official TTD news
(`news.tirumala.org`).

| File | Written by | Shown on site |
|---|---|---|
| `announcements.json` | GitHub Action (automatic) | Yes: recent official announcements (title + link) |
| `pending.json` | GitHub Action (automatic) | No: candidates waiting for review |
| `verified.json` | You (manual) | Yes: the "verified release dates" table |
| `extension-stats.json` | GitHub Action (automatic) | Yes: extension store counts and qualifying ratings |

The pipeline **never** writes `verified.json`. Dates only appear on the website after you approve them.

## Extension store statistics

`extension-stats.json` is refreshed daily by `.github/workflows/extension-stats.yml`.
The updater reads public listing data from the Chrome Web Store, Microsoft Edge Add-ons,
and Firefox Add-ons. It writes the sum of available public counts and each store's count.
Stores that do not publish a parseable count remain visible as "Count not published"; the
workflow still updates their rating. Ratings are included only when greater than 4.5. The
combined count can include the same person on multiple stores; Firefox reports average daily
users, while the other stores report their listing's user count.

To refresh it manually, run **Extension store stats** from the Actions tab or run:

```bash
node scripts/fetch-extension-stats.mjs
```

## How a run works

`.github/workflows/ttd-updates.yml` runs every 3 hours (and on demand):

1. Fetches recent posts from the official TTD WordPress REST API.
2. Keeps booking/darshan/quota-related posts.
3. Extracts date and time candidates into `data/pending.json`.
4. Writes `data/announcements.json` for the public page.
5. Commits those two files, but only when their contents change, so it does not create a commit every 3 hours.

## How to verify (recommended: local CLI)

1. Pull the latest changes.
2. List candidates:

   ```bash
   node scripts/verify.mjs --list
   ```

3. For each candidate, open its official link and check the date, time (IST), and quota.
   Also confirm on the official booking portal that the information is current.
4. Approve the correct ones:

   ```bash
   node scripts/verify.mjs
   # or
   node scripts/verify.mjs --approve 1,3
   ```

5. Review `data/verified.json`, then commit and push:

   ```bash
   git add data/verified.json data/pending.json
   git commit -m "Verify TTD release dates"
   git push
   ```

The site will show the verified dates on `ttd-booking-release-dates.html`.

## How to verify without the CLI

You can edit `data/verified.json` directly on GitHub (pencil icon). Add an entry like this:

```json
{
  "id": "339151-2026-11-28-10:00",
  "date": "2026-11-28",
  "time": "10:00",
  "quota": "Srivani",
  "labelEn": "Srivani Darshan tickets released at 10 AM",
  "labelTe": "శ్రీవాణి దర్శన టికెట్లు ఉదయం 10 గంటలకు",
  "titleEn": "VAIKUNTHA DWARA DARSHAN TICKETS AND TOKENS RELEASE SCHEDULE",
  "titleTe": "వైకుంఠ ద్వార దర్శనాల టికెట్లు, టోకెన్ల విడుదల వివరాలు",
  "source": "https://news.tirumala.org/...",
  "verifiedAt": "2026-12-01",
  "verifiedBy": "owner",
  "note": ""
}
```

Then remove the same `id` from `data/pending.json` (optional) and commit.

## Approve from GitHub (no CLI, instant)

The fetch workflow maintains one labelled issue, **TTD date approvals**. Open it in the GitHub mobile app, check the candidates, and comment a command. An event-driven workflow applies it and commits.

### One-time setup

Nothing to configure beyond pushing these files. The first **TTD official updates** run creates the issue and the `ttd-approval` label. If it does not appear, run that workflow manually from the Actions tab.

### Commands

Comment on the issue:

- `/pending` - list candidates
- `/approve 1,3` - publish by number
- `/approve all` - publish everything
- `/reject 1` - drop candidates
- `/verified` - list upcoming verified dates
- `/help` - show commands

### Security

- Only the repository **owner** can approve (`OWNER` or the owner login). Collaborators and random commenters cannot.
- The workflow runs only on the **bot-created issue** that carries the `ttd-approval` label. A look-alike issue from another user is ignored, and only collaborators can add labels.
- The workflow uses the short-lived `GITHUB_TOKEN`; there is no third-party bot token.
- Every approval is a permanent, timestamped issue comment plus a commit: a real audit trail.
- The watcher is event-driven, so there is no polling and no delay.
- On a public repo anyone can read or comment, but non-owner comments are skipped before the job runs. You can also lock the issue conversation to stop random comments; the bot and you can still update it.

### Notes

- If `main` is branch-protected, allow the Action to push.
- If the issue is closed, the next fetch run creates a new one.
- Watch the issue (or the repo) to get a GitHub notification when candidates are added.

## What "verifying" means

- The candidate is on an official TTD post, not a forwarded message or third-party site.
- The date and time are for a **booking/release**, not a festival event.
- The quota name is correct (Srivani, ₹300 Special Entry, E-DIP, rooms, etc.).
- You are comfortable that the date is current. TTD can revise schedules.

If anything is unclear, leave it in `pending.json`. It is safer to show nothing than a wrong date.

## Notes

- Times are Asia/Kolkata (IST). The public page formats dates in IST.
- `announcements.json` is safe to publish because it only mirrors official titles and links.
- Do not scrape the TTD booking portal directly. This pipeline reads only the official news feed/API.
- GitHub may disable scheduled workflows after 60 days without repository activity. If updates stop, open the Actions tab and re-enable the workflow.
- If the repository has branch protection on `main`, the Action's `git push` may be rejected. Allow the bot to push, or run the workflow on a branch and merge.
- The job is read-only against TTD: one request list, then a request per candidate post, with a short delay. It does not touch the booking portal.
