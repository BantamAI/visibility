import { db } from "@workspace/lib/db/db";
import { brands, citations, prompts } from "@workspace/lib/db/schema";
import type { ModelConfig } from "@workspace/lib/providers";
import type { CheckStatus } from "@workspace/site-audit";
import { and, asc, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { siteAuditBudgetRefusal } from "../run-planner/schedule";
import {
	type SiteAudit,
	type SiteAuditStatus,
	type SubjectAction,
	siteAuditPages,
	siteAuditResults,
	siteAudits,
	subjectActions,
} from "../schema";
import {
	type AuditFlow,
	AuditInProgressError,
	catalogCheck,
	NoWebsiteError,
	requestFullAudit,
	requestRecheckAudit,
} from "../site-audit";
import { SCHEDULED_AUDIT_RETRY_HOURS } from "../site-audit/constants";
import { pageKey, siteDomains } from "../site-audit/quick";
import { recheckDueOn } from "./recheck";

/**
 * The subject's enabled prompts whose answers cite any of `pageUrls`, or any page of its site when
 * there are none, as for a fix to the whole site.
 */
export async function promptsCitingPages(
	subjectId: string,
	website: string,
	pageUrls: readonly string[],
): Promise<string[]> {
	const domains = await siteDomains(subjectId, website);
	if (domains.length === 0) return [];
	const rows = await db
		.selectDistinct({ promptId: citations.promptId, url: citations.url })
		.from(citations)
		.innerJoin(prompts, eq(prompts.id, citations.promptId))
		.where(and(eq(citations.brandId, subjectId), inArray(citations.domain, domains), eq(prompts.enabled, true)));
	const wanted = new Set(pageUrls.flatMap((url) => pageKey(url) ?? []));
	const matched = rows.filter((row) => wanted.size === 0 || wanted.has(pageKey(row.url) ?? ""));
	return [...new Set(matched.map((row) => row.promptId))].sort();
}

const startOfDay = (day: string) => new Date(`${day}T00:00:00Z`);

/** Due, and not yet re-audited, or its re-audit failed or was cancelled a day or more ago. */
const dueFilter = (now: Date) => {
	const retryBefore = new Date(now.getTime() - SCHEDULED_AUDIT_RETRY_HOURS * 3_600_000);
	return and(
		isNotNull(subjectActions.auditId),
		sql`${subjectActions.doneOn} + ${subjectActions.recheckAfterDays} <= (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')::date`,
		or(
			isNull(subjectActions.recheckAuditId),
			sql`EXISTS (SELECT 1 FROM ${siteAudits} WHERE ${siteAudits.id} = ${subjectActions.recheckAuditId} AND ${siteAudits.status} IN ('failed', 'cancelled') AND ${siteAudits.completedAt} < ${retryBefore.toISOString()}::timestamptz)`,
		),
	);
};

/** The subjects with a site fix due to be audited again, for every subject the scope reaches. */
export async function subjectsWithDueSiteRechecks(now = new Date()): Promise<string[]> {
	const rows = await db
		.selectDistinct({ subjectId: subjectActions.subjectId })
		.from(subjectActions)
		.where(dueFilter(now));
	return rows.map(({ subjectId }) => subjectId);
}

export interface StartedSiteRecheck {
	/** The audit queued, which the caller sends a job for. */
	audit: SiteAudit | null;
	/** Why a due re-audit wasn't started. */
	refusal: string | null;
	/** Site fixes given an audit to compare with, queued or found. */
	actionIds: string[];
}

async function link(actionId: string, auditId: string) {
	await db.update(subjectActions).set({ recheckAuditId: auditId }).where(eq(subjectActions.id, actionId));
}

/** A full audit, other than the fix's own, queued or run since the day the fix was due to be checked. */
async function fullAuditSince(action: SubjectAction): Promise<string | null> {
	const [audit] = await db
		.select({ id: siteAudits.id })
		.from(siteAudits)
		.where(
			and(
				eq(siteAudits.subjectId, action.subjectId),
				eq(siteAudits.flow, "full"),
				isNull(siteAudits.focus),
				ne(siteAudits.id, action.auditId as string),
				inArray(siteAudits.status, ["queued", "running", "complete"]),
				gte(siteAudits.createdAt, startOfDay(recheckDueOn(action))),
			),
		)
		.orderBy(asc(siteAudits.createdAt))
		.limit(1);
	return audit?.id ?? null;
}

/** The audit queued for a fix, or the full audit it takes; null while another audit holds the subject's slot. */
type Recheck = { queued: SiteAudit | null; auditId: string } | { refusal: string } | null;

async function recheckAuditFor(
	action: SubjectAction,
	scrapeTargets: readonly ModelConfig[],
	now: Date,
): Promise<Recheck> {
	const { subjectId } = action;
	const checkId = action.checkId as string;
	try {
		if ((catalogCheck(checkId)?.flows ?? ["quick"]).includes("quick")) {
			const audit = await requestRecheckAudit(subjectId, { pages: action.pageUrls ?? [], checkId });
			return { queued: audit, auditId: audit.id };
		}
		const found = await fullAuditSince(action);
		if (found) return { queued: null, auditId: found };
		const refusal = await siteAuditBudgetRefusal(subjectId, scrapeTargets, now);
		if (refusal) return { refusal };
		const audit = await requestFullAudit(subjectId, { trigger: "recheck" });
		return { queued: audit, auditId: audit.id };
	} catch (error) {
		if (error instanceof AuditInProgressError) return null;
		if (error instanceof NoWebsiteError) return { refusal: error.message };
		throw error;
	}
}

/**
 * Audits again the pages of the subject's site fixes that are due. A fix whose check runs in a quick
 * audit gets a quick audit of its pages; one whose check only a full crawl runs takes the first
 * full audit since it was due, or queues one when its cost fits the run planner's budget. One audit
 * runs at a time per subject, so at most one is queued per call; the rest wait for the next.
 */
export async function startDueSiteRechecks(
	subjectId: string,
	scrapeTargets: readonly ModelConfig[],
	now = new Date(),
): Promise<StartedSiteRecheck> {
	const started: StartedSiteRecheck = { audit: null, refusal: null, actionIds: [] };
	const [brand] = await db.select({ enabled: brands.enabled }).from(brands).where(eq(brands.id, subjectId));
	if (!brand?.enabled) return started;
	const due = await db
		.select()
		.from(subjectActions)
		.where(and(eq(subjectActions.subjectId, subjectId), dueFilter(now)))
		.orderBy(asc(subjectActions.createdAt));

	for (const action of due) {
		const recheck = await recheckAuditFor(action, scrapeTargets, now);
		if (!recheck) break;
		if ("refusal" in recheck) {
			started.refusal = recheck.refusal;
			break;
		}
		await link(action.id, recheck.auditId);
		started.actionIds.push(action.id);
		if (recheck.queued) {
			started.audit = recheck.queued;
			break;
		}
	}
	return started;
}

export interface SiteFixPage {
	url: string;
	/** Null when that audit has no result for the page: it wasn't audited, or the check didn't run on it. */
	before: CheckStatus | null;
	after: CheckStatus | null;
}

/** A site fix's check in the audit it was marked done from, and in the audit that looked again. */
export interface SiteFixComparison {
	checkId: string;
	auditedAt: string | null;
	recheck: { auditId: string; flow: AuditFlow; status: SiteAuditStatus; completedAt: string | null } | null;
	/** The site's result, or the worst of the fix's pages'. */
	before: CheckStatus | null;
	/** Null until the re-audit completes. */
	after: CheckStatus | null;
	/** Empty for a problem with the whole site. */
	pages: SiteFixPage[];
}

const SEVERITY: readonly CheckStatus[] = ["fail", "warn", "pass", "info", "not_checked"];

function overall(siteRow: CheckStatus | undefined, pages: readonly (CheckStatus | null)[]): CheckStatus | null {
	if (siteRow) return siteRow;
	return SEVERITY.find((status) => pages.includes(status)) ?? null;
}

type Fixed = Pick<SubjectAction, "id" | "auditId" | "checkId" | "pageUrls" | "recheckAuditId">;

/** Each site fix's check before and after, by action id. Runs in the caller's subject scope. */
export async function siteFixComparisons(actions: readonly Fixed[]): Promise<Map<string, SiteFixComparison>> {
	const fixes = actions.filter((action) => action.auditId && action.checkId);
	const comparisons = new Map<string, SiteFixComparison>();
	if (fixes.length === 0) return comparisons;
	const auditIds = [
		...new Set(
			fixes.flatMap((action) => [action.auditId as string, ...(action.recheckAuditId ? [action.recheckAuditId] : [])]),
		),
	];
	const [audits, results] = await Promise.all([
		db
			.select({
				id: siteAudits.id,
				flow: siteAudits.flow,
				status: siteAudits.status,
				completedAt: siteAudits.completedAt,
			})
			.from(siteAudits)
			.where(inArray(siteAudits.id, auditIds)),
		db
			.select({
				auditId: siteAuditResults.auditId,
				checkId: siteAuditResults.checkId,
				pageUrl: siteAuditPages.url,
				status: siteAuditResults.status,
			})
			.from(siteAuditResults)
			.leftJoin(siteAuditPages, eq(siteAuditPages.id, siteAuditResults.pageId))
			.where(
				and(
					inArray(siteAuditResults.auditId, auditIds),
					inArray(siteAuditResults.checkId, [...new Set(fixes.map((action) => action.checkId as string))]),
				),
			),
	]);
	const auditById = new Map(audits.map((audit) => [audit.id, audit]));

	for (const action of fixes) {
		const resultsOf = (auditId: string | null) => {
			const rows = results.filter((row) => row.auditId === auditId && row.checkId === action.checkId);
			const byPage = new Map(rows.flatMap((row) => (row.pageUrl ? [[pageKey(row.pageUrl) ?? row.pageUrl, row]] : [])));
			return { site: rows.find((row) => row.pageUrl === null)?.status, byPage };
		};
		const source = auditById.get(action.auditId as string);
		const recheck = action.recheckAuditId ? auditById.get(action.recheckAuditId) : undefined;
		const settled = recheck?.status === "complete";
		const before = resultsOf(action.auditId);
		const after = resultsOf(settled ? (recheck?.id ?? null) : null);
		const pages = (action.pageUrls ?? []).map((url) => {
			const key = pageKey(url) ?? url;
			return {
				url,
				before: before.byPage.get(key)?.status ?? null,
				after: settled ? (after.byPage.get(key)?.status ?? null) : null,
			};
		});
		comparisons.set(action.id, {
			checkId: action.checkId as string,
			auditedAt: source?.completedAt?.toISOString() ?? null,
			recheck: recheck
				? {
						auditId: recheck.id,
						flow: recheck.flow,
						status: recheck.status,
						completedAt: recheck.completedAt?.toISOString() ?? null,
					}
				: null,
			before: overall(
				before.site,
				pages.map((page) => page.before),
			),
			after: settled
				? overall(
						after.site,
						pages.map((page) => page.after),
					)
				: null,
			pages,
		});
	}
	return comparisons;
}
