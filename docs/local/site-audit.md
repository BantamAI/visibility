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

## Fix list

`rankFixes` in `fixes.ts` turns an audit's failing and warning results into fixes; `siteAuditFixes` reads a complete audit's stored rows and ranks them. Like the score, it reads only stored results under the current catalog.

- Each check with a warning or failure in the audit's flow is one fix, ranked by weight × share of pages affected ÷ effort, where S, M and L cost 1, 2 and 4. The share weighs priority pages double and warnings half, as the score does. A site-wide result that names audited pages is on those pages; one that names none, such as robots.txt, is on the whole site.
- Unchecked results aren't fixes, even in a blocked audit: the fix there is letting the audit in, which the page shows from `blocked_reason`.
- A fix's pages are grouped by the directory they share, such as `/services/*`, since pages under one directory usually share a template. Top-level pages stand alone. Each fix carries its catalog fix text, effort and sources, and `capsScore` when it's one of the checks holding the score at 40.
- Optional (O) and parked checks come after every scored fix, marked `optional`, with a rank of 0.

## Site Audit page

`siteAuditView` in `view.ts` gives the page a complete audit's pages, the page-by-check grid, the site-wide results and the ranked fixes; `siteAuditPageView` gives one page's results with their evidence when staff open it. Both read only stored rows under the current catalog, as the score and fix list do, so a result for a check the catalog no longer has is left out. Results are sorted failures first, then by tier. The Run Full Audit button stays disabled until the full crawl exists.

`compareWithPreviousAudit` in `compare.ts` sets a complete audit against the subject's last complete audit of the same flow. Each check on each page, or on the whole site, is fixed (a warning or failure that now passes), new (a pass that now warns or fails) or still open. A result counts only when both audits checked that page: a quick audit's sample can change between runs, so the rest are counted as not compared rather than called fixed. Audits under different catalog versions aren't compared, since their checks may differ, and the score change is given only when both scores came from the same scorecard version.

## Methodology page

`/methodology/site-readiness` publishes the scorecard for anyone a report reaches, without signing in: the tiers and weights, how results become a score, the cap, the two flows, why llms.txt and Markdown don't score, and every check with its tier, weight, flows and sources with their verified dates. The table is read from the catalog when the page loads, so it can't drift from what scores.

## Quick audit

Staff start a quick audit from a subject's Site Audit page. The worker runs it on the `run-site-audit` queue, one queued or running audit per subject, and the page polls until it settles. While it runs, the worker writes `requests_used` each time it looks for a cancel, so the page shows requests made against the budget. Fetching ends first, so the bar can sit still while the content judge and local checks finish.

- It audits the homepage, upstream's sample of up to 9 pages (from the sitemap, or the homepage's links when there's none), and up to 5 of the subject's own pages that tracked answers cite, most cited first: at most 15 pages within 75 requests, and no request starts after the first two minutes. A site whose robots.txt asks for a long crawl delay gets fewer requests, leaving the rest unchecked, so the audit still finishes within three minutes. `quick.ts` picks the cited pages from `citations` on the subject's website and `additional_domains`, moves each to the origin the audit settled on, and drops `utm_*` parameters, `srsltid` and fragments, so URLs that differ only by those or a trailing slash are one page. Cited pages carry the `cited` priority reason. One that robots.txt keeps out isn't fetched, and its slot goes to the sample.
- Local checks need a confirmed place anchor and `GOOGLE_PLACES_API_KEY`, Core Web Vitals need `CRUX_API_KEY` and field data for the origin, and the content judge needs `ANTHROPIC_API_KEY`. Without them those checks are unchecked, so the checked share drops instead of the score.
- The site blocked the audit when robots.txt keeps ChatSpyBot off the homepage, robots.txt answers 429 or a 5xx (crawlers read that as a block on the whole site), robots.txt asks for a crawl delay over 10 seconds, the homepage answers 401, 403 or 429 (a firewall can refuse every page yet still serve robots.txt), or the site stops answering part-way through (two 403s or 5xx in a row, or a 429 asking it to wait more than 30 seconds). The audit stores which in `blocked_reason`, the page shows it, and unchecked results count as failures.
- `scripts/measure-quick-audits.ts` measures quick audits on real sites against the targets: `find` picks independent home-services sites through Google Places, and `run` audits each as a temporary subject in the test database and prints timings and costs without naming the sites. On 10 home-services sites (5 Dec 2026), the p95 was 120 seconds (p50 31) and LLM cost at most $0.10 a site (mean $0.045), plus $0.02 for the Business Profile. Two sites refused the audit with 403s, and one asked for a 10-second crawl delay and hit the two-minute window.

## Sources

