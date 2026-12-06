/** The site readiness audit: one published-weight score per site, its ranked fixes and what each page showed. */
import { z } from "zod";
import { ApiError } from "@/lib/api/handler";
import { requireBrandInScope } from "@/lib/api/scope";
import { auditNotFound, pagination, requireCancelled, requireCompleted, startRefusal } from "@/lib/api/site-audits";
import { principalActor } from "@/lib/auth/api-auth";
import {
	cancelSiteAuditById,
	siteAuditFixList,
	siteAuditHistory,
	siteAuditPageDetail,
	siteAuditPageResults,
	siteAuditSiteResults,
	siteAuditSummaryById,
	startSiteAudit,
} from "@/server/site-audit-core";
import { brandIdArg, defineTool } from "./define";

const auditIdArg = z.guid().describe("Site audit id, from list_site_audits or start_site_audit.");

const pageArgs = {
	page: z.number().int().min(1).optional().describe("1-based page number. Defaults to 1."),
	limit: z.number().int().min(1).max(100).optional().describe("Items per page. Defaults to 20."),
};

function paging(args: { page?: number; limit?: number }) {
	const page = args.page ?? 1;
	const limit = args.limit ?? 20;
	return { page, limit, offset: (page - 1) * limit };
}

export const startSiteAuditTool = defineTool({
	name: "start_site_audit",
	title: "Start a site audit",
	description:
		"Queue a readiness audit of a brand's website. `quick` samples a handful of pages and finishes in minutes; `full` crawls up to the brand's page limit and can take much longer. A brand can have only one audit queued or running at a time. Poll get_site_audit with the returned id until `status` is `complete`, `failed` or `cancelled`.",
	scopes: ["write"],
	readOnly: false,
	destructive: false,
	input: {
		brandId: brandIdArg,
		flow: z.enum(["quick", "full"]).describe("`quick` for a sample of pages, `full` for a crawl."),
	},
	run: async ({ auth }, args) => {
		const brand = await requireBrandInScope(auth, args.brandId);
		try {
			return await startSiteAudit(brand.id, args.flow, principalActor(auth));
		} catch (err) {
			throw startRefusal(err) ?? err;
		}
	},
});

export const cancelSiteAuditTool = defineTool({
	name: "cancel_site_audit",
	title: "Cancel a site audit",
	description:
		"Stop a queued or running audit, freeing the brand to start another. A cancelled audit gets no score, and its results can't be read. An audit that has already finished, failed or been cancelled can't be cancelled.",
	scopes: ["write"],
	readOnly: false,
	input: { brandId: brandIdArg, auditId: auditIdArg },
	run: async ({ auth }, args) => {
		const brand = await requireBrandInScope(auth, args.brandId);
		return requireCancelled(await cancelSiteAuditById(brand.id, args.auditId), args.auditId);
	},
});

export const listSiteAuditsTool = defineTool({
	name: "list_site_audits",
	title: "List site audits",
	description:
		"A brand's site audits, newest first, each with its status and readiness score. The first one is the latest. Re-checks of a single fix's pages are left out.",
	scopes: ["read"],
	readOnly: true,
	input: { brandId: brandIdArg, ...pageArgs },
	run: async ({ auth }, args) => {
		const brand = await requireBrandInScope(auth, args.brandId);
		const { page, limit, offset } = paging(args);
		const { data, total } = await siteAuditHistory(brand.id, { limit, offset });
		return { data, pagination: pagination(page, limit, total) };
	},
});

export const getSiteAudit = defineTool({
	name: "get_site_audit",
	title: "Get a site audit",
	description:
		"One audit's status and readiness score (0-100): the share of check weight that could be checked, the subtotal per tier, and whether failing Google-baseline (G1) checks capped the score at 40. The score measures the site, not how often AI answers mention the brand; keep it apart from mention rates.",
	scopes: ["read"],
	readOnly: true,
	input: { brandId: brandIdArg, auditId: auditIdArg },
	run: async ({ auth }, args) => {
		const brand = await requireBrandInScope(auth, args.brandId);
		const audit = await siteAuditSummaryById(brand.id, args.auditId);
		if (!audit) throw auditNotFound(args.auditId);
		return audit;
	},
});

export const getSiteAuditFixes = defineTool({
	name: "get_site_audit_fixes",
	title: "Get a site audit's ranked fixes",
	description:
		"What to fix first on a complete audit: every failing or warning check, ranked by weight × share of priority pages affected ÷ effort, with the fix, its sources and the pages it's on grouped by template. Optional (O) items come after every scored fix.",
	scopes: ["read"],
	readOnly: true,
	input: { brandId: brandIdArg, auditId: auditIdArg },
	run: async ({ auth }, args) => {
		const brand = await requireBrandInScope(auth, args.brandId);
		return { data: requireCompleted(await siteAuditFixList(brand.id, args.auditId), args.auditId) };
	},
});

export const getSiteAuditPages = defineTool({
	name: "get_site_audit_pages",
	title: "Get a site audit's page results",
	description:
		"The pages a complete audit fetched, most important first, each with the status of every page-level check on it (pass, warn, fail, info, not_checked). get_site_audit_page has the evidence behind one page's results.",
	scopes: ["read"],
	readOnly: true,
	input: { brandId: brandIdArg, auditId: auditIdArg, ...pageArgs },
	run: async ({ auth }, args) => {
		const brand = await requireBrandInScope(auth, args.brandId);
		const { page, limit, offset } = paging(args);
		const read = await siteAuditPageResults(brand.id, args.auditId, { limit, offset });
		const { checks, data, total } = requireCompleted(read, args.auditId);
		return { checks, data, pagination: pagination(page, limit, total) };
	},
});

export const getSiteAuditPage = defineTool({
	name: "get_site_audit_page",
	title: "Get one audited page",
	description:
		"Every check's result on one audited page, failures first, with its evidence, the fix and the sources the check rests on.",
	scopes: ["read"],
	readOnly: true,
	input: {
		brandId: brandIdArg,
		auditId: auditIdArg,
		pageId: z.guid().describe("Page id, from get_site_audit_pages."),
	},
	run: async ({ auth }, args) => {
		const brand = await requireBrandInScope(auth, args.brandId);
		const page = await siteAuditPageDetail(brand.id, args.auditId, args.pageId);
		if (!page) throw new ApiError(404, "Not Found", `Page with ID '${args.pageId}' not found in this audit`);
		return page;
	},
});

export const getSiteAuditSiteResults = defineTool({
	name: "get_site_audit_site_results",
	title: "Get a site audit's site-wide results",
	description:
		"The results of a complete audit's site-wide checks (robots.txt, sitemaps, duplicate content, Business Profile consistency and the like), failures first, with evidence and sources.",
	scopes: ["read"],
	readOnly: true,
	input: { brandId: brandIdArg, auditId: auditIdArg },
	run: async ({ auth }, args) => {
		const brand = await requireBrandInScope(auth, args.brandId);
		return { data: requireCompleted(await siteAuditSiteResults(brand.id, args.auditId), args.auditId) };
	},
});
