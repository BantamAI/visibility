import { brands, organization } from "@workspace/lib/db/schema";
import { createOwnerDb } from "@workspace/lib/test/integration/owner-db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_RUN_SCHEDULE, previewRunPlan, saveRunSchedule } from "../run-planner/schedule";
import { type SiteAudit, siteAuditSettings as settingsTable, siteAudits, subjectRunSchedules } from "../schema";
import { withAgency, withSubject } from "../tenancy";
import { CATALOG_VERSION } from "./catalog";
import { FULL_AUDIT_COST_ESTIMATE_USD, PAGE_LIMIT } from "./constants";
import { startScheduledFullAudit, subjectsWithMonthlyAudits } from "./schedule";
import { SiteAuditSettingsError, saveSiteAuditSettings } from "./settings";

const ORG = "audit-schedule-test-org";
const A = "audit-schedule-test-a";
const B = "audit-schedule-test-b";
const owner = createOwnerDb();
const DAY = 86_400_000;
const now = new Date("2026-12-05T12:00:00Z");

beforeAll(async () => {
	await cleanUp();
	await owner.insert(organization).values({ id: ORG, name: "Audit Schedule Test", slug: ORG, createdAt: new Date() });
	await owner.insert(brands).values([
		{ id: A, name: "Subject A", website: "https://a.example", organizationId: ORG },
		{ id: B, name: "Subject B", website: "https://b.example", organizationId: ORG },
	]);
});

beforeEach(async () => {
	await owner.delete(siteAudits).where(inArray(siteAudits.subjectId, [A, B]));
	await owner.delete(subjectRunSchedules).where(inArray(subjectRunSchedules.subjectId, [A, B]));
	await owner
		.insert(settingsTable)
		.values({ subjectId: A, pageLimit: PAGE_LIMIT.default, monthlyFullAudit: true })
		.onConflictDoUpdate({ target: settingsTable.subjectId, set: { monthlyFullAudit: true } });
	await budget(A, 10);
});

afterAll(async () => {
	await cleanUp();
	await owner.$client.end();
});

async function cleanUp() {
	await owner.delete(brands).where(inArray(brands.id, [A, B]));
	await owner.delete(organization).where(eq(organization.id, ORG));
}

async function budget(subjectId: string, monthlyBudgetUsd: number | null) {
	await owner
		.insert(subjectRunSchedules)
		.values({ subjectId, ...DEFAULT_RUN_SCHEDULE, monthlyBudgetUsd })
		.onConflictDoUpdate({ target: subjectRunSchedules.subjectId, set: { monthlyBudgetUsd } });
}

async function pastAudit(
	subjectId: string,
	{
		status,
		daysAgo,
		flow = "full",
		costUsd = 0,
	}: Partial<SiteAudit> & { status: SiteAudit["status"]; daysAgo: number },
) {
	const at = new Date(now.getTime() - daysAgo * DAY);
	const settled = status !== "queued" && status !== "running";
	await owner.insert(siteAudits).values({
		subjectId,
		flow,
		status,
		trigger: "manual",
		website: "https://a.example",
		catalogVersion: CATALOG_VERSION,
		requestsLimit: 100,
		pagesPlanned: 50,
		costUsd,
		createdAt: at,
		startedAt: status === "queued" ? null : at,
		completedAt: settled ? at : null,
		error: status === "failed" ? "The site stopped answering." : null,
		...(status === "complete" && {
			score: 70,
			checkedShare: 1,
			scoredVersion: 1,
			tierSubtotals: {} as NonNullable<SiteAudit["tierSubtotals"]>,
		}),
	});
}

const start = (subjectId = A) => withSubject(subjectId, () => startScheduledFullAudit(subjectId, [], now));

describe("monthly full audits", () => {
	it("queues a scheduled full audit when the subject has never had one", async () => {
		const { audit, refusal } = await start();
		expect(refusal).toBeNull();
		expect(audit).toMatchObject({ flow: "full", trigger: "schedule", status: "queued", subjectId: A });
		expect(await start()).toEqual({ audit: null, refusal: null });
	});

	it("waits 30 days from the last full audit, whatever started it", async () => {
		await pastAudit(A, { status: "complete", daysAgo: 29 });
		await pastAudit(A, { status: "complete", daysAgo: 1, flow: "quick" });
		expect((await start()).audit).toBeNull();

		await owner.delete(siteAudits).where(eq(siteAudits.subjectId, A));
		await pastAudit(A, { status: "complete", daysAgo: 31 });
		expect((await start()).audit).toMatchObject({ trigger: "schedule" });
	});

	it("tries again a day after one fails or is cancelled", async () => {
		await pastAudit(A, { status: "failed", daysAgo: 0.5 });
		expect((await start()).audit).toBeNull();

		await owner.delete(siteAudits).where(eq(siteAudits.subjectId, A));
		await pastAudit(A, { status: "cancelled", daysAgo: 2 });
		await pastAudit(A, { status: "failed", daysAgo: 1.5 });
		expect((await start()).audit).not.toBeNull();
	});

	it("holds the audit back, with the reason, when the budget can't cover it", async () => {
		await budget(A, null);
		expect(await start()).toEqual({ audit: null, refusal: expect.stringMatching(/Set a monthly budget/) });

		await budget(A, FULL_AUDIT_COST_ESTIMATE_USD - 0.5);
		expect(await start()).toEqual({ audit: null, refusal: expect.stringMatching(/over the \$2\.50 budget/) });
	});

	it("budgets at what the last full audit cost when that was more than the estimate", async () => {
		await pastAudit(A, { status: "complete", daysAgo: 40, costUsd: 12 });
		expect(await start()).toEqual({ audit: null, refusal: expect.stringMatching(/about \$12\.00 a month/) });
	});

	it("counts the audit in the run plan, so the schedule can't take its budget", async () => {
		const { plan } = await withSubject(A, () => previewRunPlan(A, DEFAULT_RUN_SCHEDULE, []));
		expect(plan.siteAudit).toEqual({ costPerMonthUsd: FULL_AUDIT_COST_ESTIMATE_USD });
		expect(plan.costPerMonthUsd).toBe(FULL_AUDIT_COST_ESTIMATE_USD);
		await expect(
			withSubject(A, () => saveRunSchedule(A, { ...DEFAULT_RUN_SCHEDULE, enabled: true, monthlyBudgetUsd: 1 }, [])),
		).rejects.toThrow(/over the \$1\.00 budget/);
	});

	it("refuses to turn monthly audits on over budget", async () => {
		await budget(B, 1);
		await expect(
			withSubject(B, () => saveSiteAuditSettings(B, { pageLimit: 500, monthlyFullAudit: true }, [])),
		).rejects.toBeInstanceOf(SiteAuditSettingsError);
		await budget(B, 5);
		await withSubject(B, () => saveSiteAuditSettings(B, { pageLimit: 500, monthlyFullAudit: true }, []));
		await withSubject(B, () => saveSiteAuditSettings(B, { pageLimit: 500, monthlyFullAudit: false }, []));
	});

	it("does nothing for a subject that hasn't turned them on, and lists only those that have", async () => {
		expect(await start(B)).toEqual({ audit: null, refusal: null });
		const subjects = await withAgency({ actor: "test", reason: "list monthly audits" }, () =>
			subjectsWithMonthlyAudits(),
		);
		expect(subjects).toContain(A);
		expect(subjects).not.toContain(B);
	});
});
