import * as Sentry from "@sentry/node";
import { parseScrapeTargets } from "@workspace/config/scrape-targets";
import { db } from "@workspace/lib/db/db";
import { getProvider } from "@workspace/lib/providers";
import {
	canaryMonthlyBudgetUsd,
	canarySpendThisMonth,
	failStaleCanaries,
	LOCATION_CANARY_QUEUE,
	type LocationCanaryData,
	rollUpCanaryWeeks,
	runCanary,
	type StartedCanary,
	startDueCanaries,
} from "@workspace/service/local/location-canaries";
import { subjectRunSchedules } from "@workspace/service/local/schema";
import { withSubject } from "@workspace/service/local/tenancy";
import { eq } from "drizzle-orm";
import type { Job, PgBoss } from "pg-boss";
import { getBoss } from "../boss";
import { extractor, placesProvider } from "./named-businesses";

const canaries = (count: number) => `${count} canar${count === 1 ? "y" : "ies"}`;

function reportHeld(held: number, budgetUsd: number): void {
	const message = `Held back ${canaries(held)}: this month's canaries have reached the $${budgetUsd.toFixed(2)} agency budget (CANARY_MONTHLY_BUDGET_USD).`;
	console.warn(`[location-canaries] ${message}`);
	Sentry.withScope((scope) => {
		scope.setLevel("warning");
		scope.setTag("scheduler", "canary-budget");
		scope.setFingerprint(["canary-budget"]);
		Sentry.captureMessage(message, "warning");
	});
}

async function queueCanaries(boss: PgBoss, subjectId: string, started: readonly StartedCanary[]): Promise<void> {
	await boss.insert(
		LOCATION_CANARY_QUEUE,
		started.map((canary) => ({
			data: { brandId: subjectId, canaryId: canary.id } satisfies LocationCanaryData,
			singletonKey: canary.id,
			group: { id: canary.provider, tier: canary.provider },
		})),
	);
}

/**
 * Recounts each route's weeks, then starts this week's canaries for every enabled schedule, one
 * subject at a time, while the agency's canary budget for the month has room. Runs with agency
 * access to find the subjects and count every subject's canary spend.
 */
export async function startLocationCanariesJob(): Promise<void> {
	const lost = await failStaleCanaries();
	if (lost > 0) console.warn(`[location-canaries] Failed ${canaries(lost)} whose jobs were lost`);
	await rollUpCanaryWeeks();

	const scrapeTargets = parseScrapeTargets(process.env.SCRAPE_TARGETS);
	const budgetUsd = canaryMonthlyBudgetUsd();
	let allowanceUsd = budgetUsd - (await canarySpendThisMonth());
	let held = 0;
	const enabled = await db
		.select({ subjectId: subjectRunSchedules.subjectId })
		.from(subjectRunSchedules)
		.where(eq(subjectRunSchedules.enabled, true));

	for (const { subjectId } of enabled) {
		try {
			const started = await withSubject(subjectId, () =>
				startDueCanaries(subjectId, scrapeTargets, Math.max(0, allowanceUsd)),
			);
			allowanceUsd -= started.estimatedCostUsd;
			held += started.heldForBudget;
			if (started.canaries.length === 0) continue;
			await queueCanaries(getBoss(), subjectId, started.canaries);
			console.log(`[location-canaries] Started ${canaries(started.canaries.length)} for ${subjectId}`);
		} catch (error) {
			// One subject's failure mustn't hold up the others; its canaries are due again next tick.
			console.error(`[location-canaries] Couldn't start canaries for ${subjectId}:`, error);
			Sentry.captureException(error);
		}
	}
	if (held > 0) reportHeld(held, budgetUsd);
}

/** One canary: its prompts on its route, then its verdict. A failure is retried by the queue until it's final. */
export async function locationCanaryJob(jobs: Job<LocationCanaryData>[]): Promise<void> {
	const deps = { getProvider, extract: extractor(), places: placesProvider() };
	for (const job of jobs) await runCanary(job.data.canaryId, deps);
}
