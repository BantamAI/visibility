import { db } from "@workspace/lib/db/db";
import type { CheckStatus } from "@workspace/site-audit";
import { and, desc, eq, isNull, lt } from "drizzle-orm";
import { siteAuditPages, siteAuditResults, siteAudits } from "../schema";
import { CHECK_CATALOG, catalogCheck, isScored } from "./catalog";
import type { AuditCheck } from "./view";

export interface ComparedResult {
	checkId: string;
	/** The page the result is for, or null for the whole site. */
	pageUrl: string | null;
	status: CheckStatus;
}

export interface ResultChange {
	pageUrl: string | null;
	before: CheckStatus;
	after: CheckStatus;
}

export interface CheckChanges extends AuditCheck {
	changes: ResultChange[];
}

export interface ResultsDiff {
	/** Failing or warning before, passing now. */
	fixed: CheckChanges[];
	/** Passing before, failing or warning now. */
	new: CheckChanges[];
	/** Failing or warning in both. */
	open: CheckChanges[];
	/** Results that couldn't be compared: the page or check wasn't checked in both audits. */
	uncompared: number;
}

const PROBLEM = new Set<CheckStatus>(["fail", "warn"]);
const CLEAR = new Set<CheckStatus>(["pass", "info"]);
const CATALOG_ORDER = new Map(CHECK_CATALOG.map((entry, index) => [entry.id, index]));

const keyOf = (result: ComparedResult) => `${result.checkId} ${result.pageUrl ?? ""}`;

function group(changes: readonly (ResultChange & { checkId: string })[]): CheckChanges[] {
	const byCheck = new Map<string, ResultChange[]>();
	for (const { checkId, ...change } of changes) byCheck.set(checkId, [...(byCheck.get(checkId) ?? []), change]);
	return [...byCheck.entries()]
		.flatMap(([checkId, entries]) => {
			const entry = catalogCheck(checkId);
			if (!entry) return [];
			const sorted = entries.sort((a, b) => (a.pageUrl ?? "").localeCompare(b.pageUrl ?? ""));
			return [{ id: entry.id, title: entry.title, tier: entry.tier, optional: !isScored(entry), changes: sorted }];
		})
		.sort(
			(a, b) =>
				Number(a.optional) - Number(b.optional) || (CATALOG_ORDER.get(a.id) ?? 0) - (CATALOG_ORDER.get(b.id) ?? 0),
		);
}

type Outcome = "fixed" | "new" | "open" | "uncompared" | "unchanged";

/** A status that says whether the check passed; unchecked results say nothing. */
const known = (status: CheckStatus) => PROBLEM.has(status) || CLEAR.has(status);

function outcome(before: CheckStatus | undefined, after: CheckStatus): Outcome {
	const wasProblem = before !== undefined && PROBLEM.has(before);
	const isProblem = PROBLEM.has(after);
	if (before === undefined || !known(before) || !known(after))
		return wasProblem || isProblem ? "uncompared" : "unchanged";
	if (wasProblem) return isProblem ? "open" : "fixed";
	return isProblem ? "new" : "unchanged";
}

/**
 * Compares two audits' results check by check and page by page. A result counts only when both
 * audits checked the same page, since a quick audit's sample can differ from one run to the next.
 */
export function diffResults(before: readonly ComparedResult[], after: readonly ComparedResult[]): ResultsDiff {
	const previous = new Map(before.map((result) => [keyOf(result), result]));
	const found: Record<"fixed" | "new" | "open", (ResultChange & { checkId: string })[]> = {
		fixed: [],
		new: [],
		open: [],
	};
	const seen = new Set(after.map(keyOf));
	let uncompared = before.filter((result) => !seen.has(keyOf(result)) && PROBLEM.has(result.status)).length;

	for (const result of after) {
		const prior = previous.get(keyOf(result))?.status;
		const kind = outcome(prior, result.status);
		if (kind === "uncompared") uncompared++;
		if (kind === "fixed" || kind === "new" || kind === "open") {
			found[kind].push({
				checkId: result.checkId,
				pageUrl: result.pageUrl,
				before: prior as CheckStatus,
				after: result.status,
			});
		}
	}
	return { fixed: group(found.fixed), new: group(found.new), open: group(found.open), uncompared };
}

export interface AuditComparison {
	previous: { id: string; completedAt: Date; score: number | null; catalogVersion: number };
	/** False when the previous audit ran under another catalog version, whose checks may differ. */
	comparable: boolean;
	/** Null when either audit has no score, or their scores came from different scorecard versions. */
	scoreChange: number | null;
	diff: ResultsDiff | null;
}

/** Every result an audit stored, keyed by page URL so two audits' pages can be matched. */
export async function auditResults(auditId: string): Promise<ComparedResult[]> {
	return db
		.select({ checkId: siteAuditResults.checkId, pageUrl: siteAuditPages.url, status: siteAuditResults.status })
		.from(siteAuditResults)
		.leftJoin(siteAuditPages, eq(siteAuditPages.id, siteAuditResults.pageId))
		.where(eq(siteAuditResults.auditId, auditId));
}

/**
 * A complete audit against the subject's last complete audit of the same flow before it; null when
 * there's none. A re-check of a fix's pages is neither compared nor compared with.
 */
export async function compareWithPreviousAudit(auditId: string): Promise<AuditComparison | null> {
	const [current] = await db.select().from(siteAudits).where(eq(siteAudits.id, auditId)).limit(1);
	if (current?.status !== "complete" || current.focus) return null;
	const [previous] = await db
		.select()
		.from(siteAudits)
		.where(
			and(
				eq(siteAudits.subjectId, current.subjectId),
				eq(siteAudits.flow, current.flow),
				eq(siteAudits.status, "complete"),
				isNull(siteAudits.focus),
				lt(siteAudits.createdAt, current.createdAt),
			),
		)
		.orderBy(desc(siteAudits.createdAt))
		.limit(1);
	if (!previous?.completedAt) return null;

	const comparable = previous.catalogVersion === current.catalogVersion;
	const sameScorecard = previous.scoredVersion === current.scoredVersion;
	const diff = comparable ? diffResults(await auditResults(previous.id), await auditResults(current.id)) : null;
	return {
		previous: {
			id: previous.id,
			completedAt: previous.completedAt,
			score: previous.score,
			catalogVersion: previous.catalogVersion,
		},
		comparable,
		scoreChange:
			comparable && sameScorecard && previous.score !== null && current.score !== null
				? current.score - previous.score
				: null,
		diff,
	};
}
