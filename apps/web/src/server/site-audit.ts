import { createServerFn } from "@tanstack/react-start";
import { parseScrapeTargets } from "@workspace/config/scrape-targets";
import {
	AuditInProgressError,
	cancelSiteAudit,
	compareWithPreviousAudit,
	NoWebsiteError,
	PAGE_LIMIT,
	saveSiteAuditSettings,
	siteAuditPageView,
	siteAuditSettings,
	siteAuditView,
} from "@workspace/service/local/site-audit";
import { withSubject } from "@workspace/service/local/tenancy";
import { z } from "zod";
import { requireBrandSession } from "@/lib/auth/helpers";
import { latestSiteAuditSummary, startSiteAudit } from "./site-audit-core";

export const getLatestSiteAuditFn = createServerFn({ method: "GET" })
	.validator(z.object({ brandId: z.string() }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		return latestSiteAuditSummary(data.brandId);
	});

export type LatestSiteAudit = NonNullable<Awaited<ReturnType<typeof getLatestSiteAuditFn>>>;

export const startSiteAuditFn = createServerFn({ method: "POST" })
	.validator(z.object({ brandId: z.string(), flow: z.enum(["quick", "full"]) }))
	.handler(async ({ data: { brandId, flow } }): Promise<{ error: string | null }> => {
		const session = await requireBrandSession(brandId);
		try {
			await startSiteAudit(brandId, flow, session.user.email);
		} catch (error) {
			if (error instanceof AuditInProgressError || error instanceof NoWebsiteError) return { error: error.message };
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
