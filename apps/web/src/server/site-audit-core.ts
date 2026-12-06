/**
 * Every read runs in the subject's own scope, so an audit or page id from another subject is
 * missing here even when the caller reaches every subject.
 */
import { type SiteAuditSummary, siteAuditSummary } from "@workspace/service/api/v1/site-audits";
import type { SiteAudit } from "@workspace/service/local/schema";
import {
	type AuditFlow,
	cancelSiteAudit,
	crawlSummary,
	FULL_SITE_AUDIT_JOB_OPTIONS,
	findSiteAudit,
	latestSiteAudit,
	listSiteAudits,
	RUN_SITE_AUDIT_QUEUE,
	RUN_SITE_AUDIT_QUEUE_OPTIONS,
	requestFullAudit,
	requestQuickAudit,
	type SiteAuditView,
	siteAuditPageView,
	siteAuditView,
} from "@workspace/service/local/site-audit";
import { withSubject } from "@workspace/service/local/tenancy";
import { getBoss } from "@/lib/boss-client";

const FLOWS = {
	quick: { request: requestQuickAudit, job: RUN_SITE_AUDIT_QUEUE_OPTIONS },
	full: { request: requestFullAudit, job: FULL_SITE_AUDIT_JOB_OPTIONS },
} satisfies Record<AuditFlow, unknown>;

/** Throws `AuditInProgressError` or `NoWebsiteError` when the audit can't be queued. */
export async function startSiteAudit(brandId: string, flow: AuditFlow, requestedBy: string): Promise<SiteAuditSummary> {
	const audit = await withSubject(brandId, () => FLOWS[flow].request(brandId, { trigger: "manual", requestedBy }));
	try {
		const boss = await getBoss();
		await boss.send(RUN_SITE_AUDIT_QUEUE, { brandId, auditId: audit.id }, FLOWS[flow].job);
	} catch (error) {
		// Without its job the audit would hold the subject's one active slot until it went stale.
		await withSubject(brandId, () => cancelSiteAudit(audit.id));
		throw error;
	}
	return siteAuditSummary(audit, null);
}

async function summarize(audit: SiteAudit): Promise<SiteAuditSummary> {
	return siteAuditSummary(audit, audit.flow === "full" ? await crawlSummary(audit.id) : null);
}

export function latestSiteAuditSummary(brandId: string): Promise<SiteAuditSummary | null> {
	return withSubject(brandId, async () => {
		const audit = await latestSiteAudit(brandId);
		return audit && summarize(audit);
	});
}

export function siteAuditHistory(brandId: string, page: { limit: number; offset: number }) {
	return withSubject(brandId, async () => {
		const { audits, total } = await listSiteAudits(brandId, page);
		return { data: await Promise.all(audits.map(summarize)), total };
	});
}

export function siteAuditSummaryById(brandId: string, auditId: string): Promise<SiteAuditSummary | null> {
	return withSubject(brandId, async () => {
		const audit = await findSiteAudit(brandId, auditId);
		return audit && summarize(audit);
	});
}

/**
 * `cancelled` is false when the audit had already settled; `audit` is how it stands afterwards.
 * The worker notices the cancellation and stops at its next step.
 */
export function cancelSiteAuditById(
	brandId: string,
	auditId: string,
): Promise<{ found: false } | { found: true; cancelled: boolean; audit: SiteAuditSummary }> {
	return withSubject(brandId, async () => {
		if (!(await findSiteAudit(brandId, auditId))) return { found: false };
		const cancelled = await cancelSiteAudit(auditId);
		const audit = await findSiteAudit(brandId, auditId);
		if (!audit) return { found: false };
		return { found: true, cancelled, audit: await summarize(audit) };
	});
}

export type CompletedAuditRead<T> =
	| { found: false }
	| { found: true; status: SiteAudit["status"]; data: null }
	| { found: true; status: "complete"; data: T };

/** `data` is null for an audit that hasn't completed, since only a complete audit has results to rank. */
function readCompletedAudit<T>(
	brandId: string,
	auditId: string,
	read: (audit: SiteAudit) => Promise<T>,
): Promise<CompletedAuditRead<T>> {
	return withSubject(brandId, async () => {
		const audit = await findSiteAudit(brandId, auditId);
		if (!audit) return { found: false };
		if (audit.status !== "complete") return { found: true, status: audit.status, data: null };
		return { found: true, status: "complete", data: await read(audit) };
	});
}

export function siteAuditFixList(brandId: string, auditId: string) {
	return readCompletedAudit(brandId, auditId, async (audit) => (await siteAuditView(audit.id))?.fixes ?? []);
}

/** Each audited page with the status of every page-level check on it, most important pages first. */
export function siteAuditPageResults(brandId: string, auditId: string, page: { limit: number; offset: number }) {
	return readCompletedAudit(brandId, auditId, async (audit) => {
		const view = await siteAuditView(audit.id);
		const pages = view?.pages ?? [];
		const checks = view?.pageChecks ?? [];
		const column = new Map(checks.map((check, index) => [check.id, index]));
		const statuses = new Map<string, Omit<SiteAuditView["grid"][number], "pageId">[]>();
		for (const { pageId, checkId, status } of view?.grid ?? []) {
			statuses.set(pageId, [...(statuses.get(pageId) ?? []), { checkId, status }]);
		}
		return {
			checks,
			data: pages.slice(page.offset, page.offset + page.limit).map((auditedPage) => ({
				...auditedPage,
				results: (statuses.get(auditedPage.id) ?? []).sort(
					(a, b) => (column.get(a.checkId) ?? 0) - (column.get(b.checkId) ?? 0),
				),
			})),
			total: pages.length,
		};
	});
}

export function siteAuditSiteResults(brandId: string, auditId: string) {
	return readCompletedAudit(brandId, auditId, async (audit) => (await siteAuditView(audit.id))?.siteResults ?? []);
}

/** Null when the subject has no such audit or the audit no such page. */
export function siteAuditPageDetail(brandId: string, auditId: string, pageId: string) {
	return withSubject(brandId, async () => {
		const audit = await findSiteAudit(brandId, auditId);
		return audit && siteAuditPageView(audit.id, pageId);
	});
}
