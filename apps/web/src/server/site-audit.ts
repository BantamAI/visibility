import { createServerFn } from "@tanstack/react-start";
import { parseScrapeTargets } from "@workspace/config/scrape-targets";
import {
	AuditInProgressError,
	CAPPED_SCORE,
	cancelSiteAudit,
	catalogCheck,
	compareWithPreviousAudit,
	crawlSummary,
	FULL_SITE_AUDIT_JOB_OPTIONS,
	latestSiteAudit,
	NoWebsiteError,
	PAGE_LIMIT,
	RUN_SITE_AUDIT_QUEUE,
	RUN_SITE_AUDIT_QUEUE_OPTIONS,
	requestFullAudit,
	requestQuickAudit,
	saveSiteAuditSettings,
	siteAuditPageView,
	siteAuditSettings,
	siteAuditView,
	TIER_WEIGHT,
} from "@workspace/service/local/site-audit";
import { withSubject } from "@workspace/service/local/tenancy";
import { z } from "zod";
import { requireBrandSession } from "@/lib/auth/helpers";
import { getBoss } from "@/lib/boss-client";

export const getLatestSiteAuditFn = createServerFn({ method: "GET" })
	.validator(z.object({ brandId: z.string() }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		const latest = await withSubject(data.brandId, async () => {
			const audit = await latestSiteAudit(data.brandId);
			return audit && { audit, crawl: audit.flow === "full" ? await crawlSummary(audit.id) : null };
		});
		if (!latest) return null;
		const { audit, crawl } = latest;
		return {
			id: audit.id,
			flow: audit.flow,
			status: audit.status,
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
	});

export type LatestSiteAudit = NonNullable<Awaited<ReturnType<typeof getLatestSiteAuditFn>>>;

const FLOWS = {
	quick: { request: requestQuickAudit, job: RUN_SITE_AUDIT_QUEUE_OPTIONS },
	full: { request: requestFullAudit, job: FULL_SITE_AUDIT_JOB_OPTIONS },
} satisfies Record<"quick" | "full", unknown>;

export const startSiteAuditFn = createServerFn({ method: "POST" })
	.validator(z.object({ brandId: z.string(), flow: z.enum(["quick", "full"]) }))
	.handler(async ({ data: { brandId, flow } }): Promise<{ error: string | null }> => {
		const session = await requireBrandSession(brandId);
		let auditId: string;
		try {
			const audit = await withSubject(brandId, () =>
				FLOWS[flow].request(brandId, { trigger: "manual", requestedBy: session.user.email }),
			);
			auditId = audit.id;
		} catch (error) {
			if (error instanceof AuditInProgressError || error instanceof NoWebsiteError) return { error: error.message };
			throw error;
		}
		try {
			const boss = await getBoss();
			await boss.send(RUN_SITE_AUDIT_QUEUE, { brandId, auditId }, FLOWS[flow].job);
		} catch (error) {
			// Without its job the audit would hold the subject's one active slot until it went stale.
			await withSubject(brandId, () => cancelSiteAudit(auditId));
			throw error;
		}
		return { error: null };
	});

export const getSiteAuditSettingsFn = createServerFn({ method: "GET" })
	.validator(z.object({ brandId: z.string() }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		const settings = await withSubject(data.brandId, () => siteAuditSettings(data.brandId));
		return { ...settings, limits: PAGE_LIMIT };
	});

export const saveSiteAuditSettingsFn = createServerFn({ method: "POST" })
	.validator(z.object({ brandId: z.string(), pageLimit: z.number().int(), monthlyFullAudit: z.boolean() }))
	.handler(async ({ data: { brandId, ...settings } }) => {
		await requireBrandSession(brandId);
		return withSubject(brandId, () =>
			saveSiteAuditSettings(brandId, settings, parseScrapeTargets(process.env.SCRAPE_TARGETS)),
		);
	});

export const cancelSiteAuditFn = createServerFn({ method: "POST" })
	.validator(z.object({ brandId: z.string(), auditId: z.string().uuid() }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		await withSubject(data.brandId, () => cancelSiteAudit(data.auditId));
	});

export const getSiteAuditViewFn = createServerFn({ method: "GET" })
	.validator(z.object({ brandId: z.string(), auditId: z.string().uuid() }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		return withSubject(data.brandId, () => siteAuditView(data.auditId));
	});

export const getSiteAuditPageFn = createServerFn({ method: "GET" })
	.validator(z.object({ brandId: z.string(), auditId: z.string().uuid(), pageId: z.string().uuid() }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		return withSubject(data.brandId, () => siteAuditPageView(data.auditId, data.pageId));
	});

export const getSiteAuditComparisonFn = createServerFn({ method: "GET" })
	.validator(z.object({ brandId: z.string(), auditId: z.string().uuid() }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		const comparison = await withSubject(data.brandId, () => compareWithPreviousAudit(data.auditId));
		if (!comparison) return null;
		return {
			...comparison,
			previous: { ...comparison.previous, completedAt: comparison.previous.completedAt.toISOString() },
		};
	});

export type SiteAuditComparison = NonNullable<Awaited<ReturnType<typeof getSiteAuditComparisonFn>>>;
