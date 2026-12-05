import { db } from "@workspace/lib/db/db";
import type { CheckStatus } from "@workspace/site-audit";
import { and, eq } from "drizzle-orm";
import { type SiteAuditEvidence, siteAuditPages, siteAuditResults, siteAudits } from "../schema";
import { type CatalogCheck, CHECK_CATALOG, type CheckTier, catalogCheck, isScored } from "./catalog";
import { type Fix, rankFixes } from "./fixes";
import type { PriorityReason } from "./score";
import type { CheckSource } from "./sources";

export interface AuditCheck {
	id: string;
	title: string;
	tier: CheckTier;
	/** An optional (O) or parked check, which doesn't move the score. */
	optional: boolean;
}

export interface AuditPageView {
	id: string;
	url: string;
	finalUrl: string | null;
	httpStatus: number | null;
	priority: PriorityReason[];
}

export interface AuditResultView extends AuditCheck {
	status: CheckStatus;
	evidence: SiteAuditEvidence;
	fix: string | null;
	sources: readonly CheckSource[];
}

export interface SiteAuditView {
	pages: AuditPageView[];
	/** The page-level checks with a result on any page: the grid's columns. */
	pageChecks: AuditCheck[];
	grid: { pageId: string; checkId: string; status: CheckStatus }[];
	siteResults: AuditResultView[];
	fixes: Fix[];
}

const TIER_ORDER: readonly CheckTier[] = ["G1", "G2", "E", "I", "O"];
const STATUS_ORDER: readonly CheckStatus[] = ["fail", "warn", "pass", "info", "not_checked"];
const CATALOG_ORDER = new Map(CHECK_CATALOG.map((entry, index) => [entry.id, index]));

const byTier = (a: AuditCheck, b: AuditCheck) =>
	Number(a.optional) - Number(b.optional) ||
	TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier) ||
	(CATALOG_ORDER.get(a.id) ?? 0) - (CATALOG_ORDER.get(b.id) ?? 0);

const byStatus = (a: AuditResultView, b: AuditResultView) =>
	STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || byTier(a, b);

const toCheck = (entry: CatalogCheck): AuditCheck => ({
	id: entry.id,
	title: entry.title,
	tier: entry.tier,
	optional: !isScored(entry),
});

const byImportance = (a: AuditPageView, b: AuditPageView) =>
	Number(b.priority.includes("homepage")) - Number(a.priority.includes("homepage")) ||
	Number(b.priority.length > 0) - Number(a.priority.length > 0) ||
	a.url.localeCompare(b.url);

interface ResultRow {
	checkId: string;
	status: CheckStatus;
	evidence: SiteAuditEvidence;
	fix: string | null;
}

/** Results the current catalog knows, with their check's title, tier and sources; a result for a retired check is left out, as the score leaves it out. */
function describe(rows: readonly ResultRow[]): AuditResultView[] {
	return rows
		.flatMap((row) => {
			const entry = catalogCheck(row.checkId);
			if (!entry) return [];
			return [{ ...toCheck(entry), status: row.status, evidence: row.evidence, fix: row.fix, sources: entry.sources }];
		})
		.sort(byStatus);
}

const pageColumns = {
	id: siteAuditPages.id,
	url: siteAuditPages.url,
	finalUrl: siteAuditPages.finalUrl,
	httpStatus: siteAuditPages.httpStatus,
	priority: siteAuditPages.priority,
	templateUrl: siteAuditPages.templateUrl,
};

/** What a complete audit found, for the Site Audit page; null when the audit hasn't completed. */
export async function siteAuditView(auditId: string): Promise<SiteAuditView | null> {
	const [audit] = await db
		.select({ flow: siteAudits.flow, blocked: siteAudits.blocked, status: siteAudits.status })
		.from(siteAudits)
		.where(eq(siteAudits.id, auditId))
		.limit(1);
	if (audit?.status !== "complete") return null;
	const [pages, results] = await Promise.all([
		db.select(pageColumns).from(siteAuditPages).where(eq(siteAuditPages.auditId, auditId)),
		db
			.select({
				checkId: siteAuditResults.checkId,
				pageId: siteAuditResults.pageId,
				status: siteAuditResults.status,
				evidence: siteAuditResults.evidence,
				fix: siteAuditResults.fix,
			})
			.from(siteAuditResults)
			.where(eq(siteAuditResults.auditId, auditId)),
	]);

	const grid = results.flatMap((row) =>
		row.pageId !== null && catalogCheck(row.checkId)
			? [{ pageId: row.pageId, checkId: row.checkId, status: row.status }]
			: [],
	);
	const pageChecks = [...new Set(grid.map((cell) => cell.checkId))]
		.map((id) => toCheck(catalogCheck(id) as CatalogCheck))
		.sort(byTier);

	return {
		pages: pages.sort(byImportance),
		pageChecks,
		grid,
		siteResults: describe(results.filter((row) => row.pageId === null)),
		fixes: rankFixes({ flow: audit.flow, blocked: audit.blocked, pages, results }),
	};
}

/** One audited page and every result on it, failures first; null when the audit has no such page. */
export async function siteAuditPageView(
	auditId: string,
	pageId: string,
): Promise<{ page: AuditPageView; results: AuditResultView[] } | null> {
	const [page] = await db
		.select(pageColumns)
		.from(siteAuditPages)
		.where(and(eq(siteAuditPages.auditId, auditId), eq(siteAuditPages.id, pageId)))
		.limit(1);
	if (!page) return null;
	const results = await db
		.select({
			checkId: siteAuditResults.checkId,
			status: siteAuditResults.status,
			evidence: siteAuditResults.evidence,
			fix: siteAuditResults.fix,
		})
		.from(siteAuditResults)
		.where(and(eq(siteAuditResults.auditId, auditId), eq(siteAuditResults.pageId, pageId)));
	return { page, results: describe(results) };
}
