import { brands, citations, organization, promptRuns, prompts } from "@workspace/lib/db/schema";
import { createOwnerDb } from "@workspace/lib/test/integration/owner-db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	areaCompetitors,
	canaryRouteWeeks,
	localMentions,
	reportLinks,
	runLocations,
	samplePoints,
	siteAudits,
	subjectActions,
	subjectServiceAreas,
} from "../schema";
import { CATALOG_VERSION, completeSiteAudit, requestQuickAudit } from "../site-audit";
import { claimSiteAudit } from "../site-audit/audits";
import { withSubject } from "../tenancy";
import {
	createReportLink,
	findReportLink,
	listReportLinks,
	ReportLinkError,
	recordReportView,
	revokeReportLink,
} from "./links";
import { localReport } from "./report";

const ORG = "report-pages-test-org";
const A = "report-pages-test-a";
const B = "report-pages-test-b";
const subjects = [A, B];
const PROVIDER = "report-pages-test";
const NOW = new Date("2026-11-10T12:00:00Z");

const owner = createOwnerDb();

let areaId: string;
let pointId: string;
let promptId: string;

beforeAll(async () => {
	await cleanUp();
	await owner.insert(organization).values({ id: ORG, name: "Report Pages Test", slug: ORG, createdAt: new Date() });
	await owner.insert(brands).values(
		subjects.map((id) => ({
			id,
			name: `${id} name`,
			website: `https://${id}.example`,
			organizationId: ORG,
			enabled: true,
		})),
	);
	[{ id: promptId }] = await owner
		.insert(prompts)
		.values({ brandId: A, value: "emergency plumber near me", tags: ["near-me"] })
		.returning({ id: prompts.id });
	const [area] = await owner
		.insert(subjectServiceAreas)
		.values({
			subjectId: A,
			name: "Raleigh",
			centerLat: 35.78,
			centerLng: -78.64,
			radiusMeters: 12_000,
			isPrimary: true,
			timezone: "America/New_York",
		})
		.returning();
	areaId = area.id;
	const [point] = await owner
		.insert(samplePoints)
		.values({
			subjectId: A,
			areaId,
			kind: "grid",
			label: "Raleigh 0",
			lat: 35.78,
			lng: -78.64,
			country: "US",
			timezone: "America/New_York",
		})
		.returning();
	pointId = point.id;
	await owner.insert(areaCompetitors).values([
		{ subjectId: A, areaId, placeId: "place-ace", name: "Ace Plumbing", website: "https://ace.example", tracked: true },
		{ subjectId: A, areaId, placeId: "place-quiet", name: "Quiet Pipes", tracked: true },
	]);

	await answer("chatgpt", "T2", [null, "Ace Plumbing"], ["https://yelp.com/biz/a"]);
	await answer("chatgpt", "T2", ["Ace Plumbing"], ["https://yelp.com/biz/ace", "https://angi.com/ace"]);
	await answer("claude", "T4", [], []);
	await owner.insert(canaryRouteWeeks).values([
		{ model: "chatgpt", provider: PROVIDER, weekStart: "2026-11-02", checks: 10, judged: 10, passed: 8 },
		{ model: "chatgpt", provider: PROVIDER, weekStart: "2026-11-09", checks: 5, judged: 5, passed: 0 },
	]);
	await owner.insert(subjectActions).values({
		subjectId: A,
		kind: "citation_gap",
		itemKey: `${areaId}|angi.com`,
		title: "angi.com",
		areaId,
		promptIds: [promptId],
		note: "Internal: owner was hard to reach",
		doneOn: "2026-11-05",
		markedBy: "staff@example.com",
	});
});

afterAll(async () => {
	await cleanUp();
	await owner.$client.end();
});

