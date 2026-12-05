# Your job

Create GitHub issues, labels and a milestone in this repository for the site readiness audit below. **Create issues only. Don't write or change code, and don't push.** The rules in `docs/plan/PLAN.MD` ("Before creating anything", "After I say go" and "Rules for every issue", including the issue body template) apply here too, with these differences:

- Read `CLAUDE.md`, ADR-32 and ADR-34 in `docs/plan/architecture.md`, `packages/site-audit/src/` (all of it), `apps/cli/src/commands/audit.ts`, `packages/service/src/local/schema.ts`, `packages/service/src/local/report-pages/`, `packages/service/src/local/action-log/` and `apps/worker/src/handlers.ts`. Keep the **Code pointers** each story lists below, and correct them where the code disagrees.
- Check for duplicates of every ID below, and of E53-S20 (the free checker), which this work doesn't replace.
- Create the label `area:audit` and the milestone `L5 Site readiness audit` (description: "One published-weight readiness score per site, from a quick audit for prospects and a full crawl for clients. ADR-34.").
- Add the L4 placeholders at the end of this brief to the existing `L4 Later` milestone and its epic.
- **Dry run first**, as in PLAN.MD, then wait for "go".
- E53-S34 to E53-S37 were already used on GitHub, so the catalog, score, exports and storage stories are E53-S56 to E53-S59.

---

## Background the issues depend on

### What exists today

