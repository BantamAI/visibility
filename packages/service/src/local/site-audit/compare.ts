import { db } from "@workspace/lib/db/db";
import type { CheckStatus } from "@workspace/site-audit";
import { and, desc, eq, lt } from "drizzle-orm";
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

/**
 * Compares two audits' results check by check and page by page. A result counts only when both
 * audits checked the same page, since a quick audit's sample can differ from one run to the next.
 */
export function diffResults(before: readonly ComparedResult[], after: readonly ComparedResult[]): ResultsDiff {
	const previous = new Map(before.map((result) => [keyOf(result), result]));
	const fixed: (ResultChange & { checkId: string })[] = [];
	const added: (ResultChange & { checkId: string })[] = [];
	const open: (ResultChange & { checkId: string })[] = [];
	let uncompared = 0;
	const seen = new Set<string>();

	for (const result of after) {
		const key = keyOf(result);
		seen.add(key);
		const prior = previous.get(key);
		const wasProblem = prior !== undefined && PROBLEM.has(prior.status);
		const isProblem = PROBLEM.has(result.status);
		if (!prior || !(wasProblem || CLEAR.has(prior.status)) || !(isProblem || CLEAR.has(result.status))) {
			if (wasProblem || isProblem) uncompared++;
			continue;
		}
		const change = { checkId: result.checkId, pageUrl: result.pageUrl, before: prior.status, after: result.status };
		if (wasProblem && isProblem) open.push(change);
		else if (wasProblem) fixed.push(change);
		else if (isProblem) added.push(change);
	}
	for (const result of before) {
		if (!seen.has(keyOf(result)) && PROBLEM.has(result.status)) uncompared++;
	}
	return { fixed: group(fixed), new: group(added), open: group(open), uncompared };
}

export interface AuditComparison {
	previous: { id: string; completedAt: Date; score: number | null; catalogVersion: number };
	/** False when the previous audit ran under another catalog version, whose checks may differ. */
	comparable: boolean;
	/** Null when either audit has no score, or their scores came from different scorecard versions. */
	scoreChange: number | null;
	diff: ResultsDiff | null;
}

async function storedResults(auditId: string): Promise<ComparedResult[]> {
	return db
		.select({ checkId: siteAuditResults.checkId, pageUrl: siteAuditPages.url, status: siteAuditResults.status })
		.from(siteAuditResults)
		.leftJoin(siteAuditPages, eq(siteAuditPages.id, siteAuditResults.pageId))
		.where(eq(siteAuditResults.auditId, auditId));
}

/** A complete audit against the subject's last complete audit of the same flow before it; null when there's none. */
export async function compareWithPreviousAudit(auditId: string): Promise<AuditComparison | null> {
	const [current] = await db.select().from(siteAudits).where(eq(siteAudits.id, auditId)).limit(1);
	if (current?.status !== "complete") return null;
	const [previous] = await db
		.select()
		.from(siteAudits)
		.where(
			and(
				eq(siteAudits.subjectId, current.subjectId),
				eq(siteAudits.flow, current.flow),
				eq(siteAudits.status, "complete"),
				lt(siteAudits.createdAt, current.createdAt),
			),
		)
		.orderBy(desc(siteAudits.createdAt))
		.limit(1);
	if (!previous?.completedAt) return null;

	const comparable = previous.catalogVersion === current.catalogVersion;
	const sameScorecard = previous.scoredVersion === current.scoredVersion;
	const diff = comparable ? diffResults(await storedResults(previous.id), await storedResults(current.id)) : null;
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