async function cleanUp() {
	await owner.delete(siteAudits).where(inArray(siteAudits.subjectId, subjects));
	await owner.delete(canaryRouteWeeks).where(eq(canaryRouteWeeks.provider, PROVIDER));
	await owner.delete(reportLinks).where(inArray(reportLinks.subjectId, subjects));
	await owner.delete(subjectActions).where(inArray(subjectActions.subjectId, subjects));
	await owner.delete(areaCompetitors).where(inArray(areaCompetitors.subjectId, subjects));
	await owner.delete(citations).where(inArray(citations.brandId, subjects));
	await owner.delete(promptRuns).where(inArray(promptRuns.brandId, subjects));
	await owner.delete(prompts).where(inArray(prompts.brandId, subjects));
	await owner.delete(subjectServiceAreas).where(inArray(subjectServiceAreas.subjectId, subjects));
	await owner.delete(brands).where(inArray(brands.id, subjects));
	await owner.delete(organization).where(eq(organization.id, ORG));
}

/** A located answer at the area's point; `null` in `counted` is the subject. */
async function answer(model: string, tier: "T2" | "T4", counted: (string | null)[], urls: string[]) {
	const [run] = await owner
		.insert(promptRuns)
		.values({
			promptId,
			brandId: A,
			model,
			provider: PROVIDER,
			version: "test",
			webSearchEnabled: true,
			rawOutput: {},
			createdAt: new Date("2026-11-08T12:00:00Z"),
		})
		.returning({ id: promptRuns.id });
	await owner.insert(runLocations).values({
		runId: run.id,
		subjectId: A,
		pointId,
		requestedLocation: { pointId, latitude: 35.78, longitude: -78.64, country: "US", timezone: "UTC" },
		locationMethod: tier === "T2" ? "egress_city" : "api_user_location",
		fidelityTier: tier,
		localMentionsStamp: "test",
	});
	for (const name of counted)
		await owner.insert(localMentions).values({
			runId: run.id,
			subjectId: A,
			competitorName: name,
			counted: true,
			method: "text+jev",
			confidence: 0.9,
		});
	if (urls.length > 0)
		await owner.insert(citations).values(
			urls.map((url, i) => ({
				promptRunId: run.id,
				promptId,
				brandId: A,
				model,
				url,
				domain: new URL(url).hostname,
				title: null,
				citationIndex: i,
				createdAt: new Date("2026-11-08T12:00:00Z"),
			})),
		);
	return run.id;
}

type Status = "pass" | "warn" | "fail";

/** A complete quick audit of the subject's homepage and services page, finished on `completedAt`. */
async function siteAudit(completedAt: string, statuses: Record<string, [home: Status, services: Status]>) {
	const home = `https://${A}.example/`;
	const services = `https://${A}.example/services`;
	const { id } = await asA(() => requestQuickAudit(A, { trigger: "manual" }));
	await asA(() => claimSiteAudit(id));
	await asA(() =>
		completeSiteAudit(
			id,
			{
				requestsUsed: 2,
				blockedReason: null,
				pages: [home, services].map((url) => ({
					url,
					finalUrl: url,
					httpStatus: 200,
					priority: url === home ? ["homepage"] : [],
					contentHash: null,
					fetchedAt: new Date(completedAt),
				})),
				results: Object.entries(statuses).flatMap(([checkId, [onHome, onServices]]) => [
					{ checkId, pageUrl: home, status: onHome, evidence: { text: "" }, fix: null },
					{ checkId, pageUrl: services, status: onServices, evidence: { text: "" }, fix: null },
				]),
			},
			new Date(completedAt),
		),
	);
	const [row] = await owner.select().from(siteAudits).where(eq(siteAudits.id, id));
	return row;
}

const asA = <T>(fn: () => Promise<T>) => withSubject(A, fn);
const asB = <T>(fn: () => Promise<T>) => withSubject(B, fn);
const newLink = (kind: "client" | "prospect" = "client") =>
	asA(() => createReportLink(A, { kind, label: "Owner", lookbackDays: 30, createdBy: "staff@example.com" }));

