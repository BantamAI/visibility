import { db } from "@workspace/lib/db/db";
import { brands } from "@workspace/lib/db/schema";
import { siteAuditPages, siteAuditResults, siteAudits } from "@workspace/service/local/schema";
import {
	AuditInProgressError,
	CURRENT_SCORECARD,
	NoWebsiteError,
	requestRecheckAudit,
} from "@workspace/service/local/site-audit";
import { withSubject } from "@workspace/service/local/tenancy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrand, deleteBrand } from "@/test/integration/stats-fixtures";

const send = vi.fn(async () => "job-1");
vi.mock("@/lib/boss-client", () => ({ getBoss: async () => ({ send }) }));

const {
	cancelSiteAuditById,
	siteAuditFixList,
	siteAuditHistory,
	siteAuditPageDetail,
	siteAuditPageResults,
	siteAuditSiteResults,
	siteAuditSummaryById,
	startSiteAudit,
} = await import("../site-audit-core");

const brandIds: string[] = [];

async function brand() {
	const id = await createBrand({ website: "https://plumber.example" });
	brandIds.push(id);
	return id;
}

const SUBTOTAL = { earned: 1, checked: 2, total: 3 };

/** Marks a queued audit complete with two audited pages, as if its job had run. */
async function complete(brandId: string, auditId: string) {
	const now = new Date();
	await db
		.update(siteAudits)
		.set({
			status: "complete",
			startedAt: now,
			completedAt: now,
			pagesAudited: 2,
			score: 62,
			checkedShare: 0.8,
			tierSubtotals: { G1: SUBTOTAL, G2: SUBTOTAL, E: SUBTOTAL, I: SUBTOTAL },
			scoredVersion: CURRENT_SCORECARD.version,
		})
		.where(eq(siteAudits.id, auditId));
	const [home, about] = await db
		.insert(siteAuditPages)
		.values([
			{ subjectId: brandId, auditId, url: "https://plumber.example/", priority: ["homepage"] },
			{ subjectId: brandId, auditId, url: "https://plumber.example/about", priority: [] },
		])
		.returning({ id: siteAuditPages.id });
	await db.insert(siteAuditResults).values([
		{ subjectId: brandId, auditId, pageId: home?.id, checkId: "https", status: "pass", evidence: { text: "HTTPS." } },
		{
			subjectId: brandId,
			auditId,
			pageId: about?.id,
			checkId: "https",
			status: "fail",
			evidence: { text: "Served over HTTP." },
			fix: "Redirect HTTP to HTTPS.",
		},
		{
			subjectId: brandId,
			auditId,
			pageId: null,
			checkId: "sitemap",
			status: "warn",
			evidence: { text: "No sitemap." },
		},
	]);
	return { home: home?.id as string, about: about?.id as string };
}

beforeEach(() => send.mockClear());

afterAll(async () => {
	for (const id of brandIds) await deleteBrand(id);
});

describe("startSiteAudit", () => {
	it("queues the audit and sends its job", async () => {
		const brandId = await brand();

		const audit = await startSiteAudit(brandId, "quick", "API key key_1");

		expect(audit).toMatchObject({ flow: "quick", status: "queued", trigger: "manual", score: null });
		expect(send).toHaveBeenCalledWith(expect.any(String), { brandId, auditId: audit.id }, expect.anything());
	});

	it("refuses a second audit while one is queued", async () => {
		const brandId = await brand();
		await startSiteAudit(brandId, "quick", "API key key_1");

		await expect(startSiteAudit(brandId, "full", "API key key_1")).rejects.toBeInstanceOf(AuditInProgressError);
	});

	it("refuses a brand with no website", async () => {
		const brandId = await brand();
		await db.update(brands).set({ website: "" }).where(eq(brands.id, brandId));

		await expect(startSiteAudit(brandId, "quick", "API key key_1")).rejects.toBeInstanceOf(NoWebsiteError);
	});

	it("frees the brand's slot when the job can't be sent", async () => {
		const brandId = await brand();
		send.mockRejectedValueOnce(new Error("queue down"));

		await expect(startSiteAudit(brandId, "quick", "API key key_1")).rejects.toThrow("queue down");

		const { data } = await siteAuditHistory(brandId, { limit: 10, offset: 0 });
		expect(data.map((audit) => audit.status)).toEqual(["cancelled"]);
		await expect(startSiteAudit(brandId, "quick", "API key key_1")).resolves.toMatchObject({ status: "queued" });
	});
});

