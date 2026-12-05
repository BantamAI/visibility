import { db } from "@workspace/lib/db/db";
import { brands, usageEvents } from "@workspace/lib/db/schema";
import { isUniqueViolation } from "@workspace/lib/db/unique-names";
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import {
	type SiteAudit,
	type SiteAuditEvidence,
	type SiteAuditTrigger,
	siteAuditPages,
	siteAuditResults,
	siteAudits,
} from "../schema";
import { CATALOG_VERSION } from "./catalog";
import { QUICK_AUDIT_BUDGET, SITE_AUDIT_LLM_EVENT, SITE_AUDIT_VENDOR_EVENT, STALE_AUDIT_MINUTES } from "./constants";
import { type Fix, rankFixes } from "./fixes";
import {
	CURRENT_SCORECARD,
	type PriorityReason,
	type ReadinessScore,
	type Scorecard,
	type ScoreInput,
	type StoredResult,
	scoreAudit,
} from "./score";

export class AuditInProgressError extends Error {
	override name = "AuditInProgressError";
	constructor(readonly subjectId: string) {
		super("An audit of this site is already queued or running.");
	}
}

export class NoWebsiteError extends Error {
	override name = "NoWebsiteError";
	constructor(readonly subjectId: string) {
		super("The subject has no website to audit.");
	}
}

/**
 * Queues a quick audit of the subject's website. The caller sends the job; until it runs, the audit
 * holds the subject's one active slot, and one whose job never arrives is failed as stale.
 */
export async function requestQuickAudit(
	subjectId: string,
	request: { trigger: SiteAuditTrigger; requestedBy?: string },
): Promise<SiteAudit> {
	await failStaleAudits();
	const [brand] = await db.select({ website: brands.website }).from(brands).where(eq(brands.id, subjectId)).limit(1);
	const website = brand?.website?.trim();
	if (!website) throw new NoWebsiteError(subjectId);
	try {
		const [audit] = await db
			.insert(siteAudits)
			.values({
				subjectId,
				flow: "quick",
				trigger: request.trigger,
				requestedBy: request.requestedBy ?? null,
				website,
				catalogVersion: CATALOG_VERSION,
				requestsLimit: QUICK_AUDIT_BUDGET.requests,
				pagesPlanned: QUICK_AUDIT_BUDGET.pages,
			})
			.returning();
		return audit as SiteAudit;
	} catch (error) {
		if (isUniqueViolation(error, "site_audits_one_active_idx")) throw new AuditInProgressError(subjectId);
		throw error;
	}
}

export async function latestSiteAudit(subjectId: string): Promise<SiteAudit | null> {
	const [audit] = await db
		.select()
		.from(siteAudits)
		.where(eq(siteAudits.subjectId, subjectId))
		.orderBy(desc(siteAudits.createdAt))
		.limit(1);
	return audit ?? null;
}

/** Returns false when the audit had already settled. */
export async function cancelSiteAudit(auditId: string, now = new Date()): Promise<boolean> {
	const cancelled = await db
		.update(siteAudits)
		.set({ status: "cancelled", completedAt: now })
		.where(and(eq(siteAudits.id, auditId), inArray(siteAudits.status, ["queued", "running"])))
		.returning({ id: siteAudits.id });
	return cancelled.length > 0;
}

/** Starts a queued audit, or returns null when it was cancelled or already started. */
export async function claimSiteAudit(auditId: string, now = new Date()): Promise<SiteAudit | null> {
	const [audit] = await db
		.update(siteAudits)
		.set({ status: "running", startedAt: now })
		.where(and(eq(siteAudits.id, auditId), eq(siteAudits.status, "queued")))
		.returning();
	return audit ?? null;
}

/** Records how many requests a running audit has made so far; false once it's no longer running. */
export async function reportAuditProgress(auditId: string, requestsUsed: number): Promise<boolean> {
	const running = await db
		.update(siteAudits)
		.set({ requestsUsed: sql`LEAST(${requestsUsed}, ${siteAudits.requestsLimit})` })
		.where(and(eq(siteAudits.id, auditId), eq(siteAudits.status, "running")))
		.returning({ id: siteAudits.id });
	return running.length > 0;
}

