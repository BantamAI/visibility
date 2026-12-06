import type { SiteAudit } from "../../local/schema";
import { CAPPED_SCORE, type CrawlSummary, catalogCheck, TIER_WEIGHT } from "../../local/site-audit";

/** An audit as the Site Audit page, `/api/v1` and MCP all show it. */
export function siteAuditSummary(audit: SiteAudit, crawl: CrawlSummary | null) {
	return {
		id: audit.id,
		flow: audit.flow,
		status: audit.status,
		trigger: audit.trigger,
		website: audit.website,
		catalogVersion: audit.catalogVersion,
		scoredVersion: audit.scoredVersion,
		score: audit.score,
		checkedShare: audit.checkedShare,
		tierSubtotals: audit.tierSubtotals,
		tierWeights: TIER_WEIGHT,
		cap: audit.cap && {
			reasons: audit.cap.reasons,
			checks: audit.cap.checks.map((id) => catalogCheck(id)?.title ?? id),
			score: CAPPED_SCORE,
		},
		blocked: audit.blocked,
		blockedReason: audit.blockedReason,
		error: audit.error,
		pagesAudited: audit.pagesAudited,
		pagesPlanned: audit.pagesPlanned,
		crawl,
		requestsUsed: audit.requestsUsed,
		requestsLimit: audit.requestsLimit,
		costUsd: audit.costUsd,
		createdAt: audit.createdAt.toISOString(),
		startedAt: audit.startedAt?.toISOString() ?? null,
		completedAt: audit.completedAt?.toISOString() ?? null,
	};
}

export type SiteAuditSummary = ReturnType<typeof siteAuditSummary>;
