import { brands, citations, organization, promptRuns, prompts } from "@workspace/lib/db/schema";
import { createOwnerDb } from "@workspace/lib/test/integration/owner-db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { siteAudits, subjectActions } from "../schema";
import { latestSiteAudit } from "../site-audit";
import {
	type AuditResultRun,
	type AuditRun,
	claimSiteAudit,
	completeSiteAudit,
	failSiteAudit,
	requestFullAudit,
	requestQuickAudit,
} from "../site-audit/audits";
import { compareWithPreviousAudit } from "../site-audit/compare";
import { withAgency, withSubject } from "../tenancy";
import { ActionError, deleteAction, markSiteFixDone } from "./actions";
import { actionLog } from "./report";
import { startDueSiteRechecks, subjectsWithDueSiteRechecks } from "./site-fix";

const ORG = "site-fix-test-org";
const A = "site-fix-test-a";
const B = "site-fix-test-b";
const subjects = [A, B];
const SITE = "https://a.example";
const HOME = `${SITE}/`;
const DRAIN = `${SITE}/services/drain`;
const HEATER = `${SITE}/services/water-heater`;
const ABOUT = `${SITE}/about`;
const DAY_MS = 24 * 60 * 60 * 1000;

const owner = createOwnerDb();
const asA = <T>(fn: () => Promise<T>) => withSubject(A, fn);
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);

let drainPrompt: string;
let aboutPrompt: string;
let otherSitePrompt: string;
let quickAuditId: string;

beforeAll(async () => {
	await cleanUp();
	await owner.insert(organization).values({ id: ORG, name: "Site Fix Test", slug: ORG, createdAt: new Date() });
	await owner
		.insert(brands)
		.values(subjects.map((id) => ({ id, name: id, website: SITE, organizationId: ORG, enabled: true })));
	drainPrompt = await citingPrompt(
		"drain cleaning raleigh",
		"https://www.a.example/services/drain/?utm_source=chatgpt",
	);
	aboutPrompt = await citingPrompt("who is a.example", ABOUT);
	otherSitePrompt = await citingPrompt("best plumber raleigh", "https://other.example/services/drain");
});

beforeEach(async () => {
	await owner.delete(subjectActions).where(inArray(subjectActions.subjectId, subjects));
	await owner.delete(siteAudits).where(inArray(siteAudits.subjectId, subjects));
	quickAuditId = await completedAudit("quick", [
		pageResult("image-alt", HOME, "pass"),
		pageResult("image-alt", DRAIN, "fail"),
		pageResult("image-alt", HEATER, "warn"),
		siteResult("robots-valid", "fail"),
	]);
});

afterAll(async () => {
	await cleanUp();
	await owner.$client.end();
});

async function cleanUp() {
	await owner.delete(subjectActions).where(inArray(subjectActions.subjectId, subjects));
	await owner.delete(siteAudits).where(inArray(siteAudits.subjectId, subjects));
	await owner.delete(citations).where(inArray(citations.brandId, subjects));
	await owner.delete(promptRuns).where(inArray(promptRuns.brandId, subjects));
	await owner.delete(prompts).where(inArray(prompts.brandId, subjects));
	await owner.delete(brands).where(inArray(brands.id, subjects));
	await owner.delete(organization).where(eq(organization.id, ORG));
}

async function citingPrompt(value: string, url: string): Promise<string> {
	const [prompt] = await owner.insert(prompts).values({ brandId: A, value }).returning({ id: prompts.id });
	const [run] = await owner
		.insert(promptRuns)
		.values({
			promptId: prompt.id,
			brandId: A,
			model: "chatgpt",
			provider: "openai-api",
			version: "test",
			webSearchEnabled: true,
			rawOutput: {},
		})
		.returning({ id: promptRuns.id });
	await owner.insert(citations).values({
		promptRunId: run.id,
		promptId: prompt.id,
		brandId: A,
		model: "chatgpt",
		url,
		domain: new URL(url).hostname.replace(/^www\./, ""),
		citationIndex: 0,
		createdAt: new Date(),
	});
	return prompt.id;
}

