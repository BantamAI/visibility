import { db } from "@workspace/lib/db/db";
import { brands, usageEvents } from "@workspace/lib/db/schema";
import { isUniqueViolation } from "@workspace/lib/db/unique-names";
import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
	type SiteAudit,
	type SiteAuditEvidence,
	type SiteAuditFocus,
	type SiteAuditTrigger,
	siteAuditPages,
	siteAuditResults,
	siteAudits,
} from "../schema";
import { CATALOG_VERSION } from "./catalog";
import {
	AUDIT_LEASE_SECONDS,
	FULL_AUDIT_REQUESTS_PER_PAGE,
	QUICK_AUDIT_BUDGET,
	SITE_AUDIT_LLM_EVENT,
	SITE_AUDIT_VENDOR_EVENT,
	STALE_AUDIT_MINUTES,
} from "./constants";
import { type Fix, rankFixes } from "./fixes";
import type { PageSignals } from "./page-signals";
import {
	CURRENT_SCORECARD,
	type PriorityReason,
	type ReadinessScore,
	type Scorecard,
	type ScoreInput,
	type StoredResult,
	scoreAudit,
} from "./score";
import { siteAuditSettings } from "./settings";
import { assignTemplates } from "./site-wide";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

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

async function queueAudit(
	subjectId: string,
	request: { trigger: SiteAuditTrigger; requestedBy?: string },
	plan: { flow: SiteAudit["flow"]; requestsLimit: number; pagesPlanned: number; focus?: SiteAuditFocus },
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
				trigger: request.trigger,
				requestedBy: request.requestedBy ?? null,
				website,
				catalogVersion: CATALOG_VERSION,
				...plan,
			})
			.returning();
		return audit as SiteAudit;
	} catch (error) {
		if (isUniqueViolation(error, "site_audits_one_active_idx")) throw new AuditInProgressError(subjectId);
		throw error;
	}
}

/**
 * Queues a quick audit of the subject's website. The caller sends the job; until it runs, the audit
 * holds the subject's one active slot, and one whose job never arrives is failed as stale.
 */
export function requestQuickAudit(
	subjectId: string,
	request: { trigger: SiteAuditTrigger; requestedBy?: string },
): Promise<SiteAudit> {
	return queueAudit(subjectId, request, {
		flow: "quick",
		requestsLimit: QUICK_AUDIT_BUDGET.requests,
		pagesPlanned: QUICK_AUDIT_BUDGET.pages,
	});
}

/** The most pages a re-check audits besides the homepage: the quick flow's page budget. */
export const RECHECK_PAGES = QUICK_AUDIT_BUDGET.pages - 1;

/**
 * Queues a quick audit of a fix's pages, after the homepage and in place of the sample, on the
 * quick flow's budget; otherwise as `requestQuickAudit`. Pages past `RECHECK_PAGES` aren't audited.
 */
export function requestRecheckAudit(subjectId: string, focus: SiteAuditFocus): Promise<SiteAudit> {
	const pages = focus.pages.slice(0, RECHECK_PAGES);
	return queueAudit(
		subjectId,
		{ trigger: "recheck" },
		{
			flow: "quick",
			requestsLimit: QUICK_AUDIT_BUDGET.requests,
			pagesPlanned: 1 + pages.length,
			focus: { ...focus, pages },
		},
	);
}

/** Queues a full audit, which crawls up to the subject's page limit; otherwise as `requestQuickAudit`. */
export async function requestFullAudit(
	subjectId: string,
	request: { trigger: SiteAuditTrigger; requestedBy?: string },
): Promise<SiteAudit> {
	const { pageLimit } = await siteAuditSettings(subjectId);
	return queueAudit(subjectId, request, {
		flow: "full",
		requestsLimit: pageLimit * FULL_AUDIT_REQUESTS_PER_PAGE,
		pagesPlanned: pageLimit,
	});
}

/** The subject's latest audit, leaving out re-checks of a fix's pages. */
export async function latestSiteAudit(subjectId: string): Promise<SiteAudit | null> {
	const [audit] = await db
		.select()
		.from(siteAudits)
		.where(and(eq(siteAudits.subjectId, subjectId), isNull(siteAudits.focus)))
		.orderBy(desc(siteAudits.createdAt))
		.limit(1);
	return audit ?? null;
}

