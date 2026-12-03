# Site audit check catalog

The site readiness score (ADR-34) rests on one catalog, `packages/service/src/local/site-audit/catalog.ts`. Every check the audit can report has an entry there: its tier and weight, whether it's judged per site or per page, the flows it runs in (`quick` for prospects, `full` for clients), its fix text and effort, and the sources it rests on. Entries that score an upstream `@workspace/site-audit` result name it in `upstream`.

| Tier | Meaning | Weight |
|---|---|---|
| G1 | Google requirement | 3 |
| G2 | Google recommendation | 2 |
| E | Documented by another answer engine or for AI agents | 1 |
| I | Industry practice with published evidence | 1 |
| O | Optional, or ignored by Google. Shown, never scored | 0 |

## Score

`scoreAudit` in `score.ts` turns an audit's stored results into the 0–100 score. It reads only the results, the audited pages and their priority reasons, so an old audit can be re-scored under a newer scorecard without fetching anything again.

- Only checks that run in the audit's flow and have a weight count. Optional and parked checks never move the score, and results for checks the scorecard doesn't know are ignored.
- A pass earns the check's full weight, a warning half and a failure nothing. Unchecked and `info` results are left out, except that unchecked results count as failures when the site blocked the audit. A check with no result at all is unchecked.
- A check stored per page scores the weighted share of pages that pass, with priority pages (homepage, cited, a service the subject loses on, top Search Console pages) counting double. A check stored once for the site scores that one result.
- A G1 failure caps the score at 40 when it is on the homepage, on more than 20% of priority pages, or site-wide (such as doorway risk). An unchecked result never triggers the cap, even in a blocked audit, because it says nothing about what Google sees.

The result names the flow and scorecard version, gives the share of the flow's total weight that has results, the earned, checked and total weight per tier, and, when the cap applies, which of the three reasons triggered it and which checks caused it. Show the checked share beside the score: a quick audit that couldn't check half its weight can still score 100.

## Sources

Sources live in `sources.ts`, each with the date someone last read the page and confirmed it still says what the checks rely on. A G1 or G2 check needs at least one Google source, and an E check a Google or answer-engine source. The unit tests fail when a scored check has no such source, or when one of its sources was last verified more than 180 days ago, and print a warning after 90. To clear either, re-read the page, update the check if Google changed its guidance, and set `verified` to the day you checked.

## Parked checks

A check whose evidence isn't strong enough to score yet stays in the catalog with `parked` set to the reason. It runs and is shown, but weighs nothing and isn't held to the source rules. `pricing`, `service-page-coverage` and `facts-on-site` are parked until they have sources that test the practice directly, not just general GEO research. Unparking one changes the score, so it bumps the catalog version.

## Catalog version

Scores from different catalog versions are never compared; re-score the older audit's stored results instead. Bump `CATALOG_VERSION` for any change to a check's tier, weight, scope, flows, upstream mapping, parking or logic. The tests fingerprint the scoring fields of the catalog, so a change to any of them fails until the version is bumped and the new fingerprint recorded next to it; a change to check logic alone has no fingerprint and needs the bump by hand.

## Metadata

Upstream's `metadata` check fails pages for missing Open Graph tags, which Google doesn't read. `splitMetadata` replaces its result with `metadata` (G2: title, meta description, canonical) and `metadata-social` (O: `og:image`, `og:type` and `<html lang>`). `lang` is optional because Google detects a page's language from its visible content.