describe("report links", () => {
	it("opens the subject's report kind from its token, and keeps only the token's hash", async () => {
		const { link, token } = await newLink("prospect");
		expect(await findReportLink(token)).toEqual({ id: link.id, subjectId: A, kind: "prospect", lookbackDays: 30 });
		const [row] = await owner.select().from(reportLinks).where(eq(reportLinks.id, link.id));
		expect(row.tokenHash).not.toContain(token);
		expect(JSON.stringify(row)).not.toContain(token);
	});

	it("turns away a token it didn't make", async () => {
		await newLink();
		expect(await findReportLink("not-a-token")).toBeNull();
		expect(await findReportLink("A".repeat(43))).toBeNull();
	});

	it("refuses a link without a label or with a period out of range", async () => {
		await expect(
			asA(() => createReportLink(A, { kind: "client", label: "  ", lookbackDays: 30, createdBy: "staff" })),
		).rejects.toThrow(ReportLinkError);
		await expect(
			asA(() => createReportLink(A, { kind: "client", label: "Owner", lookbackDays: 400, createdBy: "staff" })),
		).rejects.toThrow(ReportLinkError);
	});

	it("stops working once revoked, and is revoked only once", async () => {
		const { link, token } = await newLink();
		expect(await asA(() => revokeReportLink(A, link.id, "staff@example.com"))).toBe(true);
		expect(await findReportLink(token)).toBeNull();
		expect(await asA(() => revokeReportLink(A, link.id, "staff@example.com"))).toBe(false);
		const [listed] = (await asA(() => listReportLinks(A))).filter(({ id }) => id === link.id);
		expect(listed).toMatchObject({ revokedBy: "staff@example.com" });
		expect(listed.revokedAt).toBeInstanceOf(Date);
	});

	it("counts views", async () => {
		const { link } = await newLink();
		await asA(() => recordReportView(A, link.id, NOW));
		await asA(() => recordReportView(A, link.id, NOW));
		const [listed] = (await asA(() => listReportLinks(A))).filter(({ id }) => id === link.id);
		expect(listed).toMatchObject({ views: 2, lastViewedAt: NOW });
	});

	it("keeps each subject's links to itself", async () => {
		const { link, token } = await newLink();
		expect(await asB(() => listReportLinks(B))).toEqual([]);
		expect(await asB(() => listReportLinks(A))).toEqual([]);
		expect(await asB(() => revokeReportLink(A, link.id, "staff"))).toBe(false);
		expect(await withSubject(B, () => findReportLink(token))).toBeNull();
		expect(await findReportLink(token)).not.toBeNull();
	});
});

