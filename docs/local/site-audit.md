# Site audit check catalog

The site readiness score (ADR-34) rests on one catalog, `packages/service/src/local/site-audit/catalog.ts`. Every check the audit can report has an entry there: its tier and weight, whether it's judged per site or per page, the flows it runs in (`quick` for prospects, `full` for clients), its fix text and effort, and the sources it rests on. Entries that score an upstream `@workspace/site-audit` result name it in `upstream`.

| Tier | Meaning | Weight |
|---|---|---|
| G1 | Google requirement | 3 |
| G2 | Google recommendation | 2 |
| E | Documented by another answer engine or for AI agents | 1 |
| I | Industry practice with published evidence | 1 |
| O | Optional, or ignored by Google. Shown, never scored | 0 |

## Sources

Sources live in `sources.ts`, each with the date someone last read the page and confirmed it still says what the checks rely on. A G1 or G2 check needs at least one Google source, and an E check a Google or answer-engine source. The unit tests fail when a scored check has no such source, or when one of its sources was last verified more than 180 days ago, and print a warning after 90. To clear either, re-read the page, update the check if Google changed its guidance, and set `verified` to the day you checked.

## Parked checks

A check whose evidence isn't strong enough to score yet stays in the catalog with `parked` set to the reason. It runs and is shown, but weighs nothing and isn't held to the source rules. `pricing`, `service-page-coverage` and `facts-on-site` are parked until they have sources that test the practice directly, not just general GEO research. Unparking one changes the score, so it bumps the catalog version.

## Catalog version

Scores from different catalog versions are never compared. Bump `CATALOG_VERSION` for any change to a check's tier, weight, scope, flows, upstream mapping, parking or logic. The tests fingerprint the scoring fields of the catalog, so a change to any of them fails until the version is bumped and the new fingerprint recorded next to it; a change to check logic alone has no fingerprint and needs the bump by hand.

## Metadata

Upstream's `metadata` check fails pages for missing Open Graph tags, which Google doesn't read. `splitMetadata` replaces its result with `metadata` (G2: title, meta description, canonical) and `metadata-social` (O: `og:image`, `og:type` and `<html lang>`). `lang` is optional because Google detects a page's language from its visible content.
