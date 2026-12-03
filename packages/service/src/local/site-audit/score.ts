import type { CheckStatus } from "@workspace/site-audit";
import { type AuditFlow, CATALOG_VERSION, type CatalogCheck, CHECK_CATALOG, type CheckTier, isScored } from "./catalog";

export type PriorityReason = "homepage" | "cited" | "losing-service" | "search-console";

export interface AuditedPage {
	id: string;
	priority: readonly PriorityReason[];
}

/** One stored result: per page for a page-level check, or with a null `pageId` for the whole site. */
export interface StoredResult {
	checkId: string;
	pageId: string | null;
	status: CheckStatus;
}

export interface ScoreInput {
	flow: AuditFlow;
	/** The site refused the audit, so its unchecked results count as failures. */
	blocked: boolean;
	pages: readonly AuditedPage[];
	results: readonly StoredResult[];
}

export interface Scorecard {
	version: number;
	checks: readonly CatalogCheck[];
}

export const CURRENT_SCORECARD: Scorecard = { version: CATALOG_VERSION, checks: CHECK_CATALOG };

export const CAPPED_SCORE = 40;
const PRIORITY_FAILURE_SHARE = 0.2;

export type ScoredTier = Exclude<CheckTier, "O">;

export interface TierSubtotal {
	earned: number;
	checked: number;
	total: number;
}

export type CapReason = "homepage" | "priority-pages" | "site";

export interface ReadinessScore {
	flow: AuditFlow;
	scorecardVersion: number;
	/** 0–100, or null when no scored check has a result. */
	score: number | null;
	/** The share of the flow's total scored weight that has results. */
	checkedShare: number;
	tiers: Record<ScoredTier, TierSubtotal>;
	/** Set when a Google requirement fails badly enough to keep the site out of Search; the score is held at `CAPPED_SCORE` or below. */
	cap: { reasons: CapReason[]; checks: string[] } | null;
}

const STATUS_VALUE: Partial<Record<CheckStatus, number>> = { pass: 1, warn: 0.5, fail: 0 };

function statusValue(status: CheckStatus, blocked: boolean): number | undefined {
	if (status === "not_checked" && blocked) return 0;
	return STATUS_VALUE[status];
}

/** A page-level check scores the share of pages that pass, with priority pages counting double; a site-level one scores its single result. */
function checkValue(rows: readonly StoredResult[], pages: ReadonlyMap<string, AuditedPage>, blocked: boolean) {
	const pageRows = rows.filter((row) => row.pageId !== null);
	let earned = 0;
	let weight = 0;
	for (const row of pageRows.length > 0 ? pageRows : rows) {
		const value = statusValue(row.status, blocked);
		if (value === undefined) continue;
		const page = row.pageId === null ? undefined : pages.get(row.pageId);
		const rowWeight = page && page.priority.length > 0 ? 2 : 1;
		earned += value * rowWeight;
		weight += rowWeight;
	}
	return weight === 0 ? undefined : earned / weight;
}

/** Only a real failure caps the score: an unchecked result in a blocked audit says nothing about what Google sees. */
function findCap(
	g1: readonly CatalogCheck[],
	byCheck: ReadonlyMap<string, StoredResult[]>,
	pages: readonly AuditedPage[],
): ReadinessScore["cap"] {
	const homepage = new Set(pages.filter((page) => page.priority.includes("homepage")).map((page) => page.id));
	const priority = new Set(pages.filter((page) => page.priority.length > 0).map((page) => page.id));
	const failures = g1.flatMap((entry) => (byCheck.get(entry.id) ?? []).filter((row) => row.status === "fail"));
	const onPages = (ids: ReadonlySet<string>) => failures.filter((row) => row.pageId !== null && ids.has(row.pageId));

	const onPriority = onPages(priority);
	const failingPriorityPages = new Set(onPriority.map((row) => row.pageId)).size;
	const causes: [CapReason, StoredResult[]][] = [
		["homepage", onPages(homepage)],
		["priority-pages", failingPriorityPages > priority.size * PRIORITY_FAILURE_SHARE ? onPriority : []],
		["site", failures.filter((row) => row.pageId === null)],
	];
	const found = causes.filter(([, rows]) => rows.length > 0);
	if (found.length === 0) return null;
	const checks = new Set(found.flatMap(([, rows]) => rows.map((row) => row.checkId)));
	return {
		reasons: found.map(([reason]) => reason),
		checks: g1.map((entry) => entry.id).filter((id) => checks.has(id)),
	};
}

/**
 * The site readiness score defined in ADR-34. It reads only stored results, so an old audit can be
 * re-scored under a newer scorecard. Checks outside the flow, optional or parked checks, and results
 * for checks the scorecard doesn't know are ignored.
 */
export function scoreAudit(input: ScoreInput, scorecard: Scorecard = CURRENT_SCORECARD): ReadinessScore {
	const pages = new Map(input.pages.map((page) => [page.id, page]));
	const byCheck = new Map<string, StoredResult[]>();
	for (const result of input.results) {
		byCheck.set(result.checkId, [...(byCheck.get(result.checkId) ?? []), result]);
	}

	const scored = scorecard.checks.filter((entry) => isScored(entry) && entry.flows.includes(input.flow));
	const tiers: Record<ScoredTier, TierSubtotal> = {
		G1: { earned: 0, checked: 0, total: 0 },
		G2: { earned: 0, checked: 0, total: 0 },
		E: { earned: 0, checked: 0, total: 0 },
		I: { earned: 0, checked: 0, total: 0 },
	};

	for (const entry of scored) {
		const subtotal = tiers[entry.tier as ScoredTier];
		subtotal.total += entry.weight;
		const value = checkValue(byCheck.get(entry.id) ?? [], pages, input.blocked);
		if (value === undefined) continue;
		subtotal.checked += entry.weight;
		subtotal.earned += entry.weight * value;
	}

	const sum = (key: keyof TierSubtotal) => Object.values(tiers).reduce((total, tier) => total + tier[key], 0);
	const earned = sum("earned");
	const checked = sum("checked");
	const total = sum("total");

	const cap = findCap(
		scored.filter((entry) => entry.tier === "G1"),
		byCheck,
		input.pages,
	);
	const raw = checked === 0 ? null : Math.round((earned / checked) * 100);

	return {
		flow: input.flow,
		scorecardVersion: scorecard.version,
		score: raw === null || cap === null ? raw : Math.min(raw, CAPPED_SCORE),
		checkedShare: total === 0 ? 0 : checked / total,
		tiers,
		cap,
	};
}
