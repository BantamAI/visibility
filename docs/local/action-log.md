# Action log and re-check

Staff can mark three kinds of item done: an opportunity from the local playbook (`docs/local/opportunities.md`), a local citation gap (`docs/local/citation-gaps.md`) and a wrong fact from Fact Accuracy (`docs/local/fact-accuracy.md`). Each gets a date and a note. Some days later the item's prompts run again on the routes and points they ran on before. The **Actions** page then shows the answers before and after, each with its interval.

## Marking an item done

Each item has a **Mark Done** button. The dialog asks for the date the work was done (today by default), a note, and how many days to wait before re-checking (14 by default, up to 90). Once marked, the item shows when it was done and links to its action. Staff can mark an item done again later, and it then shows the latest date.

Elmo's brand-mode Opportunities report has no located scans to re-check, so only the local playbook's items can be marked done.

An action is stored in `subject_actions` with the prompts it affects:

| Item | Prompts | Areas re-checked |
|---|---|---|
| Opportunity | Its related prompts | Every area |
| Citation gap | The prompts of the answers that cite the source for a competitor | The gap's area |
| Wrong fact | The prompts of every answer in the page's period making the same claim | Every area |

An item is known again by its category and title (opportunity), area and domain (gap), or kind and claim (wrong fact). A regenerated playbook may reword an opportunity, so a reworded one no longer shows as done, though its action stays in the log.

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

## Caveats

- An answer can change for reasons other than the action: other work done at the same time, competitors' changes, or the engine itself. Before and after shows what changed, not why.
- Two actions on the same prompts each get their own re-check and pay for it. When they're done around the same time, each one's comparison includes the other's effect.