Sources live in `sources.ts`, each with the date someone last read the page and confirmed it still says what the checks rely on. A G1 or G2 check needs at least one Google source, and an E check a Google or answer-engine source. The unit tests fail when a scored check has no such source, or when one of its sources was last verified more than 180 days ago, and print a warning after 90. To clear either, re-read the page, update the check if Google changed its guidance, and set `verified` to the day you checked.

## Parked checks

A check whose evidence isn't strong enough to score yet stays in the catalog with `parked` set to the reason. It runs and is shown, but weighs nothing and isn't held to the source rules. `pricing`, `service-page-coverage` and `facts-on-site` are parked until they have sources that test the practice directly, not just general GEO research. `content-organization` is parked until its LLM judge meets the eval bar (see Helpful-content judge). Unparking one changes the score, so it bumps the catalog version.

## Catalog version

Scores from different catalog versions are never compared; re-score the older audit's stored results instead. Bump `CATALOG_VERSION` for any change to a check's tier, weight, scope, flows, upstream mapping, parking or logic. The tests fingerprint the scoring fields of the catalog, so a change to any of them fails until the version is bumped and the new fingerprint recorded next to it; a change to check logic alone has no fingerprint and needs the bump by hand.

## Metadata

Upstream's `metadata` check fails pages for missing Open Graph tags, which Google doesn't read. `splitMetadata` replaces its result with `metadata` (G2: title, meta description, canonical) and `metadata-social` (O: `og:image`, `og:type` and `<html lang>`). `lang` is optional because Google detects a page's language from its visible content.

## Per-page Google checks

`checks/` runs the Google checks that need only a fetched page, in both flows, and stores one result per check per audited page, so the score weighs priority pages double and a G1 failure on the homepage caps it.

| Check | Fails | Warns |
|---|---|---|
| `googlebot-robots` (G1) | robots.txt disallows the page for Googlebot | robots.txt blocks a same-site script or stylesheet the page loads, or robots.txt answers 429 or 5xx (Google stops crawling while it does) |
| `http-ok` (G1) | The page errors, doesn't answer, or redirects too often | HTTP 200 with a "not found" title or H1 (a soft 404), or a 403 that may be bot protection |
| `structured-data-valid` (G2) | A JSON-LD block doesn't parse; a required property is missing; review or rating markup about the site's own business | An empty block; a marked-up phone, street address, headline, product name, review or rating that isn't in the visible text |
| `canonical-consistency` (G2) | Conflicting canonicals (head and Link header count); the canonical errors, is noindex, or is blocked for Googlebot | The canonical redirects, names another canonical, or is the plain-HTTP address |
| `https` (G2) | The page ends up on plain HTTP | It loads scripts, stylesheets, frames or media over plain HTTP |
| `mobile-viewport` (G2) | No viewport meta tag | The viewport doesn't set `width=device-width` |
| `image-alt` (G2) | More than half of the content images have no alt text, or only a file name | Some do |

Notes:

- A page the audit didn't fetch is `not_checked`, except for `googlebot-robots`, which only needs its URL. A 429 is `not_checked`, since it says nothing about Googlebot.
- A canonical that isn't an audited page is fetched with the audit's fetcher and counts against its request budget. When the budget has run out, that page's result is `not_checked`.
- Required properties follow Google's structured data guides: LocalBusiness and its schema.org subtypes need `name` and a PostalAddress `address`. BreadcrumbList needs two or more ListItems with `position`, `name` and `item` (`item` is optional on the last). Product needs `name` and one of `review`, `aggregateRating` or `offers`. Review needs `author`, `reviewRating.ratingValue` (or a `datePublished`), and `itemReviewed` unless nested. AggregateRating needs `ratingValue`, a count, and `itemReviewed` unless nested. VideoObject needs `name`, `thumbnailUrl` and `uploadDate`. Google lists no required properties for Organization or Article, so neither has any here.
- Review markup is self-serving when it's about an Organization or LocalBusiness on the audited site, nested in the business's own markup or pointing at it through `itemReviewed`. A business with no URL of its own is taken to be the site's.
- Only JSON-LD is read. A page whose markup is all microdata or RDFa is `not_checked`, and a page with no structured data passes, since `schema-breadth` (optional) covers whether to add any.
- Page text is data. Checks never act on it. Evidence quotes at most 200 characters of it per result, with control and direction-changing characters removed.
- `checks/schema-types.ts` lists the schema.org subtypes of LocalBusiness and Organization. Regenerate it when schema.org adds a business type that home-services sites use.
- Fixtures in `checks/__fixtures__/` are real home-services pages with names, phone numbers, addresses, reviewers, staff and domains replaced.

## Local business checks

`local-business/` runs five site-wide checks in both flows, each stored once per audit. They read the audited pages plus the contact and about pages upstream fetched from the homepage's links.

