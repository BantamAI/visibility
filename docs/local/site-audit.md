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
- A fix's pages are grouped by template. Pages the audit matched by layout (see Site-wide crawl checks) are grouped first, labelled with their shared directory when they have one and otherwise with the template's first page (`layoutOf`). The rest are grouped by the directory they share, such as `/services/*`. Top-level pages stand alone. Each fix carries its catalog fix text, effort and sources, and `capsScore` when it's one of the checks holding the score at 40.
- Optional (O) and parked checks come after every scored fix, marked `optional`, with a rank of 0.

## Site Audit page

`siteAuditView` in `view.ts` gives the page a complete audit's pages, the page-by-check grid, the site-wide results and the ranked fixes; `siteAuditPageView` gives one page's results with their evidence when staff open it. Both read only stored rows under the current catalog, as the score and fix list do, so a result for a check the catalog no longer has is left out. Results are sorted failures first, then by tier. For a full audit the page also says how many URLs the crawl found and why it skipped the ones it didn't audit.

`compareWithPreviousAudit` in `compare.ts` sets a complete audit against the subject's last complete audit of the same flow. Each check on each page, or on the whole site, is fixed (a warning or failure that now passes), new (a pass that now warns or fails) or still open. A result counts only when both audits checked that page: a quick audit's sample can change between runs, so the rest are counted as not compared rather than called fixed. Audits under different catalog versions aren't compared, since their checks may differ, and the score change is given only when both scores came from the same scorecard version.

## API and MCP

`/api/v1/brands/{brandId}/site-audits` starts an audit (`POST`, `write` scope, answering `202` with the queued audit) and lists a brand's audits newest first. Under it, `{auditId}` is one audit's status and score, `/cancel` stops a queued or running one (`POST`, `write` scope), `/fixes` its ranked fix list, `/pages` its audited pages with each page-level check's status, `/pages/{pageId}` one page's results with evidence, and `/site-results` its site-wide results. The MCP tools `start_site_audit`, `cancel_site_audit`, `list_site_audits`, `get_site_audit`, `get_site_audit_fixes`, `get_site_audit_pages`, `get_site_audit_page` and `get_site_audit_site_results` answer the same from the same code (`apps/web/src/server/site-audit-core.ts`). Both run in `withAgency()` and read each audit inside `withSubject()` for the brand in the path, so an audit or page id from another brand is a `404`. Results before an audit completes are a `409`, as are cancelling one that has already settled and starting one while the brand has one queued or running, or has no website. The operations are documented in `packages/service/src/api/v1/openapi.yaml`, which `apps/web/src/lib/api/openapi.ts` merges into the served `/api/v1/openapi.json`; a path, component or tag that clashes with upstream's fails at load. Re-checks of a fix's pages are left out of the list, as they are on the Site Audit page, but can still be read by id.

## Methodology page

`/methodology/site-readiness` publishes the scorecard for anyone a report reaches, without signing in: the tiers and weights, how results become a score, the cap, the two flows, why llms.txt and Markdown don't score, and every check with its tier, weight, flows and sources with their verified dates. The table is read from the catalog when the page loads, so it can't drift from what scores.

## Quick audit

Staff start a quick audit from a subject's Site Audit page. The worker runs it on the `run-site-audit` queue, one queued or running audit per subject, and the page polls until it settles. While it runs, the worker writes `requests_used` each time it looks for a cancel, so the page shows requests made against the budget. Fetching ends first, so the bar can sit still while the content judge and local checks finish.

