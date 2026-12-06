import { db } from "@workspace/lib/db/db";
import { and, asc, desc, eq, isNull, lt } from "drizzle-orm";
import { type ReportLinkKind, siteAudits } from "../schema";
import {
	type AuditFlow,
	auditResults,
	CAPPED_SCORE,
	type CapReason,
	type CheckChanges,
	catalogCheck,
	diffResults,
	type Fix,
	siteAuditFixes,
} from "../site-audit";

export const TOP_FIXES_SHOWN = 5;
export const SCORE_TREND_AUDITS = 12;

export type ReportFix = Omit<Fix, "rank">;

export interface ScorePoint {
	completedAt: Date;
	score: number;
}

export interface ReportReadiness {
	completedAt: Date;
	flow: AuditFlow;
	scorecardVersion: number | null;
	score: number | null;
	checkedShare: number | null;
	pagesAudited: number;
	cap: { score: number; reasons: CapReason[]; checks: string[] } | null;
	blocked: boolean;
	blockedReason: string | null;
	/** A prospect's highest-ranked scored fixes; null in a client's report. */
	topFixes: ReportFix[] | null;
	/** A client's scores, oldest first, from audits of the same flow, catalog and scorecard version; null for a prospect. */
	trend: ScorePoint[] | null;
	/**
	 * What a client fixed over the period: problems in the last comparable audit before it (or the
	 * first in it) that pass now. Null for a prospect, or when there's no earlier audit to compare.
	 */
	fixed: { since: Date; checks: CheckChanges[] } | null;
}

type Audit = typeof siteAudits.$inferSelect & { completedAt: Date };

/** The audit before `period.since` to measure from, else the first one inside the period. */
function baseline(earlier: readonly Audit[], since: Date): Audit | null {
	const before = earlier.filter((audit) => audit.completedAt <= since);
	return before.at(-1) ?? earlier[0] ?? null;
}

async function clientHistory(latest: Audit, since: Date) {
	const earlier = (await db
		.select()
		.from(siteAudits)
		.where(
			and(
				eq(siteAudits.subjectId, latest.subjectId),
				eq(siteAudits.status, "complete"),
				eq(siteAudits.flow, latest.flow),
				eq(siteAudits.catalogVersion, latest.catalogVersion),
				isNull(siteAudits.focus),
				lt(siteAudits.completedAt, latest.completedAt),
			),
		)
		.orderBy(asc(siteAudits.completedAt))) as Audit[];

	const trend = [...earlier, latest]
		.filter((audit) => audit.score !== null && audit.scoredVersion === latest.scoredVersion)
		.slice(-SCORE_TREND_AUDITS)
		.map((audit) => ({ completedAt: audit.completedAt, score: audit.score as number }));

	const from = baseline(earlier, since);
	const fixed = from
		? {
				since: from.completedAt,
				checks: diffResults(await auditResults(from.id), await auditResults(latest.id)).fixed,
			}
		: null;
	return { trend, fixed };
}

/**
 * The site readiness section of a report: the subject's last complete audit before the period
 * ends. Kept apart from the visibility figures, since it scores the site, not the answers (ADR-34).
 */
export async function reportReadiness(
	subjectId: string,
	kind: ReportLinkKind,
	period: { since: Date; until: Date },
): Promise<ReportReadiness | null> {
	const [latest] = (await db
		.select()
		.from(siteAudits)
		.where(
			and(
				eq(siteAudits.subjectId, subjectId),
				eq(siteAudits.status, "complete"),
				isNull(siteAudits.focus),
				lt(siteAudits.completedAt, period.until),
			),
		)
		.orderBy(desc(siteAudits.completedAt))
		.limit(1)) as Audit[];
	if (!latest) return null;

	const [fixes, history] = await Promise.all([
		kind === "prospect" ? siteAuditFixes(latest.id) : null,
		kind === "client" ? clientHistory(latest, period.since) : null,
	]);

	return {
		completedAt: latest.completedAt,
		flow: latest.flow,
		scorecardVersion: latest.scoredVersion,
		score: latest.score,
		checkedShare: latest.checkedShare,
		pagesAudited: latest.pagesAudited,
		cap: latest.cap && {
			score: CAPPED_SCORE,
			reasons: latest.cap.reasons,
			checks: latest.cap.checks.map((id) => catalogCheck(id)?.title ?? id),
		},
		blocked: latest.blocked,
		blockedReason: latest.blockedReason,
		topFixes:
			fixes
				?.filter((fix) => !fix.optional)
				.slice(0, TOP_FIXES_SHOWN)
				.map(({ rank: _, ...fix }) => fix) ?? null,
		trend: history?.trend ?? null,
		fixed: history?.fixed ?? null,
	};
}
