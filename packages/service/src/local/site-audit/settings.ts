import { db } from "@workspace/lib/db/db";
import { eq } from "drizzle-orm";
import { siteAuditSettings as settingsTable } from "../schema";
import { PAGE_LIMIT } from "./constants";

export interface SiteAuditSettings {
	pageLimit: number;
}

export class SiteAuditSettingsError extends Error {
	override name = "SiteAuditSettingsError";
}

export async function siteAuditSettings(subjectId: string): Promise<SiteAuditSettings> {
	const [row] = await db
		.select({ pageLimit: settingsTable.pageLimit })
		.from(settingsTable)
		.where(eq(settingsTable.subjectId, subjectId));
	return { pageLimit: row?.pageLimit ?? PAGE_LIMIT.default };
}

/** Takes effect from the next full audit. */
export async function saveSiteAuditSettings(subjectId: string, input: SiteAuditSettings): Promise<SiteAuditSettings> {
	const { pageLimit } = input;
	if (!Number.isInteger(pageLimit) || pageLimit < PAGE_LIMIT.min || pageLimit > PAGE_LIMIT.max) {
		throw new SiteAuditSettingsError(
			`Page limit must be a whole number from ${PAGE_LIMIT.min} to ${PAGE_LIMIT.max.toLocaleString("en-US")}`,
		);
	}
	await db
		.insert(settingsTable)
		.values({ subjectId, pageLimit })
		.onConflictDoUpdate({ target: settingsTable.subjectId, set: { pageLimit } });
	return { pageLimit };
}