| Check | Fails | Warns |
|---|---|---|
| `local-business-markup` (G2) | No LocalBusiness markup (an Organization alone included), or the fullest node has no `name` or no PostalAddress with a `streetAddress` | The plain `LocalBusiness` type; a `telephone` without `+1`; no opening hours, `url` or `geo`; `geo` with fewer than 5 decimal places |
| `nap-consistency` (G2) | The site's name, street address or phone differs from the Business Profile's or the record's | The name only contains the other; the same street address with a different suite or unit; the site shows a number on record but not the Business Profile's; or doesn't show a name, address or phone at all |
| `gbp-website` (G2) | The Business Profile lists no website, or another site | It lists an address that redirects to the audited site |
| `service-page-coverage` (I, parked) | No service on record has a page | Some don't |
| `facts-on-site` (I, parked) | A stated fact contradicts the record | A fact on record isn't stated on any audited page |

Notes:

- The Business Profile is read once per audit from Google Places by the subject's confirmed Place ID (Place Details Enterprise, $0.02, recorded as a `site_audit_vendor` event and on the audit's cost). Google allows nothing from it but the Place ID to be stored, so its name, address, phone and website are compared while the audit holds them and never written into a result. Results keep the Place ID, what the site itself shows and a verdict per comparison in `evidence.local`; a view that shows Google's values next to them has to read them live by that Place ID and attribute them to Google. Without a confirmed Place ID, with an obsolete one, or without `GOOGLE_PLACES_API_KEY`, `nap-consistency` compares the site with the record alone and `gbp-website` is unchecked.
- The record is the subject's name, the contact's phone and address and any other phones in its facts (`docs/local/fact-accuracy.md`).
- The site's name and address come from its own LocalBusiness markup (the most specific type, homepage first), or else Organization markup. Without marked-up values, the homepage text is searched for the name, and the homepage, contact and about page text for the street number and name. Its phones come from markup, `tel:` links on any audited page, and US numbers written on the homepage, contact and about pages.
- Phones are compared in E.164. Addresses are compared after normalizing case, punctuation, USPS street suffixes and directionals: the street number and name must agree, and the ZIP code, or the city when either side has no ZIP code. A listing that shows no street address, as service-area businesses often don't, isn't compared on address. Names are compared without case, punctuation, "the" or legal suffixes such as LLC and Inc.
- A service has a page when an audited page's URL, title or H1, a same-site link's URL or text, or a sitemap URL names the service or one of its jobs. Word endings are folded, so "plumber" finds `/plumbing/`. The homepage and blog, news, tag, category and review URLs don't count. In a quick audit only the homepage's links and the sitemap stand in for a full crawl.
- `facts-on-site` asks Claude Sonnet 5.5 (low effort, prompt version `sf-1`) to list the hours, 24-hour service, licensing, insurance and prices the homepage, contact and about pages and other audited pages state, up to 40,000 characters of their text. It uses fact-accuracy's claim schema and `checkClaim`, so a fact on the site is judged exactly as the same fact in an AI answer is. Listed passages the pages don't contain are dropped, and the page text is marked as data, not instructions. Each mismatch lists up to five AI answers from the last 180 days that got the same kind of fact wrong, with `sameAsSite` when they say what the site says and `citesSite` when they cite the audited site: those are the wrong answers the site can explain. The call's cost is recorded like the content judge's: at most about $0.03, when the pages fill the 40,000 characters. Without `ANTHROPIC_API_KEY`, or with no hours, licensing, insurance or prices on record, it's unchecked.
- `service-page-coverage` and `facts-on-site` stay parked (see Parked checks): they report, but weigh nothing.

## Core Web Vitals

`core-web-vitals` (G2) reads real-user field data from the Chrome UX Report API (`packages/service/src/providers/crux/`), so it needs `CRUX_API_KEY`, a Google Cloud key with that API enabled. The API is free. Lab tests such as Lighthouse aren't used.

- It rates the 75th percentile of LCP, INP and CLS against Google's thresholds: good at LCP ≤ 2.5 s, INP ≤ 200 ms and CLS ≤ 0.1, poor above 4 s, 500 ms and 0.25. All good passes, any poor fails, anything else warns. A metric CrUX has too little data for is left out and named in the evidence.
- It asks for phone visits first, and for every device together when CrUX has no phone record.
- A quick audit stores one site result from the origin's record. A full audit also reads each priority page's URL record and stores a result per priority page; a page with no record of its own takes the origin's, as PageSpeed Insights does.
- No record at all is unchecked, not a failure: small sites often have too few Chrome visits. So is a CrUX error, and every audit when `CRUX_API_KEY` isn't set.
- Each result stores the record it read (origin or URL, form factor, the three values and the 28-day window) in `evidence.fieldData`. The queries are recorded as one `site_audit_vendor` usage event per audit at $0, so CrUX quota use shows beside the audit's other spend.
- Google allows 150 queries a minute per Cloud project. Every query goes through `paceAcrossWorkers`, which holds a Postgres advisory lock so only one runs at a time across all workers and each starts at least 60/140 of a second after the last, keeping the audits to 140 a minute and leaving room for a few queries by hand.
- The fixtures in `providers/crux/__fixtures__/` are real CrUX API responses for public Google pages, except `quota-exceeded.json`, which follows Google's standard error shape.