const pageResult = (checkId: string, url: string, status: AuditResultRun["status"]): AuditResultRun => ({
	checkId,
	pageUrl: url,
	status,
	evidence: { text: `${checkId} on ${url}` },
	fix: status === "pass" ? null : "Fix it.",
});

const siteResult = (checkId: string, status: AuditResultRun["status"], pages?: string[]): AuditResultRun => ({
	checkId,
	pageUrl: null,
	status,
	evidence: { text: checkId, ...(pages && { pages }) },
	fix: status === "pass" ? null : "Fix it.",
});

function auditRun(results: AuditResultRun[]): AuditRun {
	const urls = [...new Set(results.flatMap((result) => result.pageUrl ?? []))];
	return {
		requestsUsed: urls.length,
		blockedReason: null,
		pages: urls.map((url, index) => ({
			url,
			finalUrl: url,
			httpStatus: 200,
			priority: index === 0 ? ["homepage"] : [],
			contentHash: null,
			fetchedAt: new Date(),
		})),
		results,
	};
}

/** Runs an audit to completion with the given results, as the audit job would. */
async function finish(auditId: string, results: AuditResultRun[]) {
	await asA(async () => {
		await claimSiteAudit(auditId);
		await completeSiteAudit(auditId, auditRun(results));
	});
}

async function completedAudit(flow: "quick" | "full", results: AuditResultRun[]): Promise<string> {
	const audit = await asA(() =>
		flow === "quick" ? requestQuickAudit(A, { trigger: "manual" }) : requestFullAudit(A, { trigger: "manual" }),
	);
	await finish(audit.id, results);
	return audit.id;
}

const markDone = (checkId: string, auditId = quickAuditId, doneOn = daysAgo(20)) =>
	asA(() => markSiteFixDone(A, { auditId, checkId, doneOn, recheckAfterDays: 14, markedBy: "staff@example.com" }));

describe("marking a site fix done", () => {
	it("logs the fix's pages and the prompts whose answers cite them", async () => {
		const action = await markDone("image-alt");
		expect(action).toMatchObject({ kind: "site_fix", checkId: "image-alt", title: expect.any(String) });
		expect(action.pageUrls?.sort()).toEqual([DRAIN, HEATER]);
		expect(action.promptIds).toEqual([drainPrompt]);
	});

	it("re-runs every prompt citing the site for a problem with the whole site", async () => {
		const action = await markDone("robots-valid");
		expect(action.pageUrls).toEqual([]);
		expect(action.promptIds.sort()).toEqual([drainPrompt, aboutPrompt].sort());
		expect(action.promptIds).not.toContain(otherSitePrompt);
	});

	it("refuses a check the audit found nothing wrong with, and another subject's audit", async () => {
		await expect(markDone("noindex")).rejects.toBeInstanceOf(ActionError);
		await expect(
			withSubject(B, () =>
				markSiteFixDone(B, {
					auditId: quickAuditId,
					checkId: "image-alt",
					doneOn: daysAgo(1),
					markedBy: "staff@example.com",
				}),
			),
		).rejects.toBeInstanceOf(ActionError);
	});
});

