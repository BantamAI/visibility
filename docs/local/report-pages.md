# Report pages

A subject's local report can be shared through a public link at `/share/<token>`. Whoever holds the link sees the report without signing in, until staff revoke it. Links are made, listed, revoked and previewed on the brand's **Shared Reports** page.

## Links

A link has a label (who it was sent to), a kind and a period:

- **Client Report** shows everything below, including the actions taken for the client.
- **Prospect Audit** leads with key findings and leaves out actions, since nothing has been done yet. Its facts are the ones entered on Business Facts.
- **Period:** the last 7, 30 or 90 days, up to the day the link is opened. The report is built when it's opened, so a link sent monthly stays current.

The token is 32 random bytes. Only its SHA-256 is stored in `report_links`, so the link can be copied once, when it's made; a lost link is replaced with a new one. Revoking sets `revoked_at` and `revoked_by`; the row stays as a record of what was shared. Each opening counts a view and sets `last_viewed_at`.

`report_links` is scoped to its subject like any other table. Opening a link is the one place the subject isn't known in advance: the page looks up the token's hash with agency access, logged in `agency_access_log` as `report link`, then builds the report in the subject's scope. The login role never reads the table directly.

The page sets `noindex` and `no-referrer`, so search engines don't list it and the report's source links don't pass the token on.

## What the report shows

Each figure stands on its own with its interval; there's no blended score (ADR-32).

| Section | From |
|---|---|
| Mention rate, share of voice, position, sentiment, weekly trend, by area and phrasing | `docs/local/local-metrics.md` |
| By engine: mention rate with interval, location tiers, canary pass rate | Located runs and `canary_route_weeks` (below) |
| Grid maps: the latest T1/T2 scan of up to six prompt and engine pairs | `docs/local/local-metrics.md` |
| Competitors by area: every tracked competitor, named or not | `docs/local/competitor-discovery.md` |
| Most cited sources, and each area's top ten gaps | `docs/local/citation-gaps.md` |
| Fact mismatches, up to 25 | `docs/local/fact-accuracy.md` |
| Site readiness: the last audit's score, then top fixes (prospects) or score trend and fixes completed (clients) | `docs/local/site-audit.md` |
| Actions taken, before and after (clients only) | `docs/local/action-log.md` |

**Engines.** An engine whose answers are all T4 or T5 is labelled **API Approximation**: its API was given an approximate location, or the city was named in the question, so its answers approximate what someone nearby sees but weren't asked from the place. Its canary pass rate covers the routes (engine and vendor) its answers in the period came through, over the last four finished weeks. A route the canaries have marked degraded shows as **Paused** (`docs/local/location-canaries.md`).

**Sources.** The domains cited most by located answers in the period, with how many of those answers name the subject.

**Site readiness.** The subject's last complete site audit before the period ends, in its own section after the visibility figures, with a link to the public methodology page. The score never appears beside a mention rate or in key findings (ADR-32, ADR-34). It shows the flow, audit date, scorecard version, weight checked, and the block or cap when either applies. A prospect sees the top five scored fixes. A client sees the scores of up to 12 audits of the same flow, catalog version and scorecard version, and the problems fixed since the period began: the last comparable audit on or before its first day (or the first one inside it) compared with the latest, as the Site Audit page compares them. The section is left out until an audit completes.

**Key findings** (prospect audits) are one line each from the sections above: the overall mention rate, the engines naming the subject most and least, the competitor most ahead of it in any area, the number of gap sources, and the wrong facts.

**Left out.** Staff notes on actions, who marked them, re-check costs, prompt and run ids, and anything about other subjects.