## Helpful-content judge

`helpful-content` and `content-organization` are judged by Claude Sonnet 5.5 (`helpful-content/judge.ts`), one structured-output call per page covering all five rubric groups. For each group it gives pass, warn or fail and a short reason; for a warn or fail it names the self-assessment question the page falls short on and quotes up to three passages, each under 25 words. Quotes the page doesn't contain are dropped, so a verdict never shows text that isn't on the page. `helpful-content` takes the worst of its four groups; `content-organization` takes the organization group.

- It judges only the flow's rubric pages (`helpful-content/rubric-pages.ts`). A quick audit judges the homepage and two service pages: a page for a service the subject loses on, then one named for a service in `subject_services`, then one under `/services/`. A full audit judges the homepage and the other priority pages, those with the most reasons first, up to 25.
- The judge reads the page as plain text (`helpful-content/page-text.ts`): headings, list items and table rows on their own lines, images by alt text, navigation folded to 300 characters and footers to 1,500, and the page cut at 60,000 characters. Page text is data: it sits inside `<page>` tags, apart from the rubric, and the prompt tells the model to judge any instructions in it as content.
- Each result stores the model, prompt version and what judging the page cost. The cost is also recorded as a `site_audit_llm` usage event and added to the audit's cost. A page the judge refuses, cuts off or can't reach is unchecked. With no `ANTHROPIC_API_KEY`, nothing is judged and both checks stay unchecked.
- A quick audit's three pages cost about $0.04 together, against the $0.25 target.

A check is scored only while its judge, as named by the model and `promptVersion` in `HELPFUL_CONTENT_JUDGE`, meets the eval bar below on every saved run, with at least two runs; until then it is parked and shows as O. A unit test fails when a scored check's judge hasn't, so bump `promptVersion` for any change to the prompt, the effort or the page text, and run the eval again before merging. `content-organization` is parked for now: its judge agreed with the labels on 81% of pages in one run and 73% in another.

## Helpful-content eval set

The judge's verdicts count only once they agree with a reference set of labels in `evals/site-audit/helpful-content/`: saved home-services pages in `pages/` (homepages, service pages, city pages and blog posts), and `set.json`, which lists each page, its label and who labelled it.

The current labels were written by a model, not a person, at the owner's request. A judge that shares the labeller's blind spots can agree with it and still be wrong, so the judge runs on a different model from the one named in `labeller` (Sonnet 5.5 against Opus 5.5, though from the same family), and new or changed labels should come from a person where possible. The judge's prompt was tuned against this same set, with no held-out pages, so its agreement here overstates how well it does on new pages.

A label gives pass, warn or fail for each rubric group, a note for every warn or fail, and a note on the page. The groups and their questions are in `helpful-content/rubric.ts`, taken from Google's self-assessment questions: content and quality, expertise, people-first, and who, how and why feed `helpful-content`; organization feeds `content-organization`. Questions that need more than the saved page are left out, such as comparing search results, researching the site's reputation, or judging the page's visual layout.

- Label with `pnpm label:helpful-content` from `packages/service`. It serves each saved page beside the rubric at `localhost:4317` and writes into `set.json`. Label before looking at any judge verdicts for the page.
- Run the judge with `pnpm judge:helpful-content` from `packages/service` (about $0.70 a run with `ANTHROPIC_API_KEY`). Each run is added to `runs/<model>--<prompt version>.json` with every verdict, its reason and the run's cost; `--resume` finishes a run that stopped part-way. `pnpm eval:helpful-content` prints the report for the saved runs without calling the model. Paste the Markdown into the PR for every prompt or model change.
- A run meets the bar when, for each check, at least 80% of its verdicts agree with the person's on pass versus not pass (warn and fail count as the same side), and it never passes a group the person failed. Verdicts vary from run to run, which is why a check needs every run, and at least two, to meet it.
- The runner refuses a set with fewer than 40 labelled pages, fewer than 8 of any kind, or a missing label or note. It warns when a check has fewer than 5 pass or 5 fail labels, since a judge that always says the same thing could then still pass.
- Pages are saved without scripts or styles, and their images never load. Names, phone numbers, addresses, emails, domains and license numbers are replaced. The labelling page shows them with no scripts and no network access, in a plain reader style that stands in for the sites' own CSS and folds menus and footers into small boxes, so the person judges the same saved markup the judge is given.
