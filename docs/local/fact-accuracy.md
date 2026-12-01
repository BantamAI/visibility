# AI fact accuracy

AI answers state facts about a business: its hours, phone, the cities it serves, what it does, whether it's licensed. When they're wrong, customers call a dead number or turn up at a locked door. The **Fact Accuracy** page lists the claims that answers to a subject's branded prompts make about it. Each claim is checked against the subject's facts, and mismatches come first.

## Which answers

Answers to branded prompts are read. That uses Elmo's effective branded status, so a user tag overrides the computed one. Local prompt templates add two branded prompts, about licensing and hours (`docs/local/prompt-templates.md`), and staff can add more. Only located runs are read, since the local layer is what runs them.

## Claims

Every five minutes, the `extract-fact-claims` job sends each new branded answer to the onboarding LLM. It names the business, plus the address on its contact record so a namesake elsewhere isn't mistaken for it. The LLM lists claims of eight kinds:

| Kind | Example |
|---|---|
| Hours | "Monday–Friday, 8 AM to 5 PM", "closed Sundays", "open 24/7" |
| Phone | "(919) 555-0100" |
| Service area | "serves Cary" |
| Service | "offers drain cleaning" |
| Licensed | "is licensed", "license #PL-12345", "no license on record" |
| Insured | "is fully insured" |
| Status | "permanently closed" |
| Price | "drain cleaning from $99" |

The prompt skips:
- claims about other businesses, or about another branch of a chain
- statements about businesses in general or the law
- advice to call ahead
- "couldn't find" statements and guesses

A claim is kept only if its passage is the answer's own words. A source link is kept only if the answer gives it. A claim the model made up therefore never reaches the page.

Claims are stored in `answer_fact_claims`, one row per claim, with the extraction version on `run_locations.fact_claims_version`. The job is capped at 500 answers per subject per day. Each LLM call is recorded in `usage_events` as `fact_claims_extraction`. With the stub LLM, answers wait for a real one.

## Facts

A claim is checked against the subject's record when the page loads, not when it's extracted. Facts entered later therefore apply to past answers. The record is:

- the subject's phone from its contact (Place IDs page)
- its service areas
- its services and their jobs
- the facts entered on the brand's **Business Facts** settings page: hours, round-the-clock calls, other phones, licensing and license numbers, insurance, operating status, other services, services not offered, and prices

A linked client's facts are meant to come from the platform's facts API and take precedence. That client isn't built yet (platform E53-S9), so every subject is checked against entered facts for now. `loadBusinessFacts` takes the API loader when it lands.

A blank fact can't be checked. A claim about it shows as **unverified**, and the page says which facts to enter.

## Rules

| Kind | Mismatch when |
|---|---|
| Phone | It's none of the subject's phones |
| Hours | A day the answer names opens or closes at another time, or is open when the record says closed (or the reverse). Times with no days must match some open day. "24/7" is a mismatch only when the record says the business doesn't take calls around the clock. |
| Service area | The record and the answer disagree about whether the business serves the city. The city counts as served when it's inside an area or within 1.5× its radius, and as not served when it's beyond 2× every area's radius. In between is unverified. Cities are placed with the Census places table, nearest the areas. |
| Service | It's a service the record rules out (named at least as specifically), or the answer denies one the record lists. Names match loosely: "drain cleaning services" and "drain cleaning" agree, and so do a broader and a narrower name. |
| Licensed, insured, status | The answer contradicts the record. A license number agrees when its digits match one on record ("L.15210" and "15210"). A number not on record is unverified, not a mismatch: businesses hold licenses in other trades and states that their record may not list. |
| Price | The answer's range doesn't overlap the record's range for that service |

Each mismatch on the page shows the engine, date, location tier, prompt and passage. It also shows what the answer says against what's on record, and the passage's own link. If the passage has no link, the first three sources its answer cites are shown instead.

## Evaluation

`packages/service/scripts/fact-accuracy-eval/` holds an eval set of 104 hand-labelled claims. The answers come from six plumbers in Raleigh, Denver and Naperville. Each was asked three branded prompts: the two the templates generate, and one about services, areas and prices. Each prompt was asked on Google AI Mode (T1) and Claude (T4) on November 19, 2026, giving 36 answers and 484 claims.

`facts.json` holds each business's facts as its own website states them, as staff would enter them. Each service area is drawn around the cities the site lists. Every claim from the two templated prompts is labelled, along with the one flagged claim from the third:

- **wrong** when the business's own site contradicts it
- **right** when the site agrees
- **unknown** when the site doesn't say

A phone the site doesn't publish counts as wrong.

| Measure | Result |
|---|---|
| False-positive rate (right or unknown claims flagged) | 1 of 99, 1.0% |
| Flagged claims that are false | 1 of 6 |
| Wrong claims flagged | 5 of 5 |
| Right claims confirmed | 70 of 78 |

The false positive is a weekday-hours claim. The business's site gives two sets of hours: its footer says 8 to 5, and its page markup says 8:30 to 5:30. That's a real inconsistency in what it publishes, which staff would want to fix.

Two problems found in the first run were fixed before these results:
- License numbers prefixed differently failed to match.
- A chain's other branches were read as cities the local business serves.

Limits:
- Only five wrong claims turned up, all phones, so recall for the other kinds is untested.
- Several claims repeat what directories say (office hours, license numbers). They're unverified when the site doesn't say, and would be flagged once a fact is entered, so entered facts need to be complete.
- Langfuse isn't wired into this repo, so results are recorded here.

To collect answers, list their claims, or rerun the scores, run these from `packages/service`:

```sh
pnpm exec tsx --env-file=../../.env scripts/fact-accuracy-eval/collect.ts
pnpm exec tsx --env-file=../../.env scripts/fact-accuracy-eval/extract.ts
pnpm exec tsx scripts/fact-accuracy-eval/run.ts
```

`collect.ts` costs about $1 for the full set and only asks what's missing. `extract.ts` keeps labels and lists only answers not yet listed; delete `claims.json` after changing extraction, then label again. New claims are labelled `proposed` until checked. `run.ts --list` prints every claim with its verdict for labelling.