- It audits the homepage, upstream's sample of up to 9 pages (from the sitemap, or the homepage's links when there's none), and up to 5 of the subject's own pages that tracked answers cite, most cited first: at most 15 pages within 75 requests, and no request starts after the first two minutes. A site whose robots.txt asks for a long crawl delay gets fewer requests, leaving the rest unchecked, so the audit still finishes within three minutes. `quick.ts` picks the cited pages from `citations` on the subject's website and `additional_domains`, moves each to the origin the audit settled on, and drops `utm_*` parameters, `srsltid` and fragments, so URLs that differ only by those or a trailing slash are one page. Cited pages carry the `cited` priority reason. One that robots.txt keeps out isn't fetched, and its slot goes to the sample.
- Local checks need a confirmed place anchor and `GOOGLE_PLACES_API_KEY`, Core Web Vitals need `CRUX_API_KEY` and field data for the origin, and the content judge needs `ANTHROPIC_API_KEY`. Without them those checks are unchecked, so the checked share drops instead of the score.
- The site blocked the audit when robots.txt keeps ChatSpyBot off the homepage, robots.txt answers 429 or a 5xx (crawlers read that as a block on the whole site), robots.txt asks for a crawl delay over 10 seconds, the homepage answers 401, 403 or 429 (a firewall can refuse every page yet still serve robots.txt), or the site stops answering part-way through (two 403s or 5xx in a row, or a 429 asking it to wait more than 30 seconds). The audit stores which in `blocked_reason`, the page shows it, and unchecked results count as failures.
- `scripts/measure-quick-audits.ts` measures quick audits on real sites against the targets: `find` picks independent home-services sites through Google Places, and `run` audits each as a temporary subject in the test database and prints timings and costs without naming the sites. On 10 home-services sites (5 Dec 2026), the p95 was 120 seconds (p50 31) and LLM cost at most $0.10 a site (mean $0.045), plus $0.02 for the Business Profile. Two sites refused the audit with 403s, and one asked for a 10-second crawl delay and hit the two-minute window.

## Full audit

Staff start a full audit from the same page, and set the subject's page limit under Settings → Site Audit (`site_audit_settings`; 500 by default, from 50 to 2,000). The audit plans that many pages and three requests a page.

- It runs as a chain of jobs on the `run-site-audit` queue. The first does everything a quick audit does, with up to 24 cited pages instead of 5, so the content judge has the full flow's priority pages. It then reads every sitemap robots.txt declares (or `/sitemap.xml`), every child of every sitemap index, and the links on the pages it audited, and records each same-site URL in `site_audit_crawl_urls` with how it was found and its depth. Each later job crawls from there for at most 10 minutes and sends the next.
- The crawl is breadth-first: lower depth first, then discovery order. Legal, careers and translated pages, as upstream's sampler spots them, wait until nothing else is pending. Each page fetched gets the per-page Google checks. Upstream's site-wide checks come from the first job's sample; `duplicate-content`, `internal-links` and `sitemap-coverage` run over every crawled page once the crawl is done (see Site-wide crawl checks).
- It fetches through upstream's `Fetcher`, so robots.txt for ChatSpyBot, `Crawl-delay` (up to 10 seconds) and the 1-second minimum gap hold, and a host that answers two 403s or 5xx in a row, or asks it to wait more than 30 seconds, is stopped. Each job reads robots.txt again before crawling.
- Pages, their results and the frontier are saved every 10 pages in one transaction, so a job that dies costs at most those 10 fetches. The job holds the audit through `leased_until`, extended each time it looks for a cancel; its pg-boss heartbeat lets a retry take the audit up once the lease runs out. An audit no job has touched for an hour (`heartbeat_at`) is failed as lost, however long it has run.
- Every URL found ends fetched or skipped with a reason: `non-html` (by extension, before fetching, or by content type), `robots`, `translation` or `boilerplate` (left when the page limit ran out), `page-limit`, `budget`, `crawl-delay` or `host-stopped`. The crawl records at most ten URLs per page of the limit.
- A site that blocks the first job's audit isn't crawled, and the audit completes as blocked.

### Monthly full audits

Staff turn on Run Every Month under Settings → Site Audit (`site_audit_settings.monthly_full_audit`). The hourly `start-scheduled-site-audits` job queues a full audit, with trigger `schedule`, for each subject that has it on and whose last full audit was queued, run or completed 30 days or more ago. A full audit started by hand counts, so it pushes the next one back. An audit that failed or was cancelled holds the next try back for 24 hours. A subject that's paused, has no website or already has an audit running is skipped until a later hour.

