# Action log and re-check

Staff can mark four kinds of item done: an opportunity from the local playbook (`docs/local/opportunities.md`), a local citation gap (`docs/local/citation-gaps.md`), a wrong fact from Fact Accuracy (`docs/local/fact-accuracy.md`) and a fix from a site audit (`docs/local/site-audit.md`). Each gets a date and a note. Some days later the item's prompts run again on the routes and points they ran on before, and a site fix's pages are audited again. The **Actions** page then shows the answers before and after, each with its interval, and a site fix's check before and after.

## Marking an item done

Each item has a **Mark Done** button. The dialog asks for the date the work was done (today by default), a note, and how many days to wait before re-checking (14 by default, up to 90). Once marked, the item shows when it was done and links to its action. Staff can mark an item done again later, and it then shows the latest date.

Elmo's brand-mode Opportunities report has no located scans to re-check, so only the local playbook's items can be marked done.

An action is stored in `subject_actions` with the prompts it affects:

| Item | Prompts | Areas re-checked |
|---|---|---|
| Opportunity | Its related prompts | Every area |
| Citation gap | The prompts of the answers that cite the source for a competitor | The gap's area |
| Wrong fact | The prompts of every answer in the page's period making the same claim | Every area |
| Site fix | The enabled prompts whose answers cite one of the fix's pages, or any page of the site for a fix to the whole site; may be none | Every area |

An item is known again by its category and title (opportunity), area and domain (gap), kind and claim (wrong fact), or check (site fix). A regenerated playbook may reword an opportunity, so a reworded one no longer shows as done, though its action stays in the log.

## Re-check

**Baseline.** For each series of the action's prompts, the baseline is the latest scheduled scan that started before the day it was done, looking back up to a month. A series is one area, prompt, engine, route and point kind (`docs/local/grid-scans.md`). A scan on the day itself doesn't count, since the work may already have been done when it ran.

**When it runs.** The re-check is due at 00:00 UTC, the chosen number of days after the done date. The `start-grid-scans` job starts due re-checks every 15 minutes. Each baseline scan is copied: same route, tier, points and repeats. The points use their location as the baseline recorded it, so a point moved or removed since still runs where it was. Runs are queued and retried like any scan's runs.

A re-check scan has the action's id on `grid_scans.action_id`. It doesn't move its series' schedule, and it shows in Run Plan's recent scans like any other scan.

**When it waits or skips.**
- A disabled brand's re-checks wait until the brand is enabled again.
- One whose vendor has been stopped for overspending waits until the vendor is resumed (`docs/local/vendor-spend.md`).
- One on a route the canaries have marked degraded waits until the route recovers (`docs/local/location-canaries.md`).
- An action with no baseline scan, because its prompts weren't scanned in the month before, has nothing to re-check. It's marked as such.

**Cost.** A re-check isn't checked against the schedule's budget, because staff asked for it. Its cost is the baseline scans' estimated cost, which the Actions page shows while the action waits. Its runs count toward the vendor's daily spend like any other.

**Changing an action.** Until its re-check starts, an action's date and delay can be changed and the action can be removed. After that it's the record of what was done: only its note can change, and the database refuses to delete it while it has re-check scans.

## Before and after

The comparison reads the answers of the baseline scans (before) and of the re-check scans (after):

- **Opportunities and gaps:** the mention rate, the share of answers naming the subject, counted as on the Local Visibility page (`docs/local/local-metrics.md`).
- **Wrong facts:** the share of answers that get a fact of the same kind wrong, such as any wrong phone rather than only the one claimed. Each claim is checked against the facts on record when the page loads, so a fact corrected on Business Facts applies to both sides. Lower is better.

Each rate has its Wilson 95% interval, overall and per engine. An answer whose mentions or claims haven't been read yet counts on neither side, and the page says how many are waiting.

The change reads **Up** or **Down** only when the two intervals don't overlap. Otherwise it reads **No Clear Change**. That's stricter than a test of the difference, so a real but small change can show as unclear. A single scan before and after gives few answers, so the intervals are wide.

## Site fixes

Each fix on the Site Audit page has a **Mark Done** button when it's expanded. The action keeps the audit it came from, the check, and the pages the fix named there (`audit_id`, `check_id`, `page_urls`). A fix shows as done on an audit that ran on or before the day it was done. A later audit that still finds the problem offers **Mark Done** again, so a fix that didn't work can be logged again.

**Re-audit.** When the action is due, the hourly `start-scheduled-site-audits` job audits its pages again and links the audit to the action (`recheck_audit_id`):

- **A check a quick audit runs** gets a quick audit with trigger `recheck` of the homepage and the fix's pages, priority pages first, up to 14. It fetches no sample and no cited pages. It calls only the LLM or vendor its check needs: the content judge for a helpful-content fix, CrUX for Core Web Vitals, Places for the Business Profile checks, the facts reader for `facts-on-site`. The other checks are free to run, so they run too.
- **A check only a full crawl runs** (such as `duplicate-content`) takes the first full audit, other than its own, queued or run since the due day. A monthly audit usually serves. When there's none, it queues a full audit with trigger `recheck` if its cost fits the run planner's budget (as monthly audits do), and is held back otherwise.

One audit runs per subject at a time, so due fixes are re-audited one an hour. A re-audit that fails or is cancelled is tried again a day later. A re-check audit is kept out of the subject's audit history: the Site Audit page, its comparisons and the report's score trend never show it.

**Before and after.** The check's result in the fix's audit (before) and in the re-audit (after), for the whole site and for each of the fix's pages. A dash means that audit has no result for the page, such as a page past the 14 a re-check takes. The prompts' answers are compared as for any action, and an action with no prompts shows only the check.

The re-audit and the prompts' re-check run independently. The action reads as re-checked once both are done, and it can't be changed or removed once either has started.

## Caveats

- An answer can change for reasons other than the action: other work done at the same time, competitors' changes, or the engine itself. Before and after shows what changed, not why.
- Two actions on the same prompts each get their own re-check and pay for it. When they're done around the same time, each one's comparison includes the other's effect.
