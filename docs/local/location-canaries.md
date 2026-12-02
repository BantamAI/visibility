# Location canaries

A vendor can stop honoring a location without saying so: the run still answers, just not from where we asked. Canaries check each route once a week, and a route that keeps failing is marked degraded, which pauses its engine's located runs (`docs/local/run-planner.md`).

## What a canary asks

Each subject with an enabled schedule gets one canary a week for each route below T5 that it runs, in each service area. A canary asks from the area's central city: the city centroid nearest the area's center that the route can place. It asks:

- **A local question:** the subject's first service, "near me" (`plumber near me`). The same question every week, so a route's results stay comparable. A subject with no service gets no canaries, and the Run Plan page says so.
- **"What city am I in right now?"** on Google AI Mode only. Google shows no AI Overview for it, and Claude would only repeat the city our own system prompt gives it (`docs/local/run-locations.md`).

T5 routes get no canaries: they send no location to check. A paused engine's canaries keep running, so they can see its route recover. An engine with no prompts to run gets none.

## Pass or fail

A canary passes when either holds:

- **City:** the probe's answer names the point's city. An answer naming another city, or saying it can't tell, misses.
- **Distance:** the median distance from the point to the businesses the local answer names is within the area's radius. Businesses are placed from the vendor's own map cards where they have coordinates. The rest are listed by the onboarding LLM (`docs/local/named-businesses.md`) and looked up with Places Text Search near the point, up to five a canary. A lookup counts only when Google's listing has the same name (and phone, if the answer gives one). The coordinates are used for the median and never stored.

A canary that fails one check and can't be judged on the other fails. One that can be judged on neither (no city named, no business placed) is unjudged. A canary whose runs still fail after three attempts, or whose vendor is stopped for overspending, is failed and counts as neither a pass nor a fail.

As SP5-L found (`docs/local/sp5-l-results.md`), searching near the point resolves a national chain to its local branch, which flatters the distance check for routes that ignore the location. The city check doesn't have that bias, which is why AI Mode, the route that answers it, is the one that gets it.

## Degraded routes

The `start-location-canaries` job runs hourly. It recounts each route's weeks across every subject into `canary_route_weeks`, then starts the canaries due this week. A week runs Monday to Sunday (UTC), and its pass rate is passes ÷ canaries judged.

A route is **degraded** once two finished weeks in a row are under 70%. It's healthy again after a finished week at 70% or more. Weeks with nothing judged are skipped, and the week under way doesn't count until it ends. So a route that stops honoring locations is paused about two weeks later, and resumes about a week after it recovers.

While a route is degraded:

- Its engine makes no located runs for any subject. It doesn't switch to another route, since results from different routes can't share a trend line. The Run Plan page lists it under Paused Engines.
- Re-checks of actions on that route wait (`docs/local/action-log.md`).
- Its canaries keep running.

A route is a model and a provider. A degraded route pauses every subject that runs it, since the vendor, not the subject, is what failed.

## Cost

A canary costs its runs (one or two) at the route's cost per run, plus up to five Places Text Search lookups at $0.035. The run planner adds each subject's canaries to its plan at that cost (about 4.3 a month per route and area), so they count against the subject's monthly budget, and a plan whose canaries push it over can't be enabled. The Run Plan page shows them in a Location Canaries card.

Canary runs record `usage_events` as `canary_run` or `canary_run_failed`, so they count toward their vendor's daily spend, and their runs are in the vendor's plan (`docs/local/vendor-spend.md`). Their Places lookups count toward the subject's 200 a day (`docs/local/place-ids.md`).

Every subject's canaries together also have an agency budget: `CANARY_MONTHLY_BUDGET_USD` (default $20) for the calendar month (UTC). A running canary counts at its estimate until it costs more. Once the month's canaries reach the budget, no new canaries start until next month, and the job raises a Sentry warning. Routes keep their health in the meantime: a week with no canaries changes nothing.

## Ops page

The admin **Location Canaries** page shows each route's pass rate for the last six weeks, with how many canaries were judged, whether it's degraded and since when, and this month's canary spend against the budget. Below, the latest canaries show each one's subject, city, route, result, city check, median distance and cost.
