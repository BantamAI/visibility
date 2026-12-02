import { db } from "@workspace/lib/db/db";
import { brands, usageEvents } from "@workspace/lib/db/schema";
import type { ModelConfig } from "@workspace/lib/providers";
import { eq } from "drizzle-orm";

export const CANARY_RUN_EVENT = "canary_run";
export const CANARY_RUN_FAILED_EVENT = "canary_run_failed";
export const CANARY_USAGE_EVENTS = [CANARY_RUN_EVENT, CANARY_RUN_FAILED_EVENT];

/**
 * One usage event per canary run, failed ones too, since some vendors bill them. Never fails the
 * caller: the call already happened.
 */
export async function recordCanaryRun(input: {
	subjectId: string;
	config: ModelConfig;
	failed: boolean;
	costUsd: number | null;
}): Promise<void> {
	try {
		const [brand] = await db
			.select({ organizationId: brands.organizationId })
			.from(brands)
			.where(eq(brands.id, input.subjectId))
			.limit(1);
		if (!brand) throw new Error(`No subject ${input.subjectId}`);
		await db.insert(usageEvents).values({
			organizationId: brand.organizationId,
			brandId: input.subjectId,
			eventType: input.failed ? CANARY_RUN_FAILED_EVENT : CANARY_RUN_EVENT,
			provider: input.config.provider,
			model: input.config.model,
			webSearchEnabled: input.config.webSearch,
			units: 1,
			estimatedCostUsd: input.costUsd === null ? null : input.costUsd.toFixed(6),
		});
	} catch (error) {
		console.error("[location-canaries] Couldn't record a canary run's usage:", error);
	}
}