describe("local report", () => {
	const report = (kind: "client" | "prospect") => asA(() => localReport(A, { kind, lookbackDays: 30, now: NOW }));

	it("reports each engine's mention rate, location tiers and canary pass rate", async () => {
		const result = await report("client");
		expect(result?.subject).toEqual({ name: `${A} name`, website: `https://${A}.example` });
		expect(result?.metrics?.mentionRate).toMatchObject({ successes: 1, trials: 3 });
		const engines = Object.fromEntries((result?.engines ?? []).map((engine) => [engine.model, engine]));
		expect(engines.chatgpt).toMatchObject({
			mentionRate: { successes: 1, trials: 2 },
			tiers: { T2: 2 },
			approximation: false,
			canary: { judged: 10, passed: 8, rate: 0.8, degraded: false },
		});
		expect(engines.claude).toMatchObject({ approximation: true, tiers: { T4: 1 }, canary: null });
	});

	it("lists every competitor tracked in each area, with the sources and gaps of its answers", async () => {
		const result = await report("client");
		const [raleigh] = result?.competition ?? [];
		expect(raleigh.competitors.map(({ name, mentions }) => [name, mentions])).toEqual([
			["Ace Plumbing", 2],
			["Quiet Pipes", 0],
		]);
		expect(result?.sources.find((source) => source.domain === "yelp.com")).toMatchObject({ runs: 2, namingSubject: 1 });
		const [gaps] = result?.gaps ?? [];
		expect(gaps.gaps.map((gap) => gap.domain)).toEqual(["angi.com"]);
		expect(gaps.gaps[0]).not.toHaveProperty("promptIds");
	});

	it("shows a client what was done, without staff notes, and leaves actions out of a prospect audit", async () => {
		const client = await report("client");
		expect(client?.actions).toHaveLength(1);
		expect(client?.actions?.[0]).toMatchObject({
			title: "angi.com",
			areaName: "Raleigh",
			prompts: ["emergency plumber near me"],
		});
		expect(JSON.stringify(client)).not.toContain("Internal: owner was hard to reach");
		expect(JSON.stringify(client)).not.toContain("staff@example.com");
		expect((await report("prospect"))?.actions).toBeNull();
	});

	describe("site readiness", () => {
		beforeAll(async () => {
			const older = await siteAudit("2026-09-01T12:00:00Z", { noindex: ["fail", "fail"] });
			await owner
				.update(siteAudits)
				.set({ catalogVersion: CATALOG_VERSION - 1 })
				.where(eq(siteAudits.id, older.id));
			await siteAudit("2026-10-01T12:00:00Z", {
				noindex: ["pass", "fail"],
				"snippet-directives": ["fail", "pass"],
				"redirect-hygiene": ["pass", "pass"],
			});
			await siteAudit("2026-10-20T12:00:00Z", {
				noindex: ["pass", "fail"],
				"snippet-directives": ["pass", "pass"],
				"redirect-hygiene": ["pass", "warn"],
			});
			await siteAudit("2026-11-05T12:00:00Z", {
				noindex: ["pass", "pass"],
				"snippet-directives": ["pass", "pass"],
				"redirect-hygiene": ["pass", "warn"],
			});
			await siteAudit("2026-11-20T12:00:00Z", { noindex: ["fail", "fail"] });
		});

		it("shows a prospect the last audit before the period ends, with its top scored fixes", async () => {
			const readiness = (await report("prospect"))?.readiness;
			expect(readiness).toMatchObject({
				completedAt: new Date("2026-11-05T12:00:00Z"),
				flow: "quick",
				blocked: false,
				cap: null,
				trend: null,
				fixed: null,
			});
			expect(readiness?.score).toBeGreaterThan(0);
			expect(readiness?.topFixes?.map((fix) => fix.checkId)).toEqual(["redirect-hygiene"]);
			expect(readiness?.topFixes?.[0]).not.toHaveProperty("rank");
		});

		it("shows a client the score trend of comparable audits and what was fixed since the period began", async () => {
			const readiness = (await report("client"))?.readiness;
			expect(readiness?.topFixes).toBeNull();
			expect(readiness?.trend?.map((point) => point.completedAt.toISOString().slice(0, 10))).toEqual([
				"2026-10-01",
				"2026-10-20",
				"2026-11-05",
			]);
			expect(readiness?.fixed?.since).toEqual(new Date("2026-10-01T12:00:00Z"));
			const fixed = Object.fromEntries(
				(readiness?.fixed?.checks ?? []).map((check) => [check.id, check.changes.map((change) => change.pageUrl)]),
			);
			expect(fixed).toEqual({
				noindex: [`https://${A}.example/services`],
				"snippet-directives": [`https://${A}.example/`],
			});
		});

		it("has nothing to show before the subject's first audit", async () => {
			const early = await asA(() =>
				localReport(A, { kind: "client", lookbackDays: 30, now: new Date("2026-08-01T12:00:00Z") }),
			);
			expect(early?.readiness).toBeNull();
		});
	});

	it("shows nothing of a subject outside its scope", async () => {
		expect(await asB(() => localReport(A, { kind: "client", lookbackDays: 30, now: NOW }))).toBeNull();
	});
});
