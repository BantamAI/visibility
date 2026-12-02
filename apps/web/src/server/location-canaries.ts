import { createServerFn } from "@tanstack/react-start";
import { getModelMeta } from "@workspace/config/models";
import { describeProvider } from "@workspace/lib/providers";
import {
	CANARY_INTERVAL_DAYS,
	canaryMonthlyBudgetUsd,
	canaryReport,
	DEGRADED_AFTER_WEEKS,
	DEGRADED_BELOW,
	passRate,
} from "@workspace/service/local/location-canaries";
import { isAdmin, requireAuthSession } from "@/lib/auth/helpers";

/** Canaries can outlive their provider's removal from the registry. */
function providerName(id: string): string {
	try {
		return describeProvider(id).name;
	} catch {
		return id;
	}
}

const engineName = (id: string) => getModelMeta(id).label;

const METERS_PER_MILE = 1609.344;

export const getLocationCanariesFn = createServerFn({ method: "GET" }).handler(async () => {
	const session = await requireAuthSession();
	if (!isAdmin(session)) throw new Error("Unauthorized: Admin access required");
	const report = await canaryReport();
	return {
		intervalDays: CANARY_INTERVAL_DAYS,
		degradedBelow: DEGRADED_BELOW,
		degradedAfterWeeks: DEGRADED_AFTER_WEEKS,
		budgetUsd: canaryMonthlyBudgetUsd(),
		spentThisMonthUsd: report.spentThisMonthUsd,
		weekStarts: report.weekStarts,
		routes: report.routes.map((route) => ({
			key: `${route.model}|${route.provider}`,
			engine: engineName(route.model),
			provider: providerName(route.provider),
			degraded: route.degraded,
			degradedSince: route.degradedSince,
			weeks: route.weeks.map(
				(week) => week && { checks: week.checks, judged: week.judged, passed: week.passed, rate: passRate(week) },
			),
		})),
		recent: report.recent.map((canary) => ({
			id: canary.id,
			subjectName: canary.subjectName,
			areaName: canary.areaName,
			city: [canary.location.city, canary.location.region].filter(Boolean).join(", ") || null,
			weekStart: canary.weekStart,
			engine: engineName(canary.model),
			provider: providerName(canary.provider),
			tier: canary.fidelityTier,
			status: canary.status,
			verdict: canary.verdict,
			cityMatch: canary.cityMatch,
			probeAnswer: canary.probeAnswer,
			businessesNamed: canary.businessesNamed,
			businessesPlaced: canary.businessesPlaced,
			medianMiles: canary.medianMiles,
			radiusMiles: canary.radiusMeters / METERS_PER_MILE,
			costUsd: canary.costUsd,
			lastError: canary.lastError,
			createdAt: canary.createdAt.toISOString(),
		})),
	};
});
