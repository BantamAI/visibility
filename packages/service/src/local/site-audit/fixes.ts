import type { CheckStatus } from "@workspace/site-audit";
import { type AuditFlow, type CatalogCheck, type CheckTier, type FixEffort, isScored, TIER_WEIGHT } from "./catalog";
import {
	type AuditedPage,
	CURRENT_SCORECARD,
	type PriorityReason,
	type Scorecard,
	type StoredResult,
	scoreAudit,
} from "./score";
import type { CheckSource } from "./sources";

/** Each effort size roughly doubles the work of the one below it. */
export const EFFORT_COST: Readonly<Record<FixEffort, number>> = { S: 1, M: 2, L: 4 };

export type FixStatus = "fail" | "warn";

export interface FixInput {
	flow: AuditFlow;
	blocked: boolean;
	pages: readonly (AuditedPage & { url: string })[];
	results: readonly (StoredResult & { evidence?: { pages?: readonly string[] } | null })[];
}

export interface FixPage {
	url: string;
	status: FixStatus;
	priority: readonly PriorityReason[];
}

/** Pages that share a URL pattern, such as `/services/*`, and so most likely a template: fixing it once fixes them all. */
export interface FixTemplate {
	pattern: string;
	pages: FixPage[];
}

export interface Fix {
	checkId: string;
	title: string;
	tier: CheckTier;
	/** An optional (O) or parked check: it doesn't move the score, so it's listed after every scored fix. */
	optional: boolean;
	status: FixStatus;
	effort: FixEffort;
	fix: string;
	sources: readonly CheckSource[];
	/** The weighted share of audited pages it's on, priority pages counting double and warnings half; a site-wide problem is on all of them. */
	affectedShare: number;
	/** Weight × affected share ÷ effort cost. Zero for an optional fix. */
	rank: number;
	/** The check is one of those holding the score at the cap. */
	capsScore: boolean;
	/** The pages it names, grouped by template; empty for a site-wide problem that names none. */
	templates: FixTemplate[];
}

const SEVERITY: Partial<Record<CheckStatus, number>> = { pass: 0, warn: 0.5, fail: 1 };

const pageWeight = (page: AuditedPage | undefined) => (page && page.priority.length > 0 ? 2 : 1);

interface Affected {
	share: number;
	pages: FixPage[];
}

function pageLevel(rows: FixInput["results"], byId: ReadonlyMap<string, FixInput["pages"][number]>): Affected {
	let lost = 0;
	let total = 0;
	const pages: FixPage[] = [];
	for (const row of rows) {
		const severity = SEVERITY[row.status];
		const page = byId.get(row.pageId ?? "");
		if (severity === undefined || !page) continue;
		lost += severity * pageWeight(page);
		total += pageWeight(page);
		if (row.status === "fail" || row.status === "warn") {
			pages.push({ url: page.url, status: row.status, priority: page.priority });
		}
	}
	return { share: total === 0 ? 0 : lost / total, pages };
}

/** A site-wide result that names audited pages is on those pages; one that names none is on the whole site. */
function siteLevel(row: FixInput["results"][number], input: FixInput): Affected {
	const status = row.status as FixStatus;
	const severity = SEVERITY[status] ?? 0;
	const byUrl = new Map(input.pages.map((page) => [page.url, page]));
	const named = [...new Set(row.evidence?.pages ?? [])];
	const pages = named.map((url) => ({ url, status, priority: byUrl.get(url)?.priority ?? [] }));
	const audited = named.filter((url) => byUrl.has(url));
	if (audited.length === 0) return { share: severity, pages };
	const total = input.pages.reduce((sum, page) => sum + pageWeight(page), 0);
	const lost = audited.reduce((sum, url) => sum + pageWeight(byUrl.get(url)), 0);
	return { share: (severity * lost) / total, pages };
}

function directoryOf(url: string): { host: string; key: string; path: string } {
	try {
		const parsed = new URL(url);
		const segments = parsed.pathname.split("/").filter(Boolean);
		const path = `/${segments.join("/")}`;
		const key = segments.length > 1 ? `/${segments.slice(0, -1).join("/")}/*` : path;
		return { host: parsed.host, key, path };
	} catch {
		return { host: "", key: url, path: url };
	}
}