- `packages/site-audit` is **upstream Elmo** (Elmo PRs #1121 and #1127). Any edit to it is `upstream-touch`. It powers `chatspy lab audit` in `apps/cli` and nothing else: no tables, no worker job, no web page.
- It runs 40 checks in three groups (Reach, Read, Understand) over the homepage plus a sample of up to 10 pages, with a 75-request budget and a 1-second gap per host. Scoring: pass 1, warn 0.5, fail 0, every check weighted equally.
- It never checks Googlebot. `bots.ts` covers OpenAI, Anthropic and Perplexity crawlers, plus `Google-Extended` as a training token only.
- `skills/aeo` and `evals/aeo` hold a source list for Google, other engines and the research literature (`evals/aeo/SOURCES.md`, accessed 9 Oct 2026). Reuse it for check sources.
- Our local layer already has the data the local checks need: `subject_services`, `subject_facts`, `place_anchors`, the Google Places adapter (`packages/service/src/providers/places/google.ts`), the action log and report pages.

### What Google says (checked 2 Dec 2026)

- Google's guide to generative AI features (updated 1 Dec 2026) says AI Overviews and AI Mode run on core Search, so optimizing for them is SEO. It recommends indexable pages eligible for a snippet, inclusion in Search generative AI features in Search Console, crawlable public content, JavaScript SEO, less duplication, good display on all devices, low latency, clearly separated main content, semantic HTML where practical, original people-first content with clear headings, and Merchant Center and Business Profile for products and local details.
- The same guide says llms.txt, AI text files, special markup and Markdown copies aren't needed and Google Search ignores them. It also says there's no need to chunk content, no ideal page length, no special schema for AI features, and that mass-producing pages for fan-out queries breaks the scaled content abuse policy.
- The Search generative AI control (Settings in Search Console) defaults to inclusion. Its help page doesn't say whether any API reads it.
- The Generative AI performance report is in the Search Console UI only. Several independent tests report that `searchAnalytics.query` has no generative AI type. The URL Inspection API allows 2,000 queries a day per property.
- The doorway abuse policy names "multiple domain names or pages targeted at specific regions or cities that funnel users to one page". City pages are the main risk for home-services sites.
- Places API content other than place IDs can't be stored (latitude and longitude for at most 30 days). A business name, address or phone fetched from Places can be compared at audit time, but only the verdict and the site's own values are stored.
- Core Web Vitals "good" at p75: LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1. The CrUX API is free, 150 queries a minute per project, origin- or URL-level; small sites often have origin data only.

### The scorecard (ADR-34)

One 0–100 score per audit. Every check has a tier, a weight, a scope (site or page), the flows it runs in, its sources with a last-verified date, and a fix effort (S, M or L) for ranking:

| Tier | Meaning | Weight |
|---|---|---|
| G1 | Google requirement | 3 |
| G2 | Google recommendation | 2 |
| E | Documented by another answer engine or for AI agents | 1 |
| I | Industry practice with published evidence | 1 |
| O | Optional, or ignored by Google. Shown, never scored | 0 |

Pass 1, warn 0.5, fail 0; unchecked results don't count unless the site blocked the audit. Page-level checks use the share of audited pages that pass, with priority pages counting double. A G1 failure on the homepage, or on more than 20% of priority pages, caps the score at 40. Each score shows its flow, scorecard version and checked share of total weight.

### Two flows

| | Quick audit (prospects) | Full audit (clients) |
|---|---|---|
| Pages | Homepage, upstream sample (≤ 9), up to 5 subject pages engines cite; ≤ 15 in all | Sitemap plus internal links, up to the subject's page limit (default 500, max 2,000) |
| Requests | 75 | Page limit × 3, resumable across jobs |
| Content rubric | Homepage and the 2 top service pages | Top 25 priority pages |
| Core Web Vitals | Origin | Origin and priority URLs |
| Search Console | Not used | URL Inspection on priority pages when connected |
| Local checks | Yes | Yes |
| Cadence | On demand | Monthly and on demand, diffed against the last audit |
| Target | p95 under 3 minutes; LLM cost under $0.25 | Under 2 hours; LLM cost under $3 |

**Priority pages:** the homepage; subject pages cited in any tracked answer; the subject's page for each service with prompts it loses; the top pages by Search Console clicks when connected.

### Check catalog, first version

Existing upstream checks, re-tiered:

| Check | Tier | Notes |
|---|---|---|
| `noindex`, `snippet-directives`, `content-public` | G1 | Technical requirements; AI features need a snippet |
| `hidden-instructions` | G1 | Hidden text is a spam policy issue |
| `robots-valid`, `redirect-hygiene`, `alternate-domains`, `not-found`, `sitemap`, `sitemap-lastmod` | G2 | |
| `json-ld-organization`, `json-ld-sameas`, `trust-pages`, `document-structure`, `content-freshness`, `authorship` | G2 | |
| `metadata` | G2 for title, description, canonical and `lang`; O for `og:*` | Split into two checks |
| `robots-ai-search`, `robots-ai-user`, `bot-reachability`, `content-no-js`, `accessible-controls` | E | |
| `pricing` | I | Info for home services unless prices are in `subject_facts` |
| `robots-ai-training` | O | A policy choice. Note that blocking `Google-Extended` can cost Gemini app grounding |
| `schema-breadth` | O | Fails pages without content markup, which Google says isn't needed. Replaced by `structured-data-valid` |
| `citable-passages`, `page-token-budget` | O | Google: no chunking, no ideal length |
| all `markdown-*`, `llms-*`, `content-signals`, `link-headers`, `agent-view`, `schema-feeds` | O | Google ignores them |

New checks:

| Check | Tier | Scope | Flows |
|---|---|---|---|
| `googlebot-robots`: Googlebot may fetch every audited page, plus its CSS and JS | G1 | page | both |
| `http-ok`: page returns 200 without a soft 404 | G1 | page | both |
| `gen-ai-inclusion`: Search generative AI set to Include (staff attest, with a date) | G1 | site | client |
| `gsc-indexed`: URL Inspection says indexed; Google's canonical equals the declared one | G1 | page | client |
| `doorway-risk`: near-duplicate city or area pages that funnel to one page | G1 | site | client |
| `structured-data-valid`: JSON-LD parses, Google-required properties present, markup matches visible text, no self-serving review markup | G2 | page | both |
| `local-business-markup`: most specific subtype, `name` and `address`, `telephone` with country code, hours, `url`, `geo` to 5 decimals | G2 | site | both |
| `nap-consistency`: name, address and phone on the site match the Business Profile and `subject_facts` | G2 | site | both |
| `gbp-website`: the Business Profile links to the audited site | G2 | site | both |
| `canonical-consistency`: canonical points to a 200, indexable page; no chains | G2 | page | both |
| `duplicate-content`: exact and near-duplicate pages clustered | G2 | site | client |
| `https`: HTTPS with no mixed content | G2 | page | both |
| `mobile-viewport`: a responsive viewport meta tag | G2 | page | both |
| `core-web-vitals`: CrUX p75 within "good" | G2 | site (prospect), page (client) | both |
| `image-alt`: content images have alt text | G2 | page | both |
| `internal-links`: crawlable `<a href>` links; no sitemap pages left orphaned | G2 | site | client |
| `sitemap-coverage`: sitemap URLs return 200, are canonical and indexable | G2 | site | client |
| `helpful-content`: rubric from Google's self-assessment questions | G2 | page | both |
| `content-organization`: clear sections and headings, main answer early | G2 | page | both |
| `service-page-coverage`: a crawlable page for each service in `subject_services` | I | site | both |
| `facts-on-site`: hours, licensing, insurance, emergency service and price ranges stated on the site and matching `subject_facts` | I | site | both |

### Where the code goes

`packages/site-audit` stays upstream and unchanged except for exports (E53-S58). Our scorecard, crawler, new checks, storage and jobs go in `packages/service/src/local/site-audit/`, beside the other local modules that use `withSubject()`. The CrUX and Search Console adapters go in `packages/service/src/providers/`. The CLI keeps upstream's audit as it is.

---

## Milestone L5 — Site readiness audit

### EPIC-L5 Site readiness scorecard

Labels: `epic`, `area:audit`. Body:
- Goal: every subject gets one published-weight readiness score built on Google's documentation first, with a fix list per page, from a quick audit for prospects and a full crawl for clients.
- Exit criteria: for 3 pilot subjects, quick audits finish within target and appear in the prospect report; for 2 clients, full audits run monthly and diff; the helpful-content judge meets its eval bar; every scored check cites a Google or engine source verified in the last 90 days.

### DOC-L2 Accept ADR-34 and publish the methodology
Labels: `docs`, `area:audit`, `size:S`, `tag:Pilot`. Milestone L5. Depends on: E53-S56.

Acceptance criteria:
- [x] ADR-34 status changed to Accepted, with the weights as signed off.
- [x] `docs/local/site-audit.md` lists every check with its tier, weight, flows, sources and last-verified date, generated from the catalog so the two can't drift.
- [x] A short methodology section the report pages can link to: tiers, weights, the G1 cap, flows, and why llms.txt and Markdown don't score.

### E53-S56 Check catalog with tiers, weights and sources
Labels: `story`, `area:audit`, `size:M`, `tag:Pilot`. Milestone L5.

Acceptance criteria:
- [x] One catalog entry per check: id, title, tier, weight, scope, flows, fix text, fix effort, sources (URL and last-verified date), and the upstream check id it wraps where there is one.
- [x] Every upstream check is mapped as in the catalog table above; `metadata` split into a G2 and an O check.
- [x] A test fails when a scored check has no source, or when a source's verified date is older than 180 days (warn at 90).
- [x] A catalog version number, bumped by any change to tiers, weights or check logic.

Code pointers: `packages/site-audit/src/checks/*.ts`, `packages/site-audit/src/types.ts`, `evals/aeo/SOURCES.md`, new `packages/service/src/local/site-audit/catalog.ts`.

### E53-S57 Readiness score
Labels: `story`, `area:audit`, `size:S`, `tag:Pilot`. Milestone L5. Depends on: E53-S56.

Acceptance criteria:
- [x] Pure function from stored results to score, as ADR-34 defines: weights, warn half, page share with priority pages counting double, unchecked excluded unless the audit was blocked, the G1 cap at 40.
- [x] Returns the score, the checked share of total weight, the subtotal per tier, and whether the cap applied and why.
- [x] Tests for the cap, a blocked audit, a site with only O-tier failures (score unaffected), and re-scoring old results under a new catalog version.

### E53-S58 Export site-audit internals
Labels: `story`, `area:audit`, `upstream-touch`, `size:S`, `tag:Pilot`. Milestone L5.

Acceptance criteria:
- [x] `packages/site-audit/src/index.ts` also exports `Fetcher`, `gatherSite` and its artifact types, `parsePage`, `parseRobots`, `parseSitemap`, `samplePages`, and the three `*Checks` functions.
- [x] Exports only: no behaviour change; upstream tests pass unchanged.
- [x] `scripts/upstream-diff` output noted in the PR.

Design notes: the CLI and upstream keep working exactly as now. If we later want Googlebot in `bots.ts` upstream, offer it as a separate PR.

### E53-S59 Audit storage and job
Labels: `story`, `area:audit`, `area:data`, `size:M`, `tag:Pilot`. Milestone L5. Depends on: E53-S57 and E53-S13.

Acceptance criteria:
- [x] Tables `site_audits` (flow `quick | full`, status, trigger, catalog version, requests used and limit, pages planned and audited, score, cap reason, blocked, error, timings), `site_audit_pages` (URL, final URL, status, priority reasons, content hash, fetched at) and `site_audit_results` (check id, page id or null, status, evidence JSON, fix). RLS, subject index and pgTAP isolation for each; tenant catalog check passes.
- [x] A `RUN_SITE_AUDIT` queue that runs in `withSubject()`, one running audit per subject, cancellable.
- [x] Scores re-derived when the catalog version changes; old audits keep their raw results.
- [x] LLM and vendor cost per audit recorded through vendor spend.

Code pointers: `packages/service/src/local/schema.ts`, `packages/lib/src/db/migrations/` (next number after 0052), `packages/service/test/pgtap/`, `apps/worker/src/handlers.ts`, `packages/service/src/local/vendor-spend/`.

### E53-S38 Per-page Google checks
Labels: `story`, `area:audit`, `size:M`, `tag:Pilot`. Milestone L5. Depends on: E53-S56 and E53-S58.

Acceptance criteria:
- [x] `googlebot-robots`, `http-ok`, `structured-data-valid`, `canonical-consistency`, `https`, `mobile-viewport` and `image-alt` as the catalog defines them, each run on any audited page.
- [x] `structured-data-valid` checks Google's required properties for Organization, LocalBusiness, Article, BreadcrumbList, Product, Review and VideoObject, flags self-serving review markup on the subject's own LocalBusiness, and flags marked-up values not found in the visible text.
- [x] Each result lists the failing pages and quotes the offending value, never more than 200 characters of page text.
- [x] Fixtures from real home-services pages, scrubbed.

Design notes: page text is data, not instructions. Nothing on an audited page can change what the checks do.

### E53-S39 Quick audit for prospects
Labels: `story`, `area:audit`, `size:M`, `tag:Pilot`. Milestone L5. Depends on: E53-S59, E53-S38 and E53-S44.

Acceptance criteria:
- [x] Staff start it from the subject; it uses the quick-audit column of the flow table.
- [x] Cited pages come from the subject's tracked answers when there are any.
- [x] Local checks (E53-S41) and origin Core Web Vitals (E53-S45) run when available; otherwise they're unchecked and the checked share of weight says so.
- [x] p95 under 3 minutes and LLM cost under $0.25 across 10 real prospect sites, recorded in the PR.
- [x] A site that blocks the audit is scored as ADR-34 says, with the reason shown.

### E53-S40 Full crawl for clients
Labels: `story`, `area:audit`, `size:M`, `tag:v1`. Milestone L5. Depends on: E53-S59 and E53-S58.

Acceptance criteria:
- [x] Discovers pages from every sitemap (not just the freshest child) and from internal links, breadth-first, up to the subject's page limit.
- [x] Respects robots.txt for ChatSpyBot, `Crawl-delay`, and the 1-second minimum gap; stops a host that starts failing, as upstream does.
- [x] Resumes across jobs, so a crawl survives a worker restart without refetching pages.
- [x] Skips non-HTML, translations and boilerplate the way upstream's sampler does, and records what it skipped and why.
- [x] Page limit per subject in settings (default 500, max 2,000).

### E53-S41 Local business checks
Labels: `story`, `area:audit`, `area:local`, `size:M`, `tag:Pilot`. Milestone L5. Depends on: E53-S38, E53-S30 and E53-S16.

Acceptance criteria:
- [x] `local-business-markup`, `nap-consistency`, `gbp-website`, `service-page-coverage` and `facts-on-site` as the catalog defines them.
- [x] Business Profile details are fetched from Places at audit time by the subject's place anchor. Only the verdict and the site's own values are stored; Google's values are shown live with Google attribution, or not at all.
- [x] Phones compared in E.164; addresses compared after normalization, with suite and unit differences as warnings.
- [x] `facts-on-site` links each mismatch to any fact-accuracy mismatch for the same fact, so a wrong AI answer can be traced to the site.

Code pointers: `packages/service/src/providers/places/google.ts`, `packages/service/src/local/places/`, `packages/service/src/local/fact-accuracy/facts.ts`, `subject_services` and `subject_facts` in `packages/service/src/local/schema.ts`.

### E53-S42 Site-wide crawl checks
Labels: `story`, `area:audit`, `size:M`, `tag:v1`. Milestone L5. Depends on: E53-S40.

Acceptance criteria:
- [x] `duplicate-content` (exact by hash, near-duplicate by shingled similarity), `internal-links` and `sitemap-coverage`.
- [x] Results grouped by template where pages share a layout, so one fix covers many pages.

### E53-S43 Doorway and scaled-content risk
Labels: `story`, `area:audit`, `area:local`, `size:M`, `tag:v1`. Milestone L5. Depends on: E53-S42.

Acceptance criteria:
- [ ] Clusters of near-duplicate pages that differ mainly by a place name are found, and an LLM confirms whether each page adds anything specific to its area.
- [ ] Evidence names the cluster, its size, the shared text share and one example pair.
- [ ] Eval set of at least 30 labelled clusters from real sites; false-positive rate under 10% before the check is scored (until then it's shown as O).
- [ ] The fix text points to Google's doorway and scaled content policies and never suggests generating more pages.

### E53-S44 Helpful-content rubric
Labels: `story`, `area:audit`, `size:M`, `tag:Pilot`. Milestone L5. Depends on: E53-S59 and E53-S46.

Acceptance criteria:
- [x] `helpful-content` and `content-organization` judged by a structured-output LLM against Google's self-assessment groups: content and quality, expertise, people-first, and who, how and why.
- [x] Each verdict cites up to 3 short passages (under 25 words each) and names the question it fails.
- [x] Runs only on the flow's rubric pages; cost per page recorded; the model and prompt version stored with each result.
- [x] The judge passes the E53-S46 eval before it's scored; until then its results show as O.

### E53-S45 Core Web Vitals through CrUX
Labels: `story`, `area:audit`, `size:S`, `tag:Pilot`. Milestone L5. Depends on: E53-S59.

Acceptance criteria:
- [x] An adapter for the CrUX API; origin data for quick audits, origin and URL data for priority pages in full audits; phone form factor first.
- [x] p75 LCP, INP and CLS against the "good" thresholds; a missing record is unchecked, not a failure.
- [x] Stays under 150 queries a minute across all audits.

Code pointers: new `packages/service/src/providers/crux/`.

### E53-S46 Helpful-content eval set
Labels: `story`, `area:audit`, `size:M`, `tag:Pilot`. Milestone L5.

Acceptance criteria:
- [x] At least 40 home-services pages (service pages, city pages, blog posts, homepages), each labelled pass, warn or fail per rubric group by a person, with a note.
- [x] A runner that reports agreement; the bar is 80% on pass versus not-pass and no "pass" on a page labelled fail.
- [x] Re-run on every prompt or model change; results in the PR.

Code pointers: new `evals/site-audit/`, alongside `evals/aeo/`.

### E53-S47 Search Console connection
Labels: `story`, `area:audit`, `area:providers`, `size:M`, `tag:v1`. Milestone L5. Depends on: E53-S59.

Acceptance criteria:
- [ ] Clients add our service account to their property as a restricted user; staff record the property on the subject. No OAuth app and no stored user tokens.
- [ ] `gsc-indexed` via the URL Inspection API on priority pages, within 2,000 a day per property, spread across days for large sites.
- [ ] Top pages by clicks over 28 days feed the priority list.
- [ ] `gen-ai-inclusion` is a staff attestation with a date and the name of who checked, re-asked every 90 days; Google documents no API for it.
- [ ] Without a connection, these checks are unchecked and the checked share of weight drops accordingly.

Design notes: the Generative AI performance report has no API (see the L4 placeholder E53-S55).

### E53-S48 Ranked fix list
Labels: `story`, `area:audit`, `size:S`, `tag:Pilot`. Milestone L5. Depends on: E53-S57.

Acceptance criteria:
- [x] Each failing or warning check becomes a fix ranked by weight × share of priority pages affected ÷ effort.
- [x] Fixes for the same template are grouped; each fix lists its pages and sources.
- [x] Optional (O) items are listed after every scored fix, labelled optional.

### E53-S49 Schedule and diff full audits
Labels: `story`, `area:audit`, `size:S`, `tag:v1`. Milestone L5. Depends on: E53-S40.

Acceptance criteria:
- [ ] Monthly full audit per client; a run planner budget check before it starts.
- [ ] Each audit shows new, fixed and still-open issues against the last audit on the same catalog version.

Code pointers: `packages/service/src/local/run-planner/`.

### E53-S50 Audit page in the web app
Labels: `story`, `area:audit`, `upstream-touch`, `size:M`, `tag:Pilot`. Milestone L5. Depends on: E53-S59 and E53-S48.

Acceptance criteria:
- [x] A Site Audit page per subject: score with flow, catalog version and checked share; tier subtotals; the cap reason when it applies; ranked fix list; page-by-check grid; a page view with each result's evidence and sources.
- [x] Run Quick Audit and Run Full Audit buttons, with progress.
- [x] APA title case for UI text; no dark mode.

Code pointers: `apps/web/src/routes/_authed/app/org/$org/brand/$brand/` (new `site-audit.tsx`, beside `fact-accuracy.tsx`).

### E53-S51 Audit in report pages
Labels: `story`, `area:audit`, `area:report`, `size:S`, `tag:Pilot`. Milestone L5. Depends on: E53-S48 and E53-S8.

Acceptance criteria:
- [x] The prospect report gets a Site Readiness section: score, flow, top 5 fixes, link to the methodology.
- [x] The client report shows the score trend (same catalog version only) and fixes completed.
- [x] The score is never placed beside or combined with mention rates in a way that reads as one metric (ADR-32, ADR-34).

Code pointers: `packages/service/src/local/report-pages/report.ts`, `apps/web/src/components/local-report/local-report.tsx`, `apps/web/src/routes/share/$token.tsx`.

### E53-S52 Site fixes in the action log
Labels: `story`, `area:audit`, `area:report`, `size:S`, `tag:v1`. Milestone L5. Depends on: E53-S48 and E53-S17.

Acceptance criteria:
- [ ] `subject_action_kind` gains `site_fix`; any fix can be marked done with a note and date.
- [ ] Marking a fix done re-audits its pages after N days (default 14) and re-runs the prompts tied to those pages, so the report shows the check result and visibility before and after.

Code pointers: `packages/service/src/local/action-log/`, `subjectActionKind` in `packages/service/src/local/schema.ts`.

### E53-S53 Audit API and MCP tools
Labels: `story`, `area:audit`, `size:S`, `tag:v1`. Milestone L5. Depends on: E53-S59.

Acceptance criteria:
- [ ] `/api/v1` endpoints to start an audit, read its status, score, fixes and per-page results; documented in `packages/service/src/api/v1/openapi.yaml`.
- [ ] Matching MCP tools; both run in `withAgency()` like the rest of the API.

---

## Milestone L4 — Later (add to the existing milestone)

- **E53-S54 Rendered-page parity** (`size:M`, `tag:Later`): render pages in headless Chromium and compare the main text with the raw HTML, for Google's JavaScript SEO guidance. Trigger: 3 or more client sites where `content-no-js` fails.
- **E53-S55 Generative AI performance import** (`size:S`, `tag:Later`): bring in Search Console's Generative AI performance data. Trigger: Google exposes it in the Search Console API, or staff ask for CSV upload.

---

## Sources

- Google, optimizing for generative AI features in Search (updated 2026-12-01): https://developers.google.com/search/docs/fundamentals/ai-optimization-guide
- Search Console Help, Search generative AI control: https://support.google.com/webmasters/answer/16908024
- Google Search technical requirements: https://developers.google.com/search/docs/essentials/technical
- Spam policies, doorway and scaled content abuse (updated 2026-11-23): https://developers.google.com/search/docs/essentials/spam-policies
- Creating helpful, reliable, people-first content: https://developers.google.com/search/docs/fundamentals/creating-helpful-content
- Page experience: https://developers.google.com/search/docs/appearance/page-experience
- Local business structured data: https://developers.google.com/search/docs/appearance/structured-data/local-business
- General structured data guidelines: https://developers.google.com/search/docs/appearance/structured-data/sd-policies
- Review snippet (self-serving reviews): https://developers.google.com/search/docs/appearance/structured-data/review-snippet
- Search Console API limits (URL Inspection 2,000 a day per property): https://developers.google.com/webmaster-tools/limits
- Generative AI report not in the Search Analytics API (independent tests): https://cogny.com/blog/google-search-console-generative-ai-performance-report · https://chudi.dev/blog/search-console-generative-ai-report
- Places API policies (caching and attribution): https://developers.google.com/maps/documentation/places/web-service/policies
- CrUX API: https://developer.chrome.com/docs/crux/api
- Core Web Vitals thresholds: https://web.dev/articles/vitals
- Everything else: `evals/aeo/SOURCES.md`