describe("re-auditing a site fix", () => {
	it("waits for the re-check delay", async () => {
		await markDone("image-alt", quickAuditId, daysAgo(3));
		const due = await withAgency({ actor: "test", reason: "find due re-audits" }, () => subjectsWithDueSiteRechecks());
		expect(due).not.toContain(A);
		expect((await asA(() => startDueSiteRechecks(A, []))).audit).toBeNull();
	});

	it("audits the fix's pages once it's due, one audit at a time, kept out of the audit history", async () => {
		const first = await markDone("image-alt");
		await markDone("robots-valid");
		const due = await withAgency({ actor: "test", reason: "find due re-audits" }, () => subjectsWithDueSiteRechecks());
		expect(due).toContain(A);

		const started = await asA(() => startDueSiteRechecks(A, []));
		expect(started.actionIds).toEqual([first.id]);
		expect(started.audit).toMatchObject({ flow: "quick", trigger: "recheck", pagesPlanned: 3 });
		expect(started.audit?.focus).toEqual({ pages: first.pageUrls, checkId: "image-alt" });
		// The second fix waits for the subject's one audit slot.
		expect((await asA(() => startDueSiteRechecks(A, []))).audit).toBeNull();

		await finish(started.audit?.id as string, [
			pageResult("image-alt", HOME, "pass"),
			pageResult("image-alt", DRAIN, "pass"),
			pageResult("image-alt", HEATER, "warn"),
		]);
		expect((await asA(() => latestSiteAudit(A)))?.id).toBe(quickAuditId);
		expect(await asA(() => compareWithPreviousAudit(started.audit?.id as string))).toBeNull();

		const next = await asA(() => startDueSiteRechecks(A, []));
		expect(next.audit?.focus).toEqual({ pages: [], checkId: "robots-valid" });
	});

	it("shows the check before and after for each page", async () => {
		const action = await markDone("image-alt");
		const before = (await asA(() => actionLog(A))).find((entry) => entry.id === action.id);
		expect(before?.recheckStatus).toBe("waiting");
		expect(before?.siteFix).toMatchObject({ before: "fail", after: null, recheck: null });

		const { audit } = await asA(() => startDueSiteRechecks(A, []));
		expect((await asA(() => actionLog(A)))[0]?.siteFix?.recheck?.status).toBe("queued");
		await finish(audit?.id as string, [
			pageResult("image-alt", DRAIN, "pass"),
			pageResult("image-alt", HEATER, "warn"),
		]);

		const [entry] = await asA(() => actionLog(A));
		expect(entry.siteFix).toMatchObject({ checkId: "image-alt", before: "fail", after: "warn" });
		expect(entry.siteFix?.pages).toEqual(
			expect.arrayContaining([
				{ url: DRAIN, before: "fail", after: "pass" },
				{ url: HEATER, before: "warn", after: "warn" },
			]),
		);
	});

	it("can't be removed once its re-audit has started", async () => {
		const action = await markDone("image-alt");
		await asA(() => startDueSiteRechecks(A, []));
		await expect(asA(() => deleteAction(A, action.id))).rejects.toBeInstanceOf(ActionError);
	});

	it("tries a failed re-audit again a day later", async () => {
		const action = await markDone("image-alt");
		const { audit } = await asA(() => startDueSiteRechecks(A, []));
		await asA(async () => {
			await claimSiteAudit(audit?.id as string);
			await failSiteAudit(audit?.id as string, "The site stopped answering.");
		});
		expect((await asA(() => startDueSiteRechecks(A, []))).audit).toBeNull();

		await owner
			.update(siteAudits)
			.set({ completedAt: new Date(Date.now() - 2 * DAY_MS) })
			.where(eq(siteAudits.id, audit?.id as string));
		const retried = await asA(() => startDueSiteRechecks(A, []));
		expect(retried.actionIds).toEqual([action.id]);
		expect(retried.audit?.id).not.toBe(audit?.id);
	});

	it("takes the next full audit for a check only a full crawl runs", async () => {
		const fullId = await completedAudit("full", [
			pageResult("image-alt", HOME, "pass"),
			pageResult("image-alt", DRAIN, "pass"),
			siteResult("duplicate-content", "fail", [DRAIN, HEATER]),
		]);
		const action = await markDone("duplicate-content", fullId);
		expect(action.pageUrls?.sort()).toEqual([DRAIN, HEATER]);

		const laterFull = await completedAudit("full", [
			pageResult("image-alt", HOME, "pass"),
			siteResult("duplicate-content", "pass"),
		]);
		const started = await asA(() => startDueSiteRechecks(A, []));
		expect(started).toMatchObject({ audit: null, actionIds: [action.id] });

		const entry = (await asA(() => actionLog(A))).find((row) => row.id === action.id);
		expect(entry?.siteFix).toMatchObject({
			before: "fail",
			after: "pass",
			recheck: { auditId: laterFull, flow: "full" },
		});
	});
});