describe("reading audits", () => {
	let owner: string;
	let other: string;
	let auditId: string;
	let pages: { home: string; about: string };

	beforeAll(async () => {
		owner = await brand();
		other = await brand();
		auditId = (await startSiteAudit(owner, "quick", "API key key_1")).id;
		pages = await complete(owner, auditId);
	});

	it("reads a complete audit's score, fixes and results", async () => {
		expect(await siteAuditSummaryById(owner, auditId)).toMatchObject({ status: "complete", score: 62 });

		const fixes = await siteAuditFixList(owner, auditId);
		expect(fixes.found && fixes.data?.map((fix) => fix.checkId)).toEqual(expect.arrayContaining(["https", "sitemap"]));

		const site = await siteAuditSiteResults(owner, auditId);
		expect(site.found && site.data?.map((result) => [result.id, result.status])).toEqual([["sitemap", "warn"]]);

		const detail = await siteAuditPageDetail(owner, auditId, pages.about);
		expect(detail?.page.url).toBe("https://plumber.example/about");
		expect(detail?.results).toMatchObject([{ id: "https", status: "fail", fix: "Redirect HTTP to HTTPS." }]);
	});

	it("pages the audited pages, homepage first, with each page's check statuses", async () => {
		const first = await siteAuditPageResults(owner, auditId, { limit: 1, offset: 0 });
		const second = await siteAuditPageResults(owner, auditId, { limit: 1, offset: 1 });

		expect(first.found && first.data).toMatchObject({
			checks: [{ id: "https" }],
			data: [{ id: pages.home, results: [{ checkId: "https", status: "pass" }] }],
			total: 2,
		});
		expect(second.found && second.data).toMatchObject({
			data: [{ id: pages.about, results: [{ checkId: "https", status: "fail" }] }],
		});
	});

	it("doesn't find one brand's audit or pages through another brand", async () => {
		expect(await siteAuditSummaryById(other, auditId)).toBeNull();
		expect(await siteAuditFixList(other, auditId)).toEqual({ found: false });
		expect(await siteAuditPageResults(other, auditId, { limit: 20, offset: 0 })).toEqual({ found: false });
		expect(await siteAuditSiteResults(other, auditId)).toEqual({ found: false });
		expect(await siteAuditPageDetail(other, auditId, pages.home)).toBeNull();
		expect((await siteAuditHistory(other, { limit: 10, offset: 0 })).total).toBe(0);
	});

	it("has no results for an audit that hasn't completed", async () => {
		const brandId = await brand();
		const queued = await startSiteAudit(brandId, "quick", "API key key_1");

		expect(await siteAuditFixList(brandId, queued.id)).toEqual({ found: true, status: "queued", data: null });
		expect(await siteAuditPageResults(brandId, queued.id, { limit: 20, offset: 0 })).toEqual({
			found: true,
			status: "queued",
			data: null,
		});
	});

	it("leaves re-checks out of the history but still reads one by id", async () => {
		const recheck = await withSubject(owner, () =>
			requestRecheckAudit(owner, { pages: ["https://plumber.example/about"], checkId: "https" }),
		);

		const history = await siteAuditHistory(owner, { limit: 10, offset: 0 });
		expect(history.data.map((audit) => audit.id)).toEqual([auditId]);
		expect(await siteAuditSummaryById(owner, recheck.id)).toMatchObject({ trigger: "recheck", status: "queued" });
	});
});

describe("cancelSiteAuditById", () => {
	it("cancels a queued audit and frees the brand to start another", async () => {
		const brandId = await brand();
		const queued = await startSiteAudit(brandId, "quick", "API key key_1");

		const result = await cancelSiteAuditById(brandId, queued.id);

		expect(result).toMatchObject({ found: true, cancelled: true, audit: { id: queued.id, status: "cancelled" } });
		await expect(startSiteAudit(brandId, "quick", "API key key_1")).resolves.toMatchObject({ status: "queued" });
	});

	it("leaves an audit that has already settled as it was", async () => {
		const brandId = await brand();
		const audit = await startSiteAudit(brandId, "quick", "API key key_1");
		await complete(brandId, audit.id);

		expect(await cancelSiteAuditById(brandId, audit.id)).toMatchObject({
			found: true,
			cancelled: false,
			audit: { status: "complete", score: 62 },
		});
	});

	it("can't cancel another brand's audit", async () => {
		const owner = await brand();
		const other = await brand();
		const queued = await startSiteAudit(owner, "quick", "API key key_1");

		expect(await cancelSiteAuditById(other, queued.id)).toEqual({ found: false });
		expect(await siteAuditSummaryById(owner, queued.id)).toMatchObject({ status: "queued" });
	});
});
