import { createServerFn } from "@tanstack/react-start";
import {
	CAPPED_SCORE,
	CATALOG_VERSION,
	CHECK_CATALOG,
	isScored,
	scopeIn,
	TIER_WEIGHT,
} from "@workspace/service/local/site-audit";

/** The published scorecard: every check with its tier, weight, audits and sources, read from the catalog itself. */
export const getReadinessMethodologyFn = createServerFn({ method: "GET" }).handler(() => ({
	scorecardVersion: CATALOG_VERSION,
	tierWeights: TIER_WEIGHT,
	cappedScore: CAPPED_SCORE,
	checks: CHECK_CATALOG.map((entry) => ({
		id: entry.id,
		title: entry.title,
		tier: entry.tier,
		weight: entry.weight,
		scored: isScored(entry),
		parked: entry.parked ?? null,
		scopes: entry.flows.map((flow) => ({ flow, scope: scopeIn(entry, flow) })),
		sources: [...entry.sources],
	})),
}));

export type ReadinessMethodology = Awaited<ReturnType<typeof getReadinessMethodologyFn>>;