The audit spends from the run planner's monthly budget (`docs/local/run-planner.md`). It's budgeted at the full flow's $3 LLM target, or at what the subject's last full audit cost when that was more. Monthly audits can't be turned on, and a due audit isn't started, while the budget can't cover it alongside the enabled run schedule. A held-back audit is logged and sent to Sentry with the reason.

The Site Audit page compares each audit with the subject's last complete audit of the same flow, so a monthly audit shows what was fixed, what's new and what's still open since the one before.

### Re-checks of fixes

A fix marked done is audited again after its re-check delay, by a quick audit of its pages or by the next full audit, depending on its check (`docs/local/action-log.md`). A re-check audit stores its pages in `site_audits.focus` and is left out of the audit history.

## Sources

Sources live in `sources.ts`, each with the date someone last read the page and confirmed it still says what the checks rely on. A G1 or G2 check needs at least one Google source, and an E check a Google or answer-engine source. The unit tests fail when a scored check has no such source, or when one of its sources was last verified more than 180 days ago, and print a warning after 90. To clear either, re-read the page, update the check if Google changed its guidance, and set `verified` to the day you checked.

## Parked checks

A check whose evidence isn't strong enough to score yet stays in the catalog with `parked` set to the reason. It runs and is shown, but weighs nothing and isn't held to the source rules. `pricing`, `service-page-coverage` and `facts-on-site` are parked until they have sources that test the practice directly, not just general GEO research. `content-organization` is parked until its LLM judge meets the eval bar (see Helpful-content judge), and `doorway-risk` until its judge meets the doorway eval bar (see Doorway risk). Unparking one changes the score, so it bumps the catalog version.

## Catalog version

Scores from different catalog versions are never compared; re-score the older audit's stored results instead. Bump `CATALOG_VERSION` for any change to a check's tier, weight, scope, flows, upstream mapping, parking or logic. The tests fingerprint the scoring fields of the catalog, so a change to any of them fails until the version is bumped and the new fingerprint recorded next to it; a change to check logic alone has no fingerprint and needs the bump by hand.

## Every check

<!-- check-list:start -->
Generated from catalog version 7 by `pnpm --filter @workspace/service docs:site-audit`; don't edit it by hand.

