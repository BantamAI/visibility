import { db } from "@workspace/lib/db/db";
import type { ModelConfig } from "@workspace/lib/providers";
import { eq } from "drizzle-orm";
import { siteAuditBudgetRefusal } from "../run-planner/schedule";
import { siteAuditSettings as settingsTable } from "../schema";
import { PAGE_LIMIT } from "./constants";

export interface SiteAuditSettings {
	pageLimit: number;
	monthlyFullAudit: boolean;
}

export class SiteAuditSettingsError extends Error {
	override name = "SiteAuditSettingsError";
}

export async function siteAuditSettings(subjectId: string): Promise<SiteAuditSettings> {
	const [row] = await db
		.select({ pageLimit: settingsTable.pageLimit, monthlyFullAudit: settingsTable.monthlyFullAudit })
		.from(settingsTable)
		.where(eq(settingsTable.subjectId, subjectId));
	return { pageLimit: row?.pageLimit ?? PAGE_LIMIT.default, monthlyFullAudit: row?.monthlyFullAudit ?? false };
}

/**
 * The page limit takes effect from the next full audit. Monthly audits can't be turned on while
 * they'd take the subject over its run planner budget.
 */
export async function saveSiteAuditSettings(
	subjectId: string,
	input: SiteAuditSettings,
	scrapeTargets: readonly ModelConfig[],
): Promise<SiteAuditSettings> {
	const { pageLimit, monthlyFullAudit } = input;
	if (!Number.isInteger(pageLimit) || pageLimit < PAGE_LIMIT.min || pageLimit > PAGE_LIMIT.max) {
		throw new SiteAuditSettingsError(
			`Page limit must be a whole number from ${PAGE_LIMIT.min} to ${PAGE_LIMIT.max.toLocaleString("en-US")}`,
		);
	}
	if (monthlyFullAudit) {
		const refusal = await siteAuditBudgetRefusal(subjectId, scrapeTargets);
		if (refusal) throw new SiteAuditSettingsError(refusal);
	}
	const settings = { pageLimit, monthlyFullAudit };
	await db
		.insert(settingsTable)
		.values({ subjectId, ...settings })
		.onConflictDoUpdate({ target: settingsTable.subjectId, set: settings });
	return settings;
}