/** The subject's audits, newest first, leaving out re-checks of a fix's pages. */
export async function listSiteAudits(
	subjectId: string,
	{ limit, offset }: { limit: number; offset: number },
): Promise<{ audits: SiteAudit[]; total: number }> {
	const history = and(eq(siteAudits.subjectId, subjectId), isNull(siteAudits.focus));
	const [audits, [counted]] = await Promise.all([
		db
			.select()
			.from(siteAudits)
			.where(history)
			.orderBy(desc(siteAudits.createdAt), desc(siteAudits.id))
			.limit(limit)
			.offset(offset),
		db.select({ total: sql<number>`count(*)::int` }).from(siteAudits).where(history),
	]);
	return { audits, total: counted?.total ?? 0 };
}

/** One of the subject's audits, re-checks included; null when the subject has no such audit. */
export async function findSiteAudit(subjectId: string, auditId: string): Promise<SiteAudit | null> {
	const [audit] = await db
		.select()
		.from(siteAudits)
		.where(and(eq(siteAudits.subjectId, subjectId), eq(siteAudits.id, auditId)))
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

const leaseFrom = (now: Date) => new Date(now.getTime() + AUDIT_LEASE_SECONDS * 1000);

/**
 * Starts a queued audit and leases it to the caller, or returns null when it was cancelled or
 * another job holds it. A running full audit whose lease was released or ran out is taken up
 * again where it left off.
 */
export async function claimSiteAudit(auditId: string, now = new Date()): Promise<SiteAudit | null> {
	const [audit] = await db
		.update(siteAudits)
		.set({
			status: "running",
			startedAt: sql`COALESCE(${siteAudits.startedAt}, ${now})`,
			heartbeatAt: now,
			leasedUntil: leaseFrom(now),
		})
		.where(
			and(
				eq(siteAudits.id, auditId),
				or(
					eq(siteAudits.status, "queued"),
					and(
						eq(siteAudits.status, "running"),
						eq(siteAudits.flow, "full"),
						or(isNull(siteAudits.leasedUntil), lt(siteAudits.leasedUntil, now)),
					),
				),
			),
		)
		.returning();
	return audit ?? null;
}

/**
 * Records how many requests a running audit has made so far, and extends the caller's lease;
 * false once it's no longer running.
 */
export async function reportAuditProgress(auditId: string, requestsUsed: number, now = new Date()): Promise<boolean> {
	const running = await db
		.update(siteAudits)
		.set({
			requestsUsed: sql`LEAST(${requestsUsed}, ${siteAudits.requestsLimit})`,
			heartbeatAt: now,
			leasedUntil: leaseFrom(now),
		})
		.where(and(eq(siteAudits.id, auditId), eq(siteAudits.status, "running")))
		.returning({ id: siteAudits.id });
	return running.length > 0;
}

/** Lets the next job in a full audit's chain take it up straight away. */
export async function releaseSiteAudit(auditId: string, now = new Date()): Promise<void> {
	await db
		.update(siteAudits)
		.set({ heartbeatAt: now, leasedUntil: null })
		.where(and(eq(siteAudits.id, auditId), eq(siteAudits.status, "running")));
}

export async function failSiteAudit(auditId: string, error: string, now = new Date()): Promise<boolean> {
	const failed = await db
		.update(siteAudits)
		.set({ status: "failed", error: error.slice(0, 2000), completedAt: now })
		.where(and(eq(siteAudits.id, auditId), eq(siteAudits.status, "running")))
		.returning({ id: siteAudits.id });
	return failed.length > 0;
}

/**
 * Fails the audits whose jobs were lost, for every subject the scope reaches, so they stop holding
 * the active slot. An audit is lost when no job has worked on it for a while, however long it has run.
 */
export async function failStaleAudits(now = new Date()): Promise<number> {
	const cutoff = new Date(now.getTime() - STALE_AUDIT_MINUTES * 60 * 1000);
	const failed = await db
		.update(siteAudits)
		.set({ status: "failed", error: "The audit's job was lost before it finished.", completedAt: now })
		.where(
			and(
				inArray(siteAudits.status, ["queued", "running"]),
				lt(sql`COALESCE(${siteAudits.heartbeatAt}, ${siteAudits.createdAt})`, cutoff),
			),
		)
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
	/** Null when the page didn't answer with HTML. */
	signals?: PageSignals | null;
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
 * Stores audited pages and their results. A result names its page by URL, which must be one of
 * `pages`; a site-wide result names none. Returns each stored page's id by URL.
 */
export async function storeAuditPages(
	tx: Tx,
	audit: { id: string; subjectId: string },
	batch: { pages: readonly AuditPageRun[]; results: readonly AuditResultRun[] },
): Promise<Map<string, string>> {
	const pageIds = new Map<string, string>();
	if (batch.pages.length > 0) {
		const pages = await tx
			.insert(siteAuditPages)
			.values(
				batch.pages.map(({ signals, ...page }) => ({
					...page,
					...signals,
					subjectId: audit.subjectId,
					auditId: audit.id,
				})),
			)
			.returning({ id: siteAuditPages.id, url: siteAuditPages.url });
		for (const page of pages) pageIds.set(page.url, page.id);
	}
	if (batch.results.length > 0) {
		await tx.insert(siteAuditResults).values(
			batch.results.map(({ pageUrl, ...result }) => {
				const pageId = pageUrl === null ? null : pageIds.get(pageUrl);
				if (pageId === undefined) throw new Error(`A ${result.checkId} result names a page not audited: ${pageUrl}`);
				return { ...result, pageId, subjectId: audit.subjectId, auditId: audit.id };
			}),
		);
	}
	return pageIds;
}

/** Locks a running audit for the rest of the transaction; null when it's no longer running. */
export async function lockRunningAudit(
	tx: Tx,
	auditId: string,
): Promise<Pick<SiteAudit, "id" | "subjectId" | "flow" | "blocked"> | null> {
	const [audit] = await tx
		.select({ id: siteAudits.id, subjectId: siteAudits.subjectId, flow: siteAudits.flow, blocked: siteAudits.blocked })
		.from(siteAudits)
		.where(and(eq(siteAudits.id, auditId), eq(siteAudits.status, "running")))
		.for("update");
	return audit ?? null;
}

/** Records which of an audit's pages share a template, once all its pages are stored. */
async function storeTemplates(tx: Tx, auditId: string): Promise<void> {
	const pages = await tx
		.select({
			id: siteAuditPages.id,
			url: sql<string>`COALESCE(${siteAuditPages.finalUrl}, ${siteAuditPages.url})`,
			layoutSignature: siteAuditPages.layoutSignature,
		})
		.from(siteAuditPages)
		.where(eq(siteAuditPages.auditId, auditId));
	// Named by where each page ended up, so a template is never named after a redirect.
	const templates = assignTemplates(pages);
	if (templates.size === 0) return;
	const ids = [...templates.keys()];
	const urls = ids.map((id) => templates.get(id) as string);
	await tx.execute(sql`
		UPDATE ${siteAuditPages} SET template_url = t.url
		FROM unnest(${sql.param(ids)}::uuid[], ${sql.param(urls)}::text[]) AS t(id, url)
		WHERE ${siteAuditPages.id} = t.id AND ${siteAuditPages.auditId} = ${auditId}`);
}

/**
 * Stores what a running audit found, then scores every page and result it has stored, in one
 * transaction. A full audit stores its pages as it crawls, so it completes with only what's left.
 * Returns null, storing nothing, when the audit was cancelled or settled while it ran.
 */
export async function completeSiteAudit(
	auditId: string,
	run: AuditRun,
	now = new Date(),
): Promise<ReadinessScore | null> {
	return db.transaction(async (tx) => {
		const audit = await lockRunningAudit(tx, auditId);
		if (!audit) return null;
		await storeAuditPages(tx, audit, run);
		await storeTemplates(tx, auditId);

		const blocked = run.blockedReason !== null;
		const input = await storedScoreInput({ ...audit, blocked }, tx);
		const score = scoreAudit(input);
		const [{ audited } = { audited: 0 }] = await tx
			.select({ audited: sql<number>`count(*)::int` })
			.from(siteAuditPages)
			.where(and(eq(siteAuditPages.auditId, auditId), sql`${siteAuditPages.httpStatus} IS NOT NULL`));

		await tx
			.update(siteAudits)
			.set({
				status: "complete",
				completedAt: now,
				requestsUsed: sql`LEAST(${run.requestsUsed}, ${siteAudits.requestsLimit})`,
				pagesAudited: audited,
				blocked,
				blockedReason: run.blockedReason,
				leasedUntil: null,
				...scoreColumns(score),
			})
			.where(eq(siteAudits.id, auditId));
		return score;
	});
}

async function storedScoreInput(
	audit: Pick<SiteAudit, "id" | "flow" | "blocked">,
	tx: Tx | typeof db = db,
): Promise<ScoreInput> {
	const [pages, results] = await Promise.all([
		tx
			.select({ id: siteAuditPages.id, priority: siteAuditPages.priority })
			.from(siteAuditPages)
			.where(eq(siteAuditPages.auditId, audit.id)),
		tx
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
			.select({
				id: siteAuditPages.id,
				url: siteAuditPages.url,
				priority: siteAuditPages.priority,
				templateUrl: siteAuditPages.templateUrl,
			})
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