| Check | Tier | Weight | Flows (scope) | Sources, last verified |
|---|---|---|---|---|
| `noindex` Pages Not Hidden From Search | G1 | 3 | quick (page), full (page) | [Google Search technical requirements](https://developers.google.com/search/docs/essentials/technical) 2026-12-02<br>[Google: robots meta tag, data-nosnippet and X-Robots-Tag](https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag) 2026-10-09<br>[Google: AI features and your website](https://developers.google.com/search/docs/appearance/ai-features) 2026-10-09 |
| `snippet-directives` Snippets Allowed | G1 | 3 | quick (page), full (page) | [Google: AI features and your website](https://developers.google.com/search/docs/appearance/ai-features) 2026-10-09<br>[Google: robots meta tag, data-nosnippet and X-Robots-Tag](https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag) 2026-10-09<br>[Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `content-public` Content Without Signing In | G1 | 3 | quick (page), full (page) | [Google Search technical requirements](https://developers.google.com/search/docs/essentials/technical) 2026-12-02<br>[Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `hidden-instructions` No Hidden Instructions to AI | G1 | 3 | quick (page), full (page) | [Google spam policies](https://developers.google.com/search/docs/essentials/spam-policies) 2026-12-02 |
| `googlebot-robots` Googlebot Allowed | G1 | 3 | quick (page), full (page) | [Google Search technical requirements](https://developers.google.com/search/docs/essentials/technical) 2026-12-02<br>[Google: how Google interprets robots.txt](https://developers.google.com/search/docs/crawling-indexing/robots/robots_txt) 2026-10-09<br>[Google: JavaScript SEO basics](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics) 2026-10-09 |
| `http-ok` Pages Load | G1 | 3 | quick (page), full (page) | [Google Search technical requirements](https://developers.google.com/search/docs/essentials/technical) 2026-12-02<br>[Google: how HTTP status codes affect Google's crawlers](https://developers.google.com/search/docs/crawling-indexing/http-network-errors) 2026-12-03 |
| `gen-ai-inclusion` Included in Search Generative AI | G1 | 3 | full (site) | [Search Console Help: Search generative AI control](https://support.google.com/webmasters/answer/16908024) 2026-12-02 |
| `gsc-indexed` Indexed by Google | G1 | 3 | full (page) | [Google Search technical requirements](https://developers.google.com/search/docs/essentials/technical) 2026-12-02<br>[Google: consolidate duplicate URLs](https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls) 2026-10-09<br>[Search Console API usage limits](https://developers.google.com/webmaster-tools/limits) 2026-12-02 |
| `doorway-risk` No Doorway Pages | G1 | 0 (parked: Judged by an LLM that hasn't yet kept its false-positive rate under 10% on every run of the doorway eval. Scored once it does.) | full (site) | [Google spam policies: doorway abuse](https://developers.google.com/search/docs/essentials/spam-policies#doorways) 2026-12-05<br>[Google spam policies: scaled content abuse](https://developers.google.com/search/docs/essentials/spam-policies#scaled-content) 2026-12-05<br>[Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `robots-valid` Valid robots.txt | G2 | 2 | quick (site), full (site) | [Google: how Google interprets robots.txt](https://developers.google.com/search/docs/crawling-indexing/robots/robots_txt) 2026-10-09<br>[RFC 9309: Robots Exclusion Protocol](https://www.rfc-editor.org/rfc/rfc9309.html) 2026-10-09 |
| `redirect-hygiene` Clean Redirects | G2 | 2 | quick (page), full (page) | [Google: site moves with URL changes](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes) 2026-10-09 |
| `alternate-domains` Alternate Domains Redirect Cleanly | G2 | 2 | quick (site), full (site) | [Google: consolidate duplicate URLs](https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls) 2026-10-09<br>[Google: site moves with URL changes](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes) 2026-10-09 |
| `not-found` Real 404 Pages | G2 | 2 | quick (site), full (site) | [Google: how HTTP status codes affect Google's crawlers](https://developers.google.com/search/docs/crawling-indexing/http-network-errors) 2026-12-03<br>[Google: site moves with URL changes](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes) 2026-10-09 |
| `sitemap` Sitemap | G2 | 2 | quick (site), full (site) | [Google: build and submit a sitemap](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap) 2026-10-09 |
| `sitemap-lastmod` Sitemap Last-Modified Dates | G2 | 2 | quick (site), full (site) | [Google: build and submit a sitemap](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap) 2026-10-09 |
| `json-ld-organization` Organization Structured Data | G2 | 2 | quick (site), full (site) | [Google: organization structured data](https://developers.google.com/search/docs/appearance/structured-data/organization) 2026-10-09 |
| `json-ld-sameas` Entity Links (sameAs) | G2 | 2 | quick (site), full (site) | [Google: organization structured data](https://developers.google.com/search/docs/appearance/structured-data/organization) 2026-10-09 |
| `trust-pages` About, Contact, and Privacy Pages | G2 | 2 | quick (site), full (site) | [Google: creating helpful, reliable, people-first content](https://developers.google.com/search/docs/fundamentals/creating-helpful-content) 2026-12-02 |
| `document-structure` Document Structure | G2 | 2 | quick (page), full (page) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `content-freshness` Content Freshness | G2 | 2 | quick (page), full (page) | [Google: publication dates](https://developers.google.com/search/docs/appearance/publication-dates) 2026-10-09<br>[Google: build and submit a sitemap](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap) 2026-10-09 |
| `authorship` Article Authors | G2 | 2 | quick (page), full (page) | [Google: creating helpful, reliable, people-first content](https://developers.google.com/search/docs/fundamentals/creating-helpful-content) 2026-12-02<br>[Google: article structured data](https://developers.google.com/search/docs/appearance/structured-data/article) 2026-10-09 |
| `metadata` Page Titles, Descriptions, and Canonicals | G2 | 2 | quick (page), full (page) | [Google: influencing your title links](https://developers.google.com/search/docs/appearance/title-link) 2026-12-03<br>[Google: control your snippets](https://developers.google.com/search/docs/appearance/snippet) 2026-12-03<br>[Google: consolidate duplicate URLs](https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls) 2026-10-09 |
| `structured-data-valid` Valid Structured Data | G2 | 2 | quick (page), full (page) | [Google: general structured data guidelines](https://developers.google.com/search/docs/appearance/structured-data/sd-policies) 2026-12-02<br>[Google: review snippet structured data](https://developers.google.com/search/docs/appearance/structured-data/review-snippet) 2026-12-02<br>[Google: local business structured data](https://developers.google.com/search/docs/appearance/structured-data/local-business) 2026-12-02 |
| `local-business-markup` Local Business Structured Data | G2 | 2 | quick (site), full (site) | [Google: local business structured data](https://developers.google.com/search/docs/appearance/structured-data/local-business) 2026-12-02 |
| `nap-consistency` Name, Address, and Phone Match | G2 | 2 | quick (site), full (site) | [Google Business Profile guidelines](https://support.google.com/business/answer/3038177) 2026-10-09<br>[Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02<br>[Google: local business structured data](https://developers.google.com/search/docs/appearance/structured-data/local-business) 2026-12-02 |
| `gbp-website` Business Profile Links to the Site | G2 | 2 | quick (site), full (site) | [Google Business Profile guidelines](https://support.google.com/business/answer/3038177) 2026-10-09<br>[Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `canonical-consistency` Consistent Canonicals | G2 | 2 | quick (page), full (page) | [Google: consolidate duplicate URLs](https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls) 2026-10-09 |
| `duplicate-content` No Duplicate Pages | G2 | 2 | full (site) | [Google: consolidate duplicate URLs](https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls) 2026-10-09<br>[Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `https` Secure Pages | G2 | 2 | quick (page), full (page) | [Google: page experience](https://developers.google.com/search/docs/appearance/page-experience) 2026-12-02 |
| `mobile-viewport` Mobile-Friendly Layout | G2 | 2 | quick (page), full (page) | [Google: mobile-first indexing best practices](https://developers.google.com/search/docs/crawling-indexing/mobile/mobile-sites-mobile-first-indexing) 2026-12-03<br>[Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02<br>[Google: page experience](https://developers.google.com/search/docs/appearance/page-experience) 2026-12-02 |
| `core-web-vitals` Core Web Vitals | G2 | 2 | quick (site), full (page) | [Google: page experience](https://developers.google.com/search/docs/appearance/page-experience) 2026-12-02<br>[web.dev: Web Vitals](https://web.dev/articles/vitals) 2026-12-02<br>[Chrome UX Report API](https://developer.chrome.com/docs/crux/api) 2026-12-02 |
| `image-alt` Image Alt Text | G2 | 2 | quick (page), full (page) | [Google: image SEO best practices](https://developers.google.com/search/docs/appearance/google-images) 2026-12-03 |
| `internal-links` Crawlable Internal Links | G2 | 2 | full (site) | [Google: SEO link best practices](https://developers.google.com/search/docs/crawling-indexing/links-crawlable) 2026-12-03 |
| `sitemap-coverage` Sitemap Lists Live Canonical Pages | G2 | 2 | full (site) | [Google: build and submit a sitemap](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap) 2026-10-09<br>[Google: consolidate duplicate URLs](https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls) 2026-10-09 |
| `helpful-content` Helpful, People-First Content | G2 | 2 | quick (page), full (page) | [Google: creating helpful, reliable, people-first content](https://developers.google.com/search/docs/fundamentals/creating-helpful-content) 2026-12-02<br>[Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `content-organization` Clearly Organized Content | G2 | 0 (parked: Judged by an LLM that hasn't yet agreed with the helpful-content eval labels on every run. Scored once it does.) | quick (page), full (page) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02<br>[Google: creating helpful, reliable, people-first content](https://developers.google.com/search/docs/fundamentals/creating-helpful-content) 2026-12-02 |
| `robots-ai-search` AI Search Crawlers Allowed | E | 1 | quick (site), full (site) | [OpenAI crawlers](https://developers.openai.com/api/docs/bots) 2026-10-09<br>[Anthropic: how site owners can block the crawler](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) 2026-10-09<br>[Perplexity crawlers](https://docs.perplexity.ai/guides/bots) 2026-10-09 |
| `robots-ai-user` AI User Agents Allowed | E | 1 | quick (site), full (site) | [OpenAI crawlers](https://developers.openai.com/api/docs/bots) 2026-10-09<br>[Anthropic: how site owners can block the crawler](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) 2026-10-09<br>[Perplexity crawlers](https://docs.perplexity.ai/guides/bots) 2026-10-09 |
| `bot-reachability` Reachable by AI Agents | E | 1 | quick (site), full (site) | [OpenAI crawlers](https://developers.openai.com/api/docs/bots) 2026-10-09<br>[Anthropic: how site owners can block the crawler](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) 2026-10-09<br>[Perplexity crawlers](https://docs.perplexity.ai/guides/bots) 2026-10-09<br>[web.dev: build agent-friendly websites](https://web.dev/articles/ai-agent-site-ux) 2026-10-09 |
| `content-no-js` Content Without JavaScript | E | 1 | quick (page), full (page) | [Google: JavaScript SEO basics](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics) 2026-10-09<br>[web.dev: build agent-friendly websites](https://web.dev/articles/ai-agent-site-ux) 2026-10-09 |
| `accessible-controls` Accessible Controls | E | 1 | quick (page), full (page) | [web.dev: build agent-friendly websites](https://web.dev/articles/ai-agent-site-ux) 2026-10-09 |
| `pricing` Pricing Page | I | 0 (parked: Its sources are general GEO research, not tests of this practice. Scored once it has direct evidence.) | quick (site), full (site) | [Aggarwal et al., GEO: Generative Engine Optimization (KDD 2024)](https://arxiv.org/abs/2311.09735) 2026-10-09<br>[Martinez, a critical survey of generative engine optimization (2023-2026)](https://arxiv.org/abs/2607.14035) 2026-10-09 |
| `service-page-coverage` A Page for Each Service | I | 0 (parked: Its sources are general GEO research, not tests of this practice. Scored once it has direct evidence.) | quick (site), full (site) | [Aggarwal et al., GEO: Generative Engine Optimization (KDD 2024)](https://arxiv.org/abs/2311.09735) 2026-10-09<br>[Martinez, a critical survey of generative engine optimization (2023-2026)](https://arxiv.org/abs/2607.14035) 2026-10-09 |
| `facts-on-site` Business Facts on the Site | I | 0 (parked: Its sources are general GEO research, not tests of this practice. Scored once it has direct evidence.) | quick (site), full (site) | [Aggarwal et al., GEO: Generative Engine Optimization (KDD 2024)](https://arxiv.org/abs/2311.09735) 2026-10-09<br>[Martinez, a critical survey of generative engine optimization (2023-2026)](https://arxiv.org/abs/2607.14035) 2026-10-09<br>[Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `metadata-social` Social and Language Metadata | O | 0 | quick (page), full (page) | [Google: managing multi-regional and multilingual sites](https://developers.google.com/search/docs/specialty/international/managing-multi-regional-sites) 2026-10-09 |
| `robots-ai-training` AI Training Crawlers | O | 0 | quick (site), full (site) | [Google common crawlers (Google-Extended)](https://developers.google.com/search/docs/crawling-indexing/google-common-crawlers) 2026-10-09<br>[OpenAI crawlers](https://developers.openai.com/api/docs/bots) 2026-10-09<br>[Anthropic: how site owners can block the crawler](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) 2026-10-09 |
| `schema-breadth` Page Structured Data | O | 0 | quick (page), full (page) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `citable-passages` Quotable Passages | O | 0 | quick (page), full (page) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `page-token-budget` Page Size for Agents | O | 0 | quick (page), full (page) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `markdown-accept` Markdown via Accept Header | O | 0 | quick (page), full (page) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `markdown-suffix` Markdown at .md URLs | O | 0 | quick (page), full (page) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `markdown-alternate` Markdown Alternate Link | O | 0 | quick (page), full (page) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `markdown-bot-ua` Markdown for AI User Agents | O | 0 | quick (site), full (site) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `markdown-quality` Markdown Quality | O | 0 | quick (page), full (page) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `llms-txt` llms.txt | O | 0 | quick (site), full (site) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02<br>[llms.txt proposal](https://llmstxt.org/) 2026-10-09 |
| `llms-txt-links` llms.txt Links Resolve | O | 0 | quick (site), full (site) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02<br>[llms.txt proposal](https://llmstxt.org/) 2026-10-09 |
| `llms-full-txt` llms-full.txt | O | 0 | quick (site), full (site) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02<br>[llms.txt proposal](https://llmstxt.org/) 2026-10-09 |
| `llms-txt-sections` Docs Section llms.txt | O | 0 | quick (site), full (site) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02<br>[llms.txt proposal](https://llmstxt.org/) 2026-10-09 |
| `content-signals` Content Signals | O | 0 | quick (site), full (site) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `link-headers` Discovery Link Headers | O | 0 | quick (site), full (site) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `agent-view` Agent View | O | 0 | quick (site), full (site) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
| `schema-feeds` Schema Feeds (NLWeb) | O | 0 | quick (site), full (site) | [Google: optimizing for generative AI features in Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 2026-12-02 |
<!-- check-list:end -->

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

## Site-wide crawl checks

A full audit's last job runs `duplicate-content`, `internal-links` and `sitemap-coverage` (`site-wide.ts`) over every page the crawl stored. The pages themselves aren't kept, so `auditedPage` records what these checks need as each page is fetched (`page-signals.ts`): the first canonical it declares, whether it's noindex, its same-site `<a href>` links (up to 1,000), the words of its address, title and H1 (its place terms), and three MinHash fingerprints. `site_audit_crawl_urls.in_sitemap` marks every URL a sitemap lists, however the crawl first found it.

- Main text is the `<main>` element's text, or the body's without header, nav, footer and aside. Under 40 words, a page has no text fingerprint and isn't compared. Exact copies share a SHA-256 of the main text's words; near copies share at least 90% of their five-word shingles, estimated from 64 MinHash values.
- Layout is the set of element-and-class pairs (with digits stripped from classes, since builders number them per element) inside the same main area. Pages whose layouts agree on at least 80% of 32 MinHash values share a template. Templates are assigned when an audit completes, quick or full, taking pages with the shortest paths first, and stored as `template_url`, the template's first page.

| Check | Fails when | Warns when |
|---|---|---|
| `duplicate-content` | Two or more pages have the same main text | Pages share at least 90% of their main text |
| `internal-links` | The homepage has no `<a href>` links to the site, or more than 10% of the sitemap pages crawled have no link from any other crawled page | Fewer are orphaned, the crawl stopped before reaching every URL, or a page has no `<a href>` links on |
| `sitemap-coverage` | More than 10% of the sitemap URLs crawled redirect, don't return 200, are noindex, or name another canonical | Fewer do |

- Only pages that stand as their own canonical are compared for duplicates: a page that answers 200, isn't noindex, and names no other canonical. Pages that redirect to the same URL count once. Evidence lists each group in `evidence.duplicates`, with its kind and the lowest similarity between two linked pages in it.
- A page links to another when any crawled page has an `<a href>` to its URL or to a URL that redirects to it. The homepage is never an orphan. When the crawl stopped early (page limit, budget, crawl delay or a failing host), an orphan may be linked from a page it didn't fetch, so orphans only warn.
- `internal-links` and `sitemap-coverage` list each page and its problem in `evidence.issues`. Sitemap URLs the crawl didn't fetch aren't judged; the result says how many there were.
- Each check is unchecked when it has nothing to read: fewer than two comparable pages, no page that answered with HTML, or no sitemap URL fetched.

## Doorway risk

`doorway-risk` (`doorway/`) looks for city or area pages that are one page with the place swapped, which Google's spam policies count as doorway abuse, and, when made in bulk, scaled content abuse. It runs in the full audit's last job, after the site-wide crawl checks, in two steps.

1. **Find look-alike groups.** Each crawled page's main text is fingerprinted a third time with its place terms masked: the words of its address, title and H1, less function words. Two city pages from one template then match even though each names its own city throughout. Pages whose masked fingerprints agree on at least 60% of 64 MinHash values are alike. Each group is a page and every page alike to it, taking the page with the most first, so a chain of pages each a little different from the last never becomes one group. A group needs at least 3 pages, and most of them must have place terms fewer than half the group share; copies with nothing swapped are left to `duplicate-content`. As there, only pages that stand as their own canonical are compared.
2. **Read and judge.** The crawl keeps signals, not text, so up to 6 pages spread across each of the 5 largest groups are fetched again (within what's left of the request budget, for at most 90 seconds) and read as the helpful-content judge reads a page. Their lines are compared with every page's place terms masked: lines on two or more pages are the shared text, shown once with `[PLACE]` for each page's place, and the rest are each page's own lines. A group whose pages share less than half their words on a median page isn't judged. Otherwise Claude Sonnet 5.5 (`DOORWAY_JUDGE`) decides whether the pages are each for a different place, and for each page whether its own lines say something true of that place and relevant to the work: jobs done there, local conditions, codes, permits or rebates, a crew based there, terms that differ there. The place name in generic sentences, a list of nearby towns, a map, or trivia about the town don't count. A quote backing each "specific" verdict is kept only when it's in that page's own lines.

| Group | Outcome |
|---|---|
| Most pages read add nothing for their place | `doorway`: the check fails |
| Some do | `partial`: the check warns |
| Each says something of its own | `area-specific` |
| The pages aren't for different places (one per service, say) | `not-area-pages` |
| Less than half of each page's text is shared | `not-alike`, not judged |

The check fails or warns on its worst group, passes when every group read is fine or none was found, and is unchecked when a group couldn't be judged (no Anthropic key, too few pages fetched again, or a judge error) and none failed. `evidence.doorways` names each group, its size, the median share of text shared, an example pair, and each page read with its verdict and quote. The fix points to the doorway and scaled content policies and never suggests adding pages.

## Doorway eval set

`doorway-risk` is parked, and shows as O, until its judge (the model and `promptVersion` in `DOORWAY_JUDGE`) keeps its false-positive rate under 10% on every saved run, with at least two runs. A false positive is a group judged worse than its label: `doorway` or `partial` for a group labelled fine, or `doorway` for one labelled `partial`. A unit test fails when the check is scored without that, so bump `promptVersion` for any change to the prompt, the effort or how a group is read, and run the eval again.

- `evals/site-audit/doorway/` holds the labelled groups: `clusters/<id>.json` has the pages read (address, title and text, as `readPageText` gives them), and `set.json` the labels. A label says whether the pages are for different places and, for each page, whether its own lines are specific to its area, each with a note. The runner refuses a set with fewer than 30 labelled groups, or fewer than 10 labelled anything but `doorway`.
- The groups come from real home-services sites: their area-page sets, grouped by the detector above or, when it didn't group them, kept if their pages share at least half their text, since those are the borderline groups a false positive comes from. Business names, phone numbers, emails, street addresses, people's names and license numbers are replaced, and the site's address with a `.example` one; place names are kept.
- Run the judge with `pnpm judge:doorway` from `packages/service` (with `ANTHROPIC_API_KEY`). Each run is added to `runs/<model>--<prompt version>.json` with every outcome and reason and the run's cost. `pnpm eval:doorway` prints the report for the saved runs without calling the model. Paste it into the PR for every prompt or model change.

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
