# Architecture decisions

The platform's architecture doc is the source of truth for ADRs that span the platform and this service, including ADR-22, ADR-28 (the visibility service as an Elmo fork) and ADR-31 (its local layer). This file holds the decisions that only concern the visibility service. Where one of them overrides a platform ADR, it says so, and the platform doc carries a matching note.

The local layer extends Elmo's pipeline rather than replacing it: raw answers stay in Postgres with metrics derived from them, and Elmo's mention, sentiment, position, query fan-out, report, API and MCP features stay as they are. These decisions add location and statistical rigor on top.

## ADR-32: Visibility metrics

**Status:** Accepted, 2026-11-08.

**Context.** BrightLocal reports a single 0–100 score with unpublished weights. A blended score hides which engine moved and why, and with a few dozen samples per prompt a point estimate alone overstates how much we know.

**Decision.** The headline metric is mention rate per engine with a Wilson 95% confidence interval. Share of voice, average position and sentiment are reported alongside it as separate metrics. There is no blended score.

**Consequences.**
- Reports and the API show an interval next to every mention rate, so small samples read as uncertain rather than precise.
- Each metric has to explain itself; none is folded into a weighted total.
- Comparing us with a vendor's single score takes a sentence of explanation instead of a number.

**Revisit when** prospects regularly ask for one number to compare with a vendor's score.

## ADR-33: Location fidelity, routing and our own grid

**Status:** Accepted, 2026-11-08. Supersedes the Local Falcon half of ADR-28, including its rejection of building our own geo-grid sampling (the old E53-S10), which this decision reverses.

**Context.** Engines localize answers from the location they infer for a real person: IP address, device GPS or Google's location signal. Elmo sends no location below country. Local Falcon would have supplied the grid, but it ties our sampling to a third-party product we can't inspect.

**Decision.**
- Every run records the location it requested, the method used to send it, and a fidelity tier:

  | Tier | Method | Meaning |
  |---|---|---|
  | T1 | `geo_coordinate` | Vendor sets a GPS point or Google canonical location on the real consumer surface |
  | T2 | `egress_city` | Real consumer surface reached from a residential IP in the target city or ZIP |
  | T3 | `egress_region` | Real consumer surface reached from a state-level IP |
  | T4 | `api_user_location` | Model API with its own location parameter, not the consumer surface |
  | T5 | `prompt_only` | City named in the prompt; country-level egress |

- We build the geo-grid ourselves from each subject's service areas: coordinate grids for routes that take latitude and longitude, ZIP grids (from Census ZCTA data) for routes that localize by IP egress, and city centroids for the rest. There is no Local Falcon dependency anywhere: no adapter, data, seeding or comparison runs.
- Engines in scope: Google AI Mode, Google AI Overviews, ChatGPT, Gemini, Perplexity and Claude.
- Grok is dropped. It has no terms-compatible consumer route, and vendors have discontinued it. Copilot and Grok targets stay as Elmo ships them, with no local work.
- The route for each engine comes from the SP5-L location fidelity bake-off. Location canaries decide when a route is degraded.
- Claude is the only engine reached through a model API (T4), because Anthropic's consumer terms allow automated access only through an API key. Its T4 route sends the location both as the web search tool's `user_location` and as a system prompt line, because the tool's location alone never reaches the model and a "near me" prompt then gets no search. ChatGPT, Gemini and Perplexity are scraped only, with no API fallback: an API answer isn't what a person sees, so an engine whose scraped routes are all degraded reports no data for that period rather than an approximation.
- No scraping of logged-in consumer accounts. Any logged-out scraping we run ourselves goes through E53-S31, after legal review.

**Consequences.**
- Fidelity is visible per run and per report, so Claude's API approximation (T4) is never presented as a consumer-surface result.
- A scraped engine can have gaps when its vendors fail, and reports show them as gaps.
- We own grid generation and its cost; the run planner (E53-S28) has to keep grids within each subject's budget.
- Route choices are evidence-based and can change without a new ADR when canaries or the bake-off say so.

**Revisit when** a vendor loses a surface, canaries fail for two weeks, vendor cost for an engine exceeds about 3× the estimate in E53-S28, Grok gets a vendor-supported consumer route and clients ask for it, or gaps in a scraped engine last long enough that clients would rather have an API approximation.

## ADR-34: Site readiness score

**Status:** Accepted, 2026-12-05, with the weights and cap below as signed off. Proposed 2026-12-02.

**Context.** The site audit answers a different question from visibility tracking: not how often engines name a subject, but whether its website gives Google and other answer engines what their own documentation asks for. Prospects and clients want that as one number they can track. ADR-32 rejects a blended score for visibility because the weights hide which engine moved and why. Google's guide to generative AI features says they run on core Search, so ordinary SEO practice applies, and that llms.txt, Markdown copies, special markup and chunking aren't needed.

**Decision.**
- Each audit gets one site readiness score from 0 to 100, with published weights. It is never blended with, or shown as, a visibility metric.
- Every check carries an evidence tier, a weight and the sources it rests on:

  | Tier | Meaning | Weight |
  |---|---|---|
  | G1 | Google requirement: without it a page can't be indexed, shown with a snippet, or stay clear of a spam policy | 3 |
  | G2 | Google recommendation in Search Central or Search Console documentation | 2 |
  | E | Documented by another answer engine or for AI agents (OpenAI, Anthropic, Perplexity, Microsoft, web.dev agent guidance) | 1 |
  | I | Industry practice backed by published evidence, labelled correlational | 1 |
  | O | Optional, or something Google says it ignores. Shown, never scored | 0 |

- A pass counts fully, a warning half and a failure nothing. Unchecked results don't count unless the site blocked the audit. A page-level check is the share of audited pages that pass, with priority pages (homepage, pages engines cite, service pages for prompts the subject loses) counting double.
- A G1 failure on the homepage, or on more than 20% of priority pages, caps the score at 40, and the report says the site has a problem that can keep it out of Google Search.
- Two flows: a quick audit for prospects (a sample of pages, no Search Console) and a full crawl for clients (every page up to a limit, Search Console when connected, monthly). Every score names its flow, the scorecard version, and the share of total weight that was actually checked.
- Raw results are stored and the score is re-derived from them, so a new scorecard version re-scores old audits instead of mixing versions in one trend line.

**Consequences.**
- The weights and every check's sources are public. That is the contrast with BrightLocal's unpublished weights.
- A check Google calls unnecessary can still appear, as optional, for engines that use it, but it can't move the score.
- Prospect and client scores use one formula, but a client audit checks more, so reports never compare scores across flows.
- When Google changes a document a check rests on, the catalog and scorecard version change together.

**Revisit when** Google publishes guidance that contradicts a G1 or G2 check, the share of score from E-tier checks stops matching what moves visibility in our own before-and-after re-checks, or clients ask for separate scores for Google and for other engines.
