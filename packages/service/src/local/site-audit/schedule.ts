import { db } from "@workspace/lib/db/db";
import { brands } from "@workspace/lib/db/schema";
import type { ModelConfig } from "@workspace/lib/providers";
import { and, eq, gt, inArray, or } from "drizzle-orm";
import { siteAuditBudgetRefusal } from "../run-planner/schedule";
import { type SiteAudit, siteAuditSettings as settingsTable, siteAudits } from "../schema";
import { AuditInProgressError, NoWebsiteError, requestFullAudit } from "./audits";
import { FULL_AUDIT_INTERVAL_DAYS, SCHEDULED_AUDIT_RETRY_HOURS } from "./constants";
import { siteAuditSettings } from "./settings";

export interface ScheduledAudit {
	/** The full audit queued, which the caller sends a job for. */
	audit: SiteAudit | null;
	/** Why a due audit wasn't started. */
	refusal: string | null;
}

const NOTHING: ScheduledAudit = { audit: null, refusal: null };

/** Subjects with monthly full audits on. Needs agency access, since it reads every subject. */
export async function subjectsWithMonthlyAudits(): Promise<string[]> {
	const rows = await db
		.select({ subjectId: settingsTable.subjectId })
		.from(settingsTable)
		.where(eq(settingsTable.monthlyFullAudit, true));
	return rows.map((row) => row.subjectId);
}

/**
 * Due when no full audit, scheduled or started by staff, has been queued, run or completed within
 * the interval. One that failed or was cancelled waits a day before the next try, so a site that
 * keeps failing isn't fetched every hour.
 */
async function fullAuditDue(subjectId: string, now: Date): Promise<boolean> {
	const intervalStart = new Date(now.getTime() - FULL_AUDIT_INTERVAL_DAYS * 86_400_000);
	const retryStart = new Date(now.getTime() - SCHEDULED_AUDIT_RETRY_HOURS * 3_600_000);
	const [recent] = await db
		.select({ id: siteAudits.id })
		.from(siteAudits)
		.where(
			and(
				eq(siteAudits.subjectId, subjectId),
				eq(siteAudits.flow, "full"),
				or(
					and(inArray(siteAudits.status, ["queued", "running", "complete"]), gt(siteAudits.createdAt, intervalStart)),
					and(inArray(siteAudits.status, ["failed", "cancelled"]), gt(siteAudits.createdAt, retryStart)),
				),
			),
		)
		.limit(1);
	return !recent;
}

/**
 * Queues the subject's monthly full audit when it's due and its cost still fits the run planner's
 * budget; prompts or scans added since the setting was saved can push it over.
 */
export async function startScheduledFullAudit(
	subjectId: string,
	scrapeTargets: readonly ModelConfig[],
	now = new Date(),
): Promise<ScheduledAudit> {
	const { monthlyFullAudit } = await siteAuditSettings(subjectId);
	if (!monthlyFullAudit) return NOTHING;
	const [brand] = await db.select({ enabled: brands.enabled }).from(brands).where(eq(brands.id, subjectId));
	if (!brand?.enabled) return NOTHING;
	if (!(await fullAuditDue(subjectId, now))) return NOTHING;

	const refusal = await siteAuditBudgetRefusal(subjectId, scrapeTargets, now);
	if (refusal) return { audit: null, refusal };
	try {
		return { audit: await requestFullAudit(subjectId, { trigger: "schedule" }), refusal: null };
	} catch (error) {
		if (error instanceof AuditInProgressError) return NOTHING;
		if (error instanceof NoWebsiteError) return { audit: null, refusal: error.message };
		throw error;
	}
}
