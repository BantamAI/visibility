# Run planner

The run planner turns a subject's prompts, picked engines, active sample points and repeats into the located runs a schedule makes, and prices them before the schedule can be enabled. It doesn't run anything; grid scans run what it plans (`docs/local/grid-scans.md`).

## Routes

Each engine has its routes listed best first in `ROUTING_TABLE`, as SP5-L chose them (`docs/local/sp5-l-results.md`):

| Engine | Routes, best first | Points |
|---|---|---|
| Google AI Mode | DataForSEO (T1), then Cloro (T1, city level) | Grid and centroids; Cloro centroids only |
| Google AI Overviews | DataForSEO (T1), then SearchApi (T1), then Cloro (T1, city level) | Grid and centroids; Cloro centroids only |
| Claude | Anthropic API (T4) | Centroids |
| Every other engine | None below T5 | Centroids |

Each engine runs on one route: the first in this order whose target is in `SCRAPE_TARGETS` and among the subject's picked LLMs. An engine with none of these routes configured runs at T5, naming the city in the prompt and sending no location, through its first configured target. The route never changes from run to run, because results from different routes measure different things and can't share a trend line. Configuring a better route later is a deliberate change that starts a new series.

One route can still mix precisions across points. DataForSEO places grid points and city centroids exactly, while Cloro places only centroids, at city level. Every run records its tier and point, so reports can tell them apart.

When the route can't place a point (a centroid with no Google canonical name, for Cloro), the point takes the results of the nearest centroid in its area that the route can place. That centroid is already in the plan, so the point adds no runs, and the Run Plan page lists it with the centroid standing in for it. A point with no such centroid is a gap. No point ever switches to another route or tier.

When the canaries mark an engine's route degraded (`docs/local/location-canaries.md`), the engine pauses: it makes no located runs until the route recovers, and it doesn't switch to another route. Runs that fail are retried on the same route, and those that still fail are recorded as gaps (`docs/local/grid-scans.md`).

## Which prompts run where

Prompts tagged `near-me` run on grid points and centroids. All other prompts are taken to name a city and run on centroids only. A prompt tagged `city:<city>-<state>` (`docs/local/prompt-templates.md`) runs only at that city's centroids, or at the centroid standing in for one the route can't place. Other city-named prompts run at every centroid. T5 runs only city-named prompts, because a "near me" prompt with no location measures wherever the vendor's server is. So ChatGPT, Gemini and Perplexity get no near-me runs until they have a route below T5.

## Cadence

Nothing runs until a subject's schedule is enabled on its Run Plan page, and every schedule starts disabled. A full scan runs every point of every engine, weekly by default. Centroids on the two cheapest T1 engines (DataForSEO's AI Mode and AI Overviews, when both are configured) can run more often; they default to weekly too, and daily is a per-subject opt-in. Both intervals and the number of repeats are set per subject on the Run Plan page.

Elmo's brand-mode runs (every prompt on every engine, with no location, on its own cadence) are off: they'd spend outside every subject's budget, and a "near me" prompt with no location measures nothing.

Grid size is set per service area. SP5-L found AI Mode answers 3 miles apart overlap nearly as much as repeats at one point, so 3×3 (points about 5–6 miles apart on a 10-mile radius) is the default. Use 5×5 only for areas wider than about 20 miles.

## Cost and budget

The monthly cost is points × prompts × repeats × runs a month for each series, priced per run, plus the subject's weekly location canaries (`docs/local/location-canaries.md`) and, when it's on, the monthly full site audit (`docs/local/site-audit.md`). DataForSEO's Google surfaces ($0.004) and Claude through the Anthropic API ($0.04) use SP5-L's measured costs. Other routes use the per-provider estimates in `packages/lib/src/usage/cost.ts`.

A schedule can't be enabled without a monthly budget, or when the plan costs more than the budget or includes a route with no cost estimate. A disabled schedule can be saved at any cost, so the plan can be tried out before it's enabled. The budget is checked when the schedule is saved. Adding prompts or areas later can push an enabled plan over budget, so the scan job checks it again before it starts any scan, and the site audit job checks it before each monthly audit; without an enabled schedule, the audit alone has to fit the budget. A vendor whose spend for the day runs past twice its plan is stopped until staff resume it (`docs/local/vendor-spend.md`).