/**
 * Groups pages under the directory they share, such as `/services/*`. Top-level pages stand alone:
 * `/about` and `/contact` share a parent but rarely a template.
 */
function groupByTemplate(pages: readonly FixPage[]): FixTemplate[] {
	const located = pages.map((page) => ({ page, ...directoryOf(page.url) }));
	const hosts = new Set(located.map((entry) => entry.host));
	const label = (host: string, pattern: string) => (hosts.size > 1 ? `${host}${pattern}` : pattern);

	const groups = new Map<string, { pattern: string; pages: FixPage[]; paths: string[] }>();
	for (const entry of located) {
		const id = `${entry.host}${entry.key}`;
		const group = groups.get(id) ?? { pattern: label(entry.host, entry.key), pages: [], paths: [] };
		group.pages.push(entry.page);
		group.paths.push(label(entry.host, entry.path));
		groups.set(id, group);
	}

	const byPriority = (a: FixPage, b: FixPage) =>
		Number(b.priority.length > 0) - Number(a.priority.length > 0) || a.url.localeCompare(b.url);
	return [...groups.values()]
		.flatMap((group) =>
			group.pages.length > 1
				? [{ pattern: group.pattern, pages: group.pages.sort(byPriority) }]
				: [{ pattern: group.paths[0] as string, pages: group.pages }],
		)
		.sort((a, b) => b.pages.length - a.pages.length || a.pattern.localeCompare(b.pattern));
}

function worst(pages: readonly FixPage[], fallback: FixStatus): FixStatus {
	if (pages.length === 0) return fallback;
	return pages.some((page) => page.status === "fail") ? "fail" : "warn";
}

/**
 * Turns an audit's failing and warning results into fixes, scored ones first, ranked by weight ×
 * the share of pages affected ÷ effort. Like the score, it reads only stored results, so it ranks an
 * old audit under the current catalog; unchecked results, even in a blocked audit, aren't fixes.
 */
export function rankFixes(input: FixInput, scorecard: Scorecard = CURRENT_SCORECARD): Fix[] {
	const pagesById = new Map(input.pages.map((page) => [page.id, page]));
	const byCheck = new Map<string, FixInput["results"][number][]>();
	for (const result of input.results) {
		byCheck.set(result.checkId, [...(byCheck.get(result.checkId) ?? []), result]);
	}
	const capped = new Set(scoreAudit(input, scorecard).cap?.checks ?? []);
	const order = new Map(scorecard.checks.map((entry, index) => [entry.id, index]));

	const fixes: Fix[] = [];
	for (const entry of scorecard.checks) {
		if (!entry.flows.includes(input.flow)) continue;
		const rows = byCheck.get(entry.id) ?? [];
		const failing = rows.filter((row) => row.status === "fail" || row.status === "warn");
		if (failing.length === 0) continue;

		const pageRows = rows.filter((row) => row.pageId !== null);
		const siteRow = failing.find((row) => row.pageId === null);
		const affected =
			pageRows.length > 0 ? pageLevel(pageRows, pagesById) : siteLevel(siteRow as (typeof rows)[number], input);
		const status = worst(affected.pages, (siteRow?.status ?? "warn") as FixStatus);
		fixes.push(toFix(entry, status, affected, capped.has(entry.id)));
	}

	return fixes.sort(
		(a, b) =>
			Number(a.optional) - Number(b.optional) ||
			b.rank - a.rank ||
			TIER_WEIGHT[b.tier] - TIER_WEIGHT[a.tier] ||
			b.affectedShare - a.affectedShare ||
			EFFORT_COST[a.effort] - EFFORT_COST[b.effort] ||
			(order.get(a.checkId) ?? 0) - (order.get(b.checkId) ?? 0),
	);
}

function toFix(entry: CatalogCheck, status: FixStatus, affected: Affected, capsScore: boolean): Fix {
	const optional = !isScored(entry);
	return {
		checkId: entry.id,
		title: entry.title,
		tier: entry.tier,
		optional,
		status,
		effort: entry.effort,
		fix: entry.fix,
		sources: entry.sources,
		affectedShare: affected.share,
		rank: optional ? 0 : (entry.weight * affected.share) / EFFORT_COST[entry.effort],
		capsScore,
		templates: groupByTemplate(affected.pages),
	};
}