export async function failSiteAudit(auditId: string, error: string, now = new Date()): Promise<boolean> {
	const failed = await db
		.update(siteAudits)
		.set({ status: "failed", error: error.slice(0, 2000), completedAt: now })
		.where(and(eq(siteAudits.id, auditId), eq(siteAudits.status, "running")))
		.returning({ id: siteAudits.id });
	return failed.length > 0;
}

/** Fails the audits whose jobs were lost, for every subject the scope reaches, so they stop holding the active slot. */
export async function failStaleAudits(now = new Date()): Promise<number> {
	const cutoff = new Date(now.getTime() - STALE_AUDIT_MINUTES * 60 * 1000);
	const failed = await db
		.update(siteAudits)
		.set({ status: "failed", error: "The audit's job was lost before it finished.", completedAt: now })
		.where(and(inArray(siteAudits.status, ["queued", "running"]), lt(siteAudits.createdAt, cutoff)))
		.returning({ id: siteAudits.id });
	return failed.length;
}

export interface AuditPageRun {
	url: string;
	finalUrl: string | null;
	httpStatus: number | null;
	priority: PriorityReason[];
	contentHash: string | null;
	fetchedAt: Date | null;
}

export interface AuditResultRun {
	checkId: string;
	/** The page the result is for, or null for the whole site. */
	pageUrl: string | null;
	status: StoredResult["status"];
	evidence: SiteAuditEvidence;
	fix: string | null;
}

export interface AuditRun {
	requestsUsed: number;
	/** Why the site kept the audit out, or null when it didn't. */
	blockedReason: string | null;
	pages: AuditPageRun[];
	results: AuditResultRun[];
}

function scoreColumns(score: ReadinessScore) {
	return {
		score: score.score,
		checkedShare: score.checkedShare,
		tierSubtotals: score.tiers,
		cap: score.cap,
		scoredVersion: score.scorecardVersion,
	};
}

/**
 * Stores what a running audit found and its score, in one transaction. Returns null, storing
 * nothing, when the audit was cancelled or settled while it ran.
 */
export async function completeSiteAudit(
	auditId: string,
	run: AuditRun,
	now = new Date(),
): Promise<ReadinessScore | null> {
	return db.transaction(async (tx) => {
		const [audit] = await tx
			.select({ subjectId: siteAudits.subjectId, flow: siteAudits.flow })
			.from(siteAudits)
			.where(and(eq(siteAudits.id, auditId), eq(siteAudits.status, "running")))
			.for("update");
		if (!audit) return null;

		const score = scoreAudit({
			flow: audit.flow,
			blocked: run.blockedReason !== null,
			pages: run.pages.map((page) => ({ id: page.url, priority: page.priority })),
			results: run.results.map((result) => ({
				checkId: result.checkId,
				pageId: result.pageUrl,
				status: result.status,
			})),
		});

		const pageIds = new Map<string, string>();
		if (run.pages.length > 0) {
			const pages = await tx
				.insert(siteAuditPages)
				.values(run.pages.map((page) => ({ ...page, subjectId: audit.subjectId, auditId })))
				.returning({ id: siteAuditPages.id, url: siteAuditPages.url });
			for (const page of pages) pageIds.set(page.url, page.id);
		}
		if (run.results.length > 0) {
			await tx.insert(siteAuditResults).values(
				run.results.map(({ pageUrl, ...result }) => {
					const pageId = pageUrl === null ? null : pageIds.get(pageUrl);
					if (pageId === undefined) throw new Error(`A ${result.checkId} result names a page not audited: ${pageUrl}`);
					return { ...result, pageId, subjectId: audit.subjectId, auditId };
				}),
			);
		}

		await tx
			.update(siteAudits)
			.set({
				status: "complete",
				completedAt: now,
				requestsUsed: run.requestsUsed,
				pagesAudited: run.pages.filter((page) => page.httpStatus !== null).length,
				blocked: run.blockedReason !== null,
				blockedReason: run.blockedReason,
				...scoreColumns(score),
			})
			.where(eq(siteAudits.id, auditId));
		return score;
	});
}

