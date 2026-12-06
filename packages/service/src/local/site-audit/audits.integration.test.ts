import http from "node:http";
import type { AddressInfo } from "node:net";
import { db } from "@workspace/lib/db/db";
import { brands, citations, organization, promptRuns, prompts, usageEvents } from "@workspace/lib/db/schema";
import { createOwnerDb } from "@workspace/lib/test/integration/owner-db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { CruxProvider } from "../../providers/crux";
import type { PlacesProvider } from "../../providers/places";
import { placeAnchors, siteAuditPages, siteAuditResults, siteAudits, subjectServices } from "../schema";
import { withSubject } from "../tenancy";
import {
	AuditInProgressError,
	cancelSiteAudit,
	failStaleAudits,
	recordAuditSpend,
	requestQuickAudit,
	requestRecheckAudit,
	rescoreSiteAudits,
	siteAuditFixes,
} from "./audits";
import { CATALOG_VERSION, CHECK_CATALOG } from "./catalog";
import { compareWithPreviousAudit } from "./compare";
import { SITE_AUDIT_LLM_EVENT, SITE_AUDIT_VENDOR_EVENT, STALE_AUDIT_MINUTES } from "./constants";
import type { JudgeCall, JudgeOutput } from "./helpful-content/judge";
import { RUBRIC_GROUP_IDS } from "./helpful-content/rubric";
import { type AuditRunOptions, runSiteAudit } from "./run";
import { CURRENT_SCORECARD, scoreAudit } from "./score";
import { siteAuditPageView, siteAuditView } from "./view";

const ORG = "site-audit-test-org";
const A = "site-audit-test-a";
const B = "site-audit-test-b";
const owner = createOwnerDb();

interface Site {
	origin: string;
	requests: string[];
	close: () => Promise<void>;
}

const sites: Site[] = [];

const page = (title: string, body: string, head = "") =>
	`<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="${title}.">${head}</head><body><main><h1>${title}</h1>${body}</main></body></html>`;

interface SiteOptions {
	delayMs?: number;
	robots?: { status?: number; body?: string };
	/** Every request but robots.txt gets this status, as a firewall answers. */
	refuseWith?: number;
	/** Read on every request, so a test can fix the site between audits: no noindex, and a mobile viewport. */
	fixed?: boolean;
}

/**
 * A plumber's site with a sitemap of three pages, one of them marked noindex, and an emergency
 * page the sitemap leaves out.
 */