async function storedScoreInput(audit: Pick<SiteAudit, "id" | "flow" | "blocked">): Promise<ScoreInput> {
	const [pages, results] = await Promise.all([
		db
			.select({ id: siteAuditPages.id, priority: siteAuditPages.priority })
			.from(siteAuditPages)
			.where(eq(siteAuditPages.auditId, audit.id)),
		db
			.select({ checkId: siteAuditResults.checkId, pageId: siteAuditResults.pageId, status: siteAuditResults.status })
			.from(siteAuditResults)
			.where(eq(siteAuditResults.auditId, audit.id)),
	]);
	return { flow: audit.flow, blocked: audit.blocked, pages, results };
}

/** The ranked fix list of a complete audit, under the current catalog; null when the audit hasn't completed. */
export async function siteAuditFixes(auditId: string): Promise<Fix[] | null> {
	const [audit] = await db
		.select({ flow: siteAudits.flow, blocked: siteAudits.blocked, status: siteAudits.status })
		.from(siteAudits)
		.where(eq(siteAudits.id, auditId))
		.limit(1);
	if (audit?.status !== "complete") return null;
	const [pages, results] = await Promise.all([
		db
			.select({ id: siteAuditPages.id, url: siteAuditPages.url, priority: siteAuditPages.priority })
			.from(siteAuditPages)
			.where(eq(siteAuditPages.auditId, auditId)),
		db
			.select({
				checkId: siteAuditResults.checkId,
				pageId: siteAuditResults.pageId,
				status: siteAuditResults.status,
				evidence: siteAuditResults.evidence,
			})
			.from(siteAuditResults)
			.where(eq(siteAuditResults.auditId, auditId)),
	]);
	return rankFixes({ flow: audit.flow, blocked: audit.blocked, pages, results });
}

/**
 * Re-derives the score of every complete audit scored under an older scorecard, for every subject
 * the scope reaches. Raw results are never changed, so an audit can be re-scored again later.
 */
export async function rescoreSiteAudits(scorecard: Scorecard = CURRENT_SCORECARD): Promise<number> {
	const stale = await db
		.select({ id: siteAudits.id, flow: siteAudits.flow, blocked: siteAudits.blocked })
		.from(siteAudits)
		.where(and(eq(siteAudits.status, "complete"), lt(siteAudits.scoredVersion, scorecard.version)))
		.orderBy(asc(siteAudits.createdAt));
	let rescored = 0;
	for (const audit of stale) {
		const score = scoreAudit(await storedScoreInput(audit), scorecard);
		const updated = await db
			.update(siteAudits)
			.set(scoreColumns(score))
			.where(and(eq(siteAudits.id, audit.id), lt(siteAudits.scoredVersion, scorecard.version)))
			.returning({ id: siteAudits.id });
		rescored += updated.length;
	}
	return rescored;
}

/**
 * Records an LLM or vendor call an audit paid for: as a usage event, so it counts in the
 * subject's spend, and on the audit's own cost.
 */
export async function recordAuditSpend(
	auditId: string,
	spend: { kind: "llm" | "vendor"; provider: string; model?: string; units?: number; costUsd: number },
): Promise<void> {
	await db.transaction(async (tx) => {
		const [audit] = await tx
			.update(siteAudits)
			.set({ costUsd: sql`${siteAudits.costUsd} + ${spend.costUsd}` })
			.where(eq(siteAudits.id, auditId))
			.returning({ subjectId: siteAudits.subjectId });
		if (!audit) throw new Error(`No site audit ${auditId}`);
		const [brand] = await tx
			.select({ organizationId: brands.organizationId })
			.from(brands)
			.where(eq(brands.id, audit.subjectId))
			.limit(1);
		if (!brand) throw new Error(`No subject ${audit.subjectId}`);
		await tx.insert(usageEvents).values({
			organizationId: brand.organizationId,
			brandId: audit.subjectId,
			eventType: spend.kind === "llm" ? SITE_AUDIT_LLM_EVENT : SITE_AUDIT_VENDOR_EVENT,
			provider: spend.provider,
			model: spend.model ?? null,
			units: spend.units ?? 1,
			estimatedCostUsd: spend.costUsd.toFixed(6),
		});
	});
}