async function serveSite(options: SiteOptions = {}): Promise<Site> {
	const { delayMs = 0, robots, refuseWith } = options;
	const requests: string[] = [];
	let origin = "";
	const server = http.createServer((req, res) => {
		const path = (req.url ?? "/").split("?")[0] as string;
		requests.push(path);
		const routes: Record<string, { type?: string; body: string }> = {
			"/robots.txt": {
				type: "text/plain",
				body: robots?.body ?? `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`,
			},
			"/sitemap.xml": {
				type: "application/xml",
				body: `<urlset>${["/", "/drain-cleaning", "/water-heaters"].map((loc) => `<url><loc>${origin}${loc}</loc></url>`).join("")}</urlset>`,
			},
			"/": { body: page("Raleigh Plumbing", `<p>${"Licensed plumbers serving Raleigh. ".repeat(30)}</p>`) },
			"/drain-cleaning": { body: page("Drain Cleaning", `<p>${"Same-day drain cleaning. ".repeat(30)}</p>`) },
			"/water-heaters": {
				body: page("Water Heaters", "<p>Old page.</p>", '<meta name="robots" content="noindex">'),
			},
			"/emergency-plumbing": {
				body: page("Emergency Plumbing", `<p>${"Plumbers on call all night. ".repeat(30)}</p>`),
			},
		};
		const route = routes[path];
		if (options.fixed && route && !route.type) {
			route.body = route.body
				.replace('<meta name="robots" content="noindex">', "")
				.replace("</head>", '<meta name="viewport" content="width=device-width, initial-scale=1"></head>');
		}
		setTimeout(() => {
			if (refuseWith && path !== "/robots.txt") {
				res.writeHead(refuseWith, { "content-type": "text/html" }).end("<html><body>Access denied</body></html>");
				return;
			}
			if (path === "/robots.txt" && robots?.status) {
				res.writeHead(robots.status, { "content-type": "text/plain" }).end("Unavailable");
				return;
			}
			if (!route) {
				res.writeHead(404, { "content-type": "text/html" }).end("<html><body>Not found</body></html>");
				return;
			}
			res.writeHead(200, { "content-type": route.type ?? "text/html; charset=utf-8" }).end(route.body);
		}, delayMs);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	origin = `http://localhost:${(server.address() as AddressInfo).port}`;
	const site = {
		origin,
		requests,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
	sites.push(site);
	return site;
}

const local: AuditRunOptions = {
	allowPrivateNetwork: true,
	delayMs: 0,
	cancelPollMs: 20,
	judge: null,
	crux: null,
	places: null,
	readFacts: null,
};

async function setWebsite(subjectId: string, website: string) {
	await owner.update(brands).set({ website }).where(eq(brands.id, subjectId));
}

const request = (subjectId: string) =>
	withSubject(subjectId, () => requestQuickAudit(subjectId, { trigger: "manual" }));
const run = (subjectId: string, auditId: string) => withSubject(subjectId, () => runSiteAudit(auditId, local));
const audit = async (id: string) => (await owner.select().from(siteAudits).where(eq(siteAudits.id, id)))[0];

beforeAll(async () => {
	await cleanUp();
	await owner.insert(organization).values({ id: ORG, name: "Site Audit Test", slug: ORG, createdAt: new Date() });
	await owner.insert(brands).values([
		{ id: A, name: A, website: "https://a.example", organizationId: ORG, enabled: true },
		{ id: B, name: B, website: "https://b.example", organizationId: ORG, enabled: true },
	]);
});

afterEach(async () => {
	await Promise.all(sites.splice(0).map((site) => site.close()));
	await owner.delete(siteAudits).where(inArray(siteAudits.subjectId, [A, B]));
	await owner.delete(usageEvents).where(eq(usageEvents.organizationId, ORG));
});

afterAll(async () => {
	await cleanUp();
	await owner.$client.end();
});

async function cleanUp() {
	await owner.delete(usageEvents).where(eq(usageEvents.organizationId, ORG));
	await owner.delete(brands).where(inArray(brands.id, [A, B]));
	await owner.delete(organization).where(eq(organization.id, ORG));
}

describe("site audits", () => {
	it("audits the subject's site and stores its pages, results and score", async () => {
		const site = await serveSite();
		await setWebsite(A, site.origin);
		const queued = await request(A);
		expect(queued).toMatchObject({ status: "queued", flow: "quick", catalogVersion: CATALOG_VERSION });

		expect(await run(A, queued.id)).toBe("complete");

		const done = await audit(queued.id);
		expect(done).toMatchObject({
			status: "complete",
			blocked: false,
			blockedReason: null,
			pagesAudited: 3,
			scoredVersion: CATALOG_VERSION,
		});
		expect(done?.requestsUsed).toBeGreaterThan(0);
		expect(done?.requestsUsed).toBeLessThanOrEqual(done?.requestsLimit ?? 0);

		const pages = await owner.select().from(siteAuditPages).where(eq(siteAuditPages.auditId, queued.id));
		expect(pages.map((p) => [new URL(p.url).pathname, p.httpStatus, p.priority]).sort()).toEqual([
			["/", 200, ["homepage"]],
			["/drain-cleaning", 200, []],
			["/water-heaters", 200, []],
		]);
		expect(pages.every((p) => /^[0-9a-f]{64}$/.test(p.contentHash ?? "") && p.fetchedAt !== null)).toBe(true);

		const results = await owner.select().from(siteAuditResults).where(eq(siteAuditResults.auditId, queued.id));
		const byCheck = new Map(results.map((r) => [r.checkId, r]));
		expect(byCheck.get("noindex")).toMatchObject({
			status: "warn",
			evidence: { pages: [`${site.origin}/water-heaters`] },
			fix: CHECK_CATALOG.find((c) => c.id === "noindex")?.fix,
		});
		expect(byCheck.get("metadata-social")?.status).toBeDefined();
		expect(results.filter((r) => r.checkId === "metadata")).toHaveLength(1);

		const pathOf = new Map(pages.map((p) => [p.id, new URL(p.url).pathname]));
		const perPage = (checkId: string) =>
			results
				.filter((r) => r.checkId === checkId)
				.map((r) => [pathOf.get(r.pageId ?? ""), r.status])
				.sort();
		expect(perPage("http-ok")).toEqual([
			["/", "pass"],
			["/drain-cleaning", "pass"],
			["/water-heaters", "pass"],
		]);
		expect(perPage("googlebot-robots").map(([, status]) => status)).toEqual(["pass", "pass", "pass"]);
		expect(perPage("mobile-viewport").map(([, status]) => status)).toEqual(["fail", "fail", "fail"]);
		expect(results.find((r) => r.checkId === "mobile-viewport")?.fix).toBe(
			CHECK_CATALOG.find((c) => c.id === "mobile-viewport")?.fix,
		);

		const rescored = scoreAudit({
			flow: "quick",
			blocked: false,
			pages: pages.map((p) => ({ id: p.id, priority: p.priority })),
			results,
		});
		expect(done?.score).toBe(rescored.score);
		expect(done?.checkedShare).toBeCloseTo(rescored.checkedShare);

		const fixes = await withSubject(A, () => siteAuditFixes(queued.id));
		const fixFor = (checkId: string) => fixes?.find((fix) => fix.checkId === checkId);
		expect(fixFor("noindex")).toMatchObject({
			status: "warn",
			optional: false,
			templates: [{ pattern: "/water-heaters", pages: [{ url: `${site.origin}/water-heaters`, status: "warn" }] }],
		});
		expect(fixFor("mobile-viewport")).toMatchObject({ status: "fail", affectedShare: 1 });
		expect(fixFor("mobile-viewport")?.templates.flatMap((t) => t.pages)).toHaveLength(3);
		const firstOptional = fixes?.findIndex((fix) => fix.optional) ?? -1;
		expect(fixes?.slice(firstOptional).every((fix) => fix.optional)).toBe(true);
		expect(await withSubject(B, () => siteAuditFixes(queued.id))).toBeNull();
	});

	it("shows a complete audit's pages, page-by-check grid and evidence, with each check's sources", async () => {
		const site = await serveSite();
		await setWebsite(A, site.origin);
		const queued = await request(A);
		expect(await withSubject(A, () => siteAuditView(queued.id))).toBeNull();
		await run(A, queued.id);

		const view = await withSubject(A, () => siteAuditView(queued.id));
		expect(view?.pages.map((p) => new URL(p.url).pathname)).toEqual(["/", "/drain-cleaning", "/water-heaters"]);
		const tiers = view?.pageChecks.map((check) => check.tier) ?? [];
		expect(tiers.indexOf("G1")).toBeLessThan(tiers.lastIndexOf("G2"));
		const heaters = view?.pages.find((p) => p.url.endsWith("/water-heaters"));
		expect(view?.grid).toContainEqual({ pageId: heaters?.id, checkId: "mobile-viewport", status: "fail" });
		expect(view?.siteResults.find((result) => result.id === "noindex")).toMatchObject({
			title: "Pages Not Hidden From Search",
			tier: "G1",
			status: "warn",
			sources: CHECK_CATALOG.find((c) => c.id === "noindex")?.sources,
		});
		expect(view?.fixes).toEqual(await withSubject(A, () => siteAuditFixes(queued.id)));

		const pageView = await withSubject(A, () => siteAuditPageView(queued.id, heaters?.id ?? ""));
		expect(pageView?.page).toMatchObject({ url: heaters?.url, httpStatus: 200 });
		const statuses = pageView?.results.map((result) => result.status) ?? [];
		expect(statuses[0]).toBe("fail");
		expect(statuses.indexOf("pass")).toBeGreaterThan(statuses.lastIndexOf("fail"));
		expect(pageView?.results.find((result) => result.id === "mobile-viewport")).toMatchObject({
			status: "fail",
			fix: CHECK_CATALOG.find((c) => c.id === "mobile-viewport")?.fix,
			evidence: { text: expect.any(String) },
		});

		expect(await withSubject(B, () => siteAuditView(queued.id))).toBeNull();
		expect(await withSubject(B, () => siteAuditPageView(queued.id, heaters?.id ?? ""))).toBeNull();
	});

	it("compares an audit with the subject's last one, showing what was fixed", async () => {
		const options: SiteOptions = {};
		const site = await serveSite(options);
		await setWebsite(A, site.origin);
		const first = await request(A);
		await run(A, first.id);
		expect(await withSubject(A, () => compareWithPreviousAudit(first.id))).toBeNull();

		options.fixed = true;
		const second = await request(A);
		await run(A, second.id);
		const comparison = await withSubject(A, () => compareWithPreviousAudit(second.id));
		const before = await audit(first.id);
		const after = await audit(second.id);
		expect(comparison).toMatchObject({
			previous: { id: first.id, score: before?.score },
			comparable: true,
			scoreChange: (after?.score ?? 0) - (before?.score ?? 0),
		});
		expect(comparison?.scoreChange).toBeGreaterThan(0);
		const fixed = new Map(comparison?.diff?.fixed.map((check) => [check.id, check.changes]));
		expect(fixed.get("noindex")).toEqual([{ pageUrl: null, before: "warn", after: "pass" }]);
		expect(
			fixed
				.get("mobile-viewport")
				?.map((change) => new URL(change.pageUrl ?? "").pathname)
				.sort(),
		).toEqual(["/", "/drain-cleaning", "/water-heaters"]);
		expect(comparison?.diff?.new.find((check) => check.id === "mobile-viewport")).toBeUndefined();
		expect(await withSubject(B, () => compareWithPreviousAudit(second.id))).toBeNull();
	});

	it("records the requests a running audit has made, for its progress", async () => {
		const site = await serveSite({ delayMs: 50 });
		await setWebsite(A, site.origin);
		const queued = await request(A);
		const running = run(A, queued.id);
		let seen = 0;
		while (seen === 0) {
			const current = await audit(queued.id);
			if (current?.status === "running") seen = current.requestsUsed;
			else if (current?.status !== "queued") break;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		expect(seen).toBeGreaterThan(0);
		expect(await running).toBe("complete");
	});

	it("judges the homepage and a service page against the content rubric, recording what it cost", async () => {
		const site = await serveSite();
		await setWebsite(A, site.origin);
		await owner.insert(subjectServices).values({ subjectId: A, name: "Drain Cleaning" });
		const judged: string[] = [];
		const judge: JudgeCall = async ({ page }) => {
			judged.push(page.split("\n")[0] ?? "");
			const output = Object.fromEntries(
				RUBRIC_GROUP_IDS.map((id) => [
					id,
					{
						reason: "Reason.",
						label: id === "expertise" ? "warn" : "pass",
						question: id === "expertise" ? 2 : null,
						quotes: [],
					},
				]),
			) as unknown as JudgeOutput;
			return {
				output,
				usage: { inputTokens: 5000, outputTokens: 1000, cacheWriteTokens: 0, cacheReadTokens: 0 },
				stopReason: "end_turn",
			};
		};
		const queued = await request(A);

		try {
			expect(await withSubject(A, () => runSiteAudit(queued.id, { ...local, judge }))).toBe("complete");
		} finally {
			await owner.delete(subjectServices).where(eq(subjectServices.subjectId, A));
		}

		expect(judged.sort()).toEqual([`URL: ${site.origin}/`, `URL: ${site.origin}/drain-cleaning`]);
		const pages = await owner.select().from(siteAuditPages).where(eq(siteAuditPages.auditId, queued.id));
		const pathOf = new Map(pages.map((p) => [p.id, new URL(p.url).pathname]));
		const results = await owner.select().from(siteAuditResults).where(eq(siteAuditResults.auditId, queued.id));
		const judgedResults = results
			.filter((r) => r.checkId === "helpful-content" || r.checkId === "content-organization")
			.map((r) => [pathOf.get(r.pageId ?? ""), r.checkId, r.status])
			.sort();
		expect(judgedResults).toEqual([
			["/", "content-organization", "pass"],
			["/", "helpful-content", "warn"],
			["/drain-cleaning", "content-organization", "pass"],
			["/drain-cleaning", "helpful-content", "warn"],
		]);
		expect(results.find((r) => r.checkId === "helpful-content")?.evidence.judge).toMatchObject({
			model: "claude-sonnet-5-5",
			pageCostUsd: 0.02,
		});

		const done = await audit(queued.id);
		expect(done?.costUsd).toBeCloseTo(0.04);
		const events = await owner.select().from(usageEvents).where(eq(usageEvents.brandId, A));
		expect(events.filter((e) => e.eventType === SITE_AUDIT_LLM_EVENT && e.model === "claude-sonnet-5-5")).toHaveLength(
			2,
		);
	});

	it("stores the origin's Core Web Vitals from CrUX and records the queries as usage", async () => {
		const site = await serveSite();
		await setWebsite(A, site.origin);
		const asked: string[] = [];
		const crux: CruxProvider = {
			async queryRecord(query, formFactor) {
				asked.push(`${"origin" in query ? query.origin : query.url} ${formFactor}`);
				if (formFactor === "PHONE") return null;
				return {
					scope: "origin",
					key: site.origin,
					formFactor,
					lcpMs: 4200,
					inpMs: 180,
					cls: 0.02,
					firstDate: "2026-11-03",
					lastDate: "2026-11-30",
				};
			},
		};
		const queued = await request(A);

		expect(await withSubject(A, () => runSiteAudit(queued.id, { ...local, crux }))).toBe("complete");

		expect(asked).toEqual([`${site.origin} PHONE`, `${site.origin} ALL`]);
		const results = await owner.select().from(siteAuditResults).where(eq(siteAuditResults.auditId, queued.id));
		const vitals = results.filter((r) => r.checkId === "core-web-vitals");
		expect(vitals).toHaveLength(1);
		expect(vitals[0]).toMatchObject({ pageId: null, status: "fail" });
		expect(vitals[0]?.evidence.fieldData).toMatchObject({ formFactor: "ALL", lcpMs: 4200 });
		const events = await owner.select().from(usageEvents).where(eq(usageEvents.brandId, A));
		expect(
			events
				.filter((e) => e.eventType === SITE_AUDIT_VENDOR_EVENT)
				.map((e) => [e.provider, e.units, e.estimatedCostUsd]),
		).toEqual([["crux", 2, "0.000000"]]);
	});

	it("checks local details against the Business Profile without storing Google's values", async () => {
		const site = await serveSite();
		await setWebsite(A, site.origin);
		await owner.insert(subjectServices).values({ subjectId: A, name: "Drain Cleaning" });
		await owner.insert(placeAnchors).values({
			subjectId: A,
			placeId: "ChIJsiteauditanchor01",
			searchQuery: "Raleigh Plumbing",
			confirmedBy: "staff",
		});
		const unused = () => Promise.reject(new Error("not used"));
		const places: PlacesProvider = {
			searchText: unused,
			checkPlaceId: unused,
			mapsCid: unused,
			geocode: unused,
			businessProfile: async (placeId) => ({
				data: {
					placeId,
					name: "Raleigh Plumbing",
					phone: "+19195550142",
					address: {
						formatted: "8123 Quiet Hollow Ln, Raleigh, NC 27601, USA",
						streetNumber: "8123",
						route: "Quiet Hollow Lane",
						subpremise: null,
						locality: "Raleigh",
						region: "NC",
						postalCode: "27601",
						country: "US",
					},
					website: `${site.origin}/`,
				},
				sku: "place_details_enterprise",
			}),
		};
		try {
			const queued = await request(A);
			expect(await withSubject(A, () => runSiteAudit(queued.id, { ...local, places }))).toBe("complete");

			const results = await owner.select().from(siteAuditResults).where(eq(siteAuditResults.auditId, queued.id));
			const status = (id: string) => results.find((r) => r.checkId === id)?.status;
			expect(status("gbp-website")).toBe("pass");
			expect(status("service-page-coverage")).toBe("pass");
			expect(status("local-business-markup")).toBe("fail");
			expect(status("facts-on-site")).toBe("not_checked");
			const nap = results.find((r) => r.checkId === "nap-consistency");
			expect(nap?.evidence.local?.placeId).toBe("ChIJsiteauditanchor01");
			const stored = JSON.stringify(results);
			for (const value of ["5550142", "8123", "Quiet Hollow"]) expect(stored).not.toContain(value);

			const events = await owner.select().from(usageEvents).where(eq(usageEvents.brandId, A));
			expect(
				events
					.filter((e) => e.eventType === SITE_AUDIT_VENDOR_EVENT)
					.map((e) => [e.provider, e.model, e.estimatedCostUsd]),
			).toEqual([["google-places", "place_details_enterprise", "0.020000"]]);
			expect(Number((await audit(queued.id))?.costUsd)).toBeCloseTo(0.02, 6);
		} finally {
			await owner.delete(placeAnchors).where(eq(placeAnchors.subjectId, A));
			await owner.delete(subjectServices).where(eq(subjectServices.subjectId, A));
		}
	});

	it("re-checks a fix by auditing only the homepage and the fix's pages, paying only for what its check needs", async () => {
		const site = await serveSite();
		await setWebsite(A, site.origin);
		const judged: string[] = [];
		const judge: JudgeCall = async ({ page }) => {
			judged.push(page.split("\n")[0] ?? "");
			const output = Object.fromEntries(
				RUBRIC_GROUP_IDS.map((id) => [id, { reason: "Reason.", label: "pass", question: null, quotes: [] }]),
			) as unknown as JudgeOutput;
			return {
				output,
				usage: { inputTokens: 5000, outputTokens: 1000, cacheWriteTokens: 0, cacheReadTokens: 0 },
				stopReason: "end_turn",
			};
		};
		const pagesOf = async (auditId: string) =>
			(await owner.select().from(siteAuditPages).where(eq(siteAuditPages.auditId, auditId)))
				.map((page) => new URL(page.url).pathname)
				.sort();

		const content = await withSubject(A, () =>
			requestRecheckAudit(A, { pages: [`${site.origin}/emergency-plumbing`], checkId: "helpful-content" }),
		);
		expect(await withSubject(A, () => runSiteAudit(content.id, { ...local, judge }))).toBe("complete");
		expect(await pagesOf(content.id)).toEqual(["/", "/emergency-plumbing"]);
		expect(judged).toEqual([`URL: ${site.origin}/emergency-plumbing`]);

		const alt = await withSubject(A, () =>
			requestRecheckAudit(A, { pages: [`${site.origin}/drain-cleaning`], checkId: "image-alt" }),
		);
		expect(await withSubject(A, () => runSiteAudit(alt.id, { ...local, judge }))).toBe("complete");
		expect(await pagesOf(alt.id)).toEqual(["/", "/drain-cleaning"]);
		expect(judged).toHaveLength(1);
		expect((await audit(alt.id))?.costUsd).toBe(0);
	});

	it("audits the subject's pages that tracked answers cite, as priority pages", async () => {
		const site = await serveSite();
		await setWebsite(A, site.origin);
		const [prompt] = await owner
			.insert(prompts)
			.values({ brandId: A, value: "Who fixes burst pipes at night in Raleigh?" })
			.returning({ id: prompts.id });
		const [answer] = await owner
			.insert(promptRuns)
			.values({
				promptId: prompt.id,
				brandId: A,
				model: "chatgpt",
				provider: "test",
				version: "test",
				webSearchEnabled: true,
				rawOutput: {},
			})
			.returning({ id: promptRuns.id });
		const cite = (url: string, domain: string, citationIndex: number) => ({
			promptRunId: answer.id,
			promptId: prompt.id,
			brandId: A,
			model: "chatgpt",
			url,
			domain,
			citationIndex,
			createdAt: new Date(),
		});
		await owner
			.insert(citations)
			.values([
				cite(`${site.origin}/emergency-plumbing?utm_source=chatgpt.com`, "localhost", 0),
				cite(`${site.origin}/drain-cleaning`, "localhost", 1),
				cite("https://yelp.example/biz/raleigh-plumbing", "yelp.example", 2),
			]);
		try {
			const queued = await request(A);
			expect(await run(A, queued.id)).toBe("complete");

			const pages = await owner.select().from(siteAuditPages).where(eq(siteAuditPages.auditId, queued.id));
			expect(pages.map((p) => [new URL(p.url).pathname, p.priority]).sort()).toEqual([
				["/", ["homepage"]],
				["/drain-cleaning", ["cited"]],
				["/emergency-plumbing", ["cited"]],
				["/water-heaters", []],
			]);
		} finally {
			await owner.delete(citations).where(eq(citations.brandId, A));
			await owner.delete(promptRuns).where(eq(promptRuns.brandId, A));
			await owner.delete(prompts).where(eq(prompts.brandId, A));
		}
	});

	it.each([
		{
			name: "robots.txt keeps the audit off the homepage",
			site: { robots: { body: "User-agent: *\nDisallow: /\n" } },
			reason: /robots\.txt doesn't let ChatSpyBot fetch the homepage/,
		},
		{
			name: "robots.txt fails with a server error",
			site: { robots: { status: 503 } },
			reason: /robots\.txt answered HTTP 503/,
		},
		{
			name: "a firewall refuses every page but robots.txt",
			site: { refuseWith: 403 },
			reason: /refused the audit's requests \(HTTP 403\)/,
		},
		{
			name: "a firewall refuses every request",
			site: { refuseWith: 403, robots: { status: 403 } },
			reason: /refused the audit's requests \(HTTP 403\)/,
		},
	])("scores a site that blocks the audit, saying why, when $name", async ({ site: options, reason }) => {
		const site = await serveSite(options);
		await setWebsite(A, site.origin);
		const queued = await request(A);
		expect(await run(A, queued.id)).toBe("complete");

		const done = await audit(queued.id);
		expect(done).toMatchObject({ status: "complete", blocked: true, blockedReason: expect.stringMatching(reason) });
		const pages = await owner.select().from(siteAuditPages).where(eq(siteAuditPages.auditId, queued.id));
		const results = await owner.select().from(siteAuditResults).where(eq(siteAuditResults.auditId, queued.id));
		const blocked = scoreAudit({ flow: "quick", blocked: true, pages, results });
		expect(done?.score).toBe(blocked.score);
		// What the site kept the audit from checking counts against it, so more of the weight is scored.
		expect(blocked.checkedShare).toBeGreaterThan(
			scoreAudit({ flow: "quick", blocked: false, pages, results }).checkedShare,
		);
	});

	it("runs one audit per subject at a time, and another subject's audit doesn't count", async () => {
		const first = await request(A);
		await expect(request(A)).rejects.toBeInstanceOf(AuditInProgressError);
		await expect(request(B)).resolves.toMatchObject({ subjectId: B });

		expect(await withSubject(A, () => cancelSiteAudit(first.id))).toBe(true);
		await expect(request(A)).resolves.toMatchObject({ status: "queued" });
	});

	it("never starts a cancelled audit", async () => {
		const queued = await request(A);
		await withSubject(A, () => cancelSiteAudit(queued.id));
		expect(await run(A, queued.id)).toBeNull();
		expect(await audit(queued.id)).toMatchObject({ status: "cancelled", startedAt: null });
	});

	it("stops a running audit when it's cancelled, storing nothing", async () => {
		const site = await serveSite({ delayMs: 100 });
		await setWebsite(A, site.origin);
		const queued = await request(A);
		const running = run(A, queued.id);
		while (site.requests.length < 2) await new Promise((resolve) => setTimeout(resolve, 10));
		await withSubject(A, () => cancelSiteAudit(queued.id));

		expect(await running).toBe("cancelled");
		expect(await audit(queued.id)).toMatchObject({ status: "cancelled", score: null });
		expect(await owner.select().from(siteAuditResults).where(eq(siteAuditResults.auditId, queued.id))).toEqual([]);
		const requestsAtCancel = site.requests.length;
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(site.requests.length).toBe(requestsAtCancel);
	});

	it("fails an audit of a site that can't be reached", async () => {
		const site = await serveSite();
		await site.close();
		await setWebsite(A, site.origin);
		const queued = await request(A);
		expect(await run(A, queued.id)).toBe("failed");
		expect(await audit(queued.id)).toMatchObject({ status: "failed", error: expect.stringMatching(/Couldn't reach/) });
	});

	it("frees the subject's slot when an audit's job is lost", async () => {
		const lost = await request(A);
		const longAgo = new Date(Date.now() - (STALE_AUDIT_MINUTES + 1) * 60 * 1000);
		await owner.update(siteAudits).set({ createdAt: longAgo }).where(eq(siteAudits.id, lost.id));

		await expect(request(A)).resolves.toMatchObject({ status: "queued" });
		expect(await audit(lost.id)).toMatchObject({ status: "failed", error: expect.stringMatching(/lost/) });
		expect(await withSubject(A, () => failStaleAudits())).toBe(0);
	});

	it("re-scores old audits under a newer catalog without changing their results", async () => {
		const site = await serveSite();
		await setWebsite(A, site.origin);
		const queued = await request(A);
		await run(A, queued.id);
		const scored = await audit(queued.id);
		const before = await owner.select().from(siteAuditResults).where(eq(siteAuditResults.auditId, queued.id));

		// The next catalog makes noindex optional, so its warning stops costing points.
		const next = {
			version: CURRENT_SCORECARD.version + 1,
			checks: CURRENT_SCORECARD.checks.map((c) => (c.id === "noindex" ? { ...c, tier: "O" as const, weight: 0 } : c)),
		};
		expect(await withSubject(A, () => rescoreSiteAudits(next))).toBe(1);
		expect(await withSubject(A, () => rescoreSiteAudits(next))).toBe(0);
		expect(await withSubject(A, () => rescoreSiteAudits())).toBe(0);

		const after = await audit(queued.id);
		expect(after).toMatchObject({ scoredVersion: next.version, catalogVersion: CATALOG_VERSION });
		expect(after?.tierSubtotals?.G1.total).toBe((scored?.tierSubtotals?.G1.total ?? 0) - 3);
		expect(after?.score).toBeGreaterThan(scored?.score ?? 100);
		expect(await owner.select().from(siteAuditResults).where(eq(siteAuditResults.auditId, queued.id))).toEqual(before);
	});

	it("records what an audit spends on its own cost and in the subject's usage", async () => {
		const queued = await request(A);
		await withSubject(A, async () => {
			await recordAuditSpend(queued.id, { kind: "llm", provider: "openai", model: "judge", costUsd: 0.012 });
			await recordAuditSpend(queued.id, { kind: "llm", provider: "openai", model: "judge", costUsd: 0.008 });
		});
		expect((await audit(queued.id))?.costUsd).toBeCloseTo(0.02);
		const events = await db
			.select({ type: usageEvents.eventType, cost: usageEvents.estimatedCostUsd })
			.from(usageEvents)
			.where(eq(usageEvents.brandId, A));
		expect(events).toEqual([
			{ type: SITE_AUDIT_LLM_EVENT, cost: "0.012000" },
			{ type: SITE_AUDIT_LLM_EVENT, cost: "0.008000" },
		]);
	});

	it("keeps a subject's audits out of another subject's reach", async () => {
		const queued = await request(A);
		expect(await withSubject(B, () => cancelSiteAudit(queued.id))).toBe(false);
		await expect(
			withSubject(B, () => recordAuditSpend(queued.id, { kind: "vendor", provider: "crux", costUsd: 1 })),
		).rejects.toThrow(/No site audit/);
		expect(await withSubject(B, () => runSiteAudit(queued.id, local))).toBeNull();
		expect(await audit(queued.id)).toMatchObject({ status: "queued" });
	});
});
