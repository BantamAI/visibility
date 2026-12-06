import http from "node:http";
import type { AddressInfo } from "node:net";
import { brands, organization } from "@workspace/lib/db/schema";
import { createOwnerDb } from "@workspace/lib/test/integration/owner-db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
	siteAuditSettings as settingsTable,
	siteAuditCrawlUrls,
	siteAuditPages,
	siteAuditResults,
	siteAudits,
} from "../schema";
import { withSubject } from "../tenancy";
import { failStaleAudits, requestFullAudit } from "./audits";
import { FULL_AUDIT_REQUESTS_PER_PAGE, PAGE_LIMIT, STALE_AUDIT_MINUTES } from "./constants";
import type { DoorwayJudgeCall } from "./doorway/judge";
import { type AuditRunOptions, runSiteAudit } from "./run";
import { SiteAuditSettingsError, saveSiteAuditSettings, siteAuditSettings } from "./settings";

const ORG = "site-crawl-test-org";
const A = "site-crawl-test-a";
const B = "site-crawl-test-b";
const owner = createOwnerDb();

interface Route {
	status?: number;
	type?: string;
	headers?: Record<string, string>;
	body: string;
}

interface Site {
	origin: string;
	requests: { path: string; at: number }[];
	routes: Record<string, Route>;
	close: () => Promise<void>;
}

const sites: Site[] = [];

const page = (title: string, links: string[] = []) =>
	`<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="${title}."></head><body><main><h1>${title}</h1><p>${`${title} for homes in Raleigh. `.repeat(20)}</p>${links.map((href) => `<a href="${href}">${href}</a>`).join(" ")}</main></body></html>`;

const urlset = (origin: string, paths: string[]) =>
	`<urlset>${paths.map((path) => `<url><loc>${origin}${path}</loc></url>`).join("")}</urlset>`;

/** Serves `build(origin)`'s routes, each after `delayMs`; anything else is a 404. */
async function serveSite(build: (origin: string) => Record<string, Route>, delayMs = 0): Promise<Site> {
	const requests: Site["requests"] = [];
	const site: Site = { origin: "", requests, routes: {}, close: async () => {} };
	const server = http.createServer((req, res) => {
		const path = (req.url ?? "/").split("?")[0] as string;
		requests.push({ path, at: Date.now() });
		setTimeout(() => {
			const route = site.routes[path];
			if (!route) {
				res.writeHead(404, { "content-type": "text/html" }).end("<html><body>Not found</body></html>");
				return;
			}
			res
				.writeHead(route.status ?? 200, { "content-type": route.type ?? "text/html; charset=utf-8", ...route.headers })
				.end(route.body);
		}, delayMs);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	site.origin = `http://localhost:${(server.address() as AddressInfo).port}`;
	site.routes = build(site.origin);
	site.close = () =>
		new Promise<void>((resolve) => {
			server.closeAllConnections();
			server.close(() => resolve());
		});
	sites.push(site);
	return site;
}

/**
 * A plumber's site whose sitemap index has two children. Its pages link to a page no sitemap
 * lists (and from there one deeper), a careers page, a Spanish page, a PDF, a page robots.txt
 * keeps ChatSpyBot off, a price list served as CSV, and another site.
 */
const plumber = (origin: string): Record<string, Route> => ({
	"/robots.txt": {
		type: "text/plain",
		body: `User-agent: ChatSpyBot\nDisallow: /members/\n\nUser-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap_index.xml\n`,
	},
	"/sitemap_index.xml": {
		type: "application/xml",
		body: `<sitemapindex><sitemap><loc>${origin}/page-sitemap.xml</loc><lastmod>2026-11-30</lastmod></sitemap><sitemap><loc>${origin}/post-sitemap.xml</loc><lastmod>2026-01-01</lastmod></sitemap></sitemapindex>`,
	},
	"/page-sitemap.xml": { type: "application/xml", body: urlset(origin, ["/", "/services", "/about"]) },
	"/post-sitemap.xml": { type: "application/xml", body: urlset(origin, ["/blog/frozen-pipes"]) },
	"/": {
		body: page("Raleigh Plumbing", [
			"/services",
			"/services/drain-cleaning#book",
			"/careers",
			"/es/inicio",
			"/brochure.pdf",
			"/members/login",
			"/prices",
			"https://yelp.example/biz/raleigh-plumbing",
		]),
	},
	"/services": { body: page("Services", ["/services/drain-cleaning", "/"]) },
	"/services/drain-cleaning": { body: page("Drain Cleaning", ["/services/drain-cleaning/hydro-jetting"]) },
	"/services/drain-cleaning/hydro-jetting": { body: page("Hydro Jetting") },
	"/about": { body: page("About Us") },
	"/blog/frozen-pipes": { body: page("Frozen Pipes") },
	"/careers": { body: page("Careers") },
	"/es/inicio": { body: page("Inicio") },
	"/prices": { type: "text/csv", body: "service,price\ndrain cleaning,199\n" },
	"/members/login": { body: page("Members") },
});

const local: AuditRunOptions = {
	allowPrivateNetwork: true,
	delayMs: 0,
	cancelPollMs: 20,
	judge: null,
	crux: null,
	places: null,
	readFacts: null,
	doorway: null,
};

async function setWebsite(subjectId: string, website: string) {
	await owner.update(brands).set({ website }).where(eq(brands.id, subjectId));
}

const requestFull = (subjectId: string) =>
	withSubject(subjectId, () => requestFullAudit(subjectId, { trigger: "manual" }));
const runJob = (subjectId: string, auditId: string, options: Partial<AuditRunOptions> = {}) =>
	withSubject(subjectId, () => runSiteAudit(auditId, { ...local, ...options }));
const audit = async (id: string) => (await owner.select().from(siteAudits).where(eq(siteAudits.id, id)))[0];

/** Runs the audit's chain of jobs as the worker would, returning how each ended. */
async function runChain(subjectId: string, auditId: string, options: Partial<AuditRunOptions> = {}) {
	const outcomes: (string | null)[] = [];
	for (let job = 0; job < 50; job++) {
		const outcome = await runJob(subjectId, auditId, options);
		outcomes.push(outcome);
		if (outcome !== "continuing") return outcomes;
	}
	throw new Error("The audit never finished");
}

async function crawlRows(auditId: string) {
	const rows = await owner.select().from(siteAuditCrawlUrls).where(eq(siteAuditCrawlUrls.auditId, auditId));
	return new Map(rows.map((row) => [new URL(row.url).pathname, row]));
}

async function pagePaths(auditId: string) {
	const pages = await owner.select().from(siteAuditPages).where(eq(siteAuditPages.auditId, auditId));
	return pages.map((p) => new URL(p.url).pathname).sort();
}

beforeAll(async () => {
	await cleanUp();
	await owner.insert(organization).values({ id: ORG, name: "Site Crawl Test", slug: ORG, createdAt: new Date() });
	await owner.insert(brands).values([
		{ id: A, name: A, website: "https://a.example", organizationId: ORG, enabled: true },
		{ id: B, name: B, website: "https://b.example", organizationId: ORG, enabled: true },
	]);
});

afterEach(async () => {
	await Promise.all(sites.splice(0).map((site) => site.close()));
	await owner.delete(siteAudits).where(inArray(siteAudits.subjectId, [A, B]));
	await owner.delete(settingsTable).where(inArray(settingsTable.subjectId, [A, B]));
});

afterAll(async () => {
	await cleanUp();
	await owner.$client.end();
});

async function cleanUp() {
	await owner.delete(brands).where(inArray(brands.id, [A, B]));
	await owner.delete(organization).where(eq(organization.id, ORG));
}

describe("full audits", () => {
	it("crawls every sitemap and the links on each page, breadth-first, recording what it skipped and why", async () => {
		const site = await serveSite(plumber);
		await setWebsite(A, site.origin);
		const queued = await requestFull(A);
		expect(queued).toMatchObject({
			flow: "full",
			pagesPlanned: PAGE_LIMIT.default,
			requestsLimit: PAGE_LIMIT.default * FULL_AUDIT_REQUESTS_PER_PAGE,
		});

		const outcomes = await runChain(A, queued.id);
		expect(outcomes.at(0)).toBe("continuing");
		expect(outcomes.at(-1)).toBe("complete");

		expect(await pagePaths(queued.id)).toEqual([
			"/",
			"/about",
			"/blog/frozen-pipes",
			"/careers",
			"/es/inicio",
			"/services",
			"/services/drain-cleaning",
			"/services/drain-cleaning/hydro-jetting",
		]);
		const rows = await crawlRows(queued.id);
		expect(rows.get("/blog/frozen-pipes")).toMatchObject({ foundVia: "sitemap", depth: 1, state: "fetched" });
		expect(rows.get("/services/drain-cleaning")).toMatchObject({ foundVia: "link", depth: 1 });
		expect(rows.get("/services/drain-cleaning/hydro-jetting")).toMatchObject({ depth: 2, state: "fetched" });
		expect(rows.get("/careers")).toMatchObject({ deferred: "boilerplate", state: "fetched" });
		expect(rows.get("/es/inicio")).toMatchObject({ deferred: "translation", state: "fetched" });
		expect(rows.get("/brochure.pdf")).toMatchObject({ state: "skipped", skipReason: "non-html" });
		expect(rows.get("/prices")).toMatchObject({ state: "skipped", skipReason: "non-html" });
		expect(rows.get("/members/login")).toMatchObject({ state: "skipped", skipReason: "robots" });
		expect([...rows.values()].every((row) => row.url.startsWith(site.origin))).toBe(true);
		expect(site.requests.some((r) => r.path === "/members/login")).toBe(false);
		expect(site.requests.some((r) => r.path === "/brochure.pdf")).toBe(false);

		// Deferred pages wait for everything else, whatever their depth.
		const crawled = site.requests.map((r) => r.path);
		expect(crawled.lastIndexOf("/services/drain-cleaning/hydro-jetting")).toBeLessThan(crawled.indexOf("/careers"));

		const results = await owner.select().from(siteAuditResults).where(eq(siteAuditResults.auditId, queued.id));
		const httpOk = results.filter((r) => r.checkId === "http-ok");
		expect(httpOk).toHaveLength(8);
		expect(results.filter((r) => r.checkId === "noindex" && r.pageId === null)).toHaveLength(1);

		const done = await audit(queued.id);
		expect(done).toMatchObject({ status: "complete", pagesAudited: 8, leasedUntil: null });
		expect(done?.score).not.toBeNull();
		expect(done?.requestsUsed).toBeLessThanOrEqual(done?.requestsLimit ?? 0);
	});

	it("takes the crawl up where the last job left off, never fetching a page twice", async () => {
		const site = await serveSite(plumber, 30);
		await setWebsite(A, site.origin);
		const queued = await requestFull(A);

		const outcomes = await runChain(A, queued.id, { sliceSeconds: 0.1 });
		expect(outcomes.filter((outcome) => outcome === "continuing").length).toBeGreaterThan(2);
		expect(outcomes.at(-1)).toBe("complete");

		const crawlOnly = ["/services/drain-cleaning", "/services/drain-cleaning/hydro-jetting", "/careers"];
		for (const path of crawlOnly) {
			expect(site.requests.filter((r) => r.path === path)).toHaveLength(1);
		}
		expect(await pagePaths(queued.id)).toHaveLength(8);
		const rows = await crawlRows(queued.id);
		expect([...rows.values()].filter((row) => row.state === "pending")).toEqual([]);
	});

	it("waits while another job holds the audit, and takes it up once that job's lease runs out", async () => {
		const site = await serveSite(plumber);
		await setWebsite(A, site.origin);
		const queued = await requestFull(A);
		expect(await runJob(A, queued.id)).toBe("continuing");

		const held = new Date(Date.now() + 60_000);
		await owner.update(siteAudits).set({ leasedUntil: held }).where(eq(siteAudits.id, queued.id));
		const before = site.requests.length;
		expect(await runJob(A, queued.id)).toBeNull();
		expect(site.requests.length).toBe(before);

		await owner
			.update(siteAudits)
			.set({ leasedUntil: new Date(Date.now() - 1000) })
			.where(eq(siteAudits.id, queued.id));
		expect((await runChain(A, queued.id)).at(-1)).toBe("complete");
	});

	it("stops at the subject's page limit, leaving legal and translated pages for last", async () => {
		const areas = Array.from({ length: 60 }, (_, i) => `/areas/town-${i + 1}`);
		const site = await serveSite((origin) => ({
			"/robots.txt": { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n` },
			"/sitemap.xml": { type: "application/xml", body: urlset(origin, ["/privacy", "/fr/accueil", ...areas]) },
			"/": { body: page("Raleigh Plumbing", ["/terms"]) },
			...Object.fromEntries(areas.map((path) => [path, { body: page(`Plumber in ${path}`) }])),
		}));
		await setWebsite(A, site.origin);
		await withSubject(A, () => saveSiteAuditSettings(A, { pageLimit: 50, monthlyFullAudit: false }, []));
		const queued = await requestFull(A);
		expect(queued.pagesPlanned).toBe(50);

		expect((await runChain(A, queued.id)).at(-1)).toBe("complete");

		expect(await pagePaths(queued.id)).toHaveLength(50);
		const rows = await crawlRows(queued.id);
		expect(rows.get("/privacy")).toMatchObject({ state: "skipped", skipReason: "boilerplate" });
		expect(rows.get("/terms")).toMatchObject({ state: "skipped", skipReason: "boilerplate" });
		expect(rows.get("/fr/accueil")).toMatchObject({ state: "skipped", skipReason: "translation" });
		const limited = [...rows.values()].filter((row) => row.skipReason === "page-limit");
		expect(limited.length).toBeGreaterThan(0);
		expect(await audit(queued.id)).toMatchObject({ status: "complete", pagesAudited: 50 });
	});

	it("stops crawling a site that starts failing, and records the pages it never reached", async () => {
		const areas = Array.from({ length: 20 }, (_, i) => `/areas/town-${i + 1}`);
		const site = await serveSite((origin) => ({
			"/robots.txt": { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n` },
			"/sitemap.xml": { type: "application/xml", body: urlset(origin, areas) },
			"/": { body: page("Raleigh Plumbing") },
			...Object.fromEntries(areas.map((path) => [path, { body: page(`Plumber in ${path}`) }])),
		}));
		await setWebsite(A, site.origin);
		const queued = await requestFull(A);
		expect(await runJob(A, queued.id)).toBe("continuing");
		const sampled = new Set(site.requests.map((r) => r.path));
		for (const path of areas) site.routes[path] = { status: 500, body: "Server error" };

		expect((await runChain(A, queued.id)).at(-1)).toBe("complete");
		const rows = [...(await crawlRows(queued.id)).values()];
		expect(rows.filter((row) => row.skipReason === "host-stopped").length).toBeGreaterThan(0);
		const crawled = site.requests.filter((r) => r.path.startsWith("/areas/") && !sampled.has(r.path));
		expect(crawled).toHaveLength(2);
	});

	it("reads robots.txt again for each job, and waits as long as its Crawl-delay asks", async () => {
		const site = await serveSite((origin) => ({
			"/robots.txt": { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n` },
			"/sitemap.xml": { type: "application/xml", body: urlset(origin, ["/"]) },
			"/": { body: page("Raleigh Plumbing", ["/a", "/b", "/c"]) },
			"/a": { body: page("A") },
			"/b": { body: page("B") },
			"/c": { body: page("C") },
		}));
		await setWebsite(A, site.origin);
		const queued = await requestFull(A);
		expect(await runJob(A, queued.id)).toBe("continuing");

		site.routes["/robots.txt"] = { type: "text/plain", body: "User-agent: ChatSpyBot\nCrawl-delay: 1\nDisallow: /c\n" };
		const crawlStart = site.requests.length;
		expect((await runChain(A, queued.id)).at(-1)).toBe("complete");

		const crawl = site.requests.slice(crawlStart);
		expect(crawl.map((r) => r.path)).toEqual(["/robots.txt", "/a", "/b"]);
		expect((crawl[2]?.at ?? 0) - (crawl[1]?.at ?? 0)).toBeGreaterThanOrEqual(950);
		expect((await crawlRows(queued.id)).get("/c")).toMatchObject({ state: "skipped", skipReason: "robots" });
	});

	it("finds copied pages, sitemap pages nothing links to and sitemap URLs that shouldn't be listed, and groups pages by layout", async () => {
		const steps = (topic: string) =>
			Array.from({ length: 60 }, (_, i) => `Step ${i + 1} of ${topic}: we inspect the line with a camera first.`).join(
				" ",
			);
		const nav = '<header><nav><a href="/">Home</a></nav></header>';
		const service = (name: string) =>
			`<!doctype html><html><head><title>${name}</title></head><body>${nav}<main><article class="service"><h1>${name}</h1><section class="intro"><p>${name} by licensed plumbers. ${steps(name)}</p></section><section class="faq"><h2>Questions</h2><ul><li>Cost?</li><li>Time?</li></ul></section></article></main></body></html>`;
		const area = (town: string) =>
			`<!doctype html><html><head><title>${town}</title></head><body>${nav}<main><div class="area-hero"><h1>Plumber in ${town}</h1></div><div class="area-body"><p>We serve ${town}. ${steps("a home visit")}</p><blockquote>Five stars</blockquote><table><tr><td>Open 24/7</td></tr></table></div></main></body></html>`;
		const listed = [
			"/",
			"/services/drains",
			"/services/heaters",
			"/areas/cary",
			"/areas/apex",
			"/old-page",
			"/hidden",
			"/lonely",
		];
		const site = await serveSite((origin) => ({
			"/robots.txt": { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n` },
			"/sitemap.xml": { type: "application/xml", body: urlset(origin, listed) },
			"/": {
				body: page("Raleigh Plumbing", [
					"/services/drains",
					"/services/heaters",
					"/areas/cary",
					"/areas/apex",
					"/hidden",
					"/print/drains",
				]),
			},
			"/services/drains": { body: service("Drain Cleaning") },
			"/print/drains": {
				body: `<!doctype html><html><body>${nav}<main><h1>Drain Cleaning</h1><div><p>Drain Cleaning by licensed plumbers. ${steps("Drain Cleaning")}</p></div><h2>Questions</h2><ol><li>Cost?</li><li>Time?</li></ol></main></body></html>`,
			},
			"/services/heaters": { body: service("Water Heaters") },
			"/old-page": { status: 301, headers: { location: "/services/heaters" }, body: "" },
			"/areas/cary": { body: area("Cary") },
			"/areas/apex": { body: area("Apex") },
			"/hidden": { body: page("Hidden", ["/"]).replace("<head>", '<head><meta name="robots" content="noindex">') },
			"/lonely": { body: page("Lonely", ["/"]) },
		}));
		await setWebsite(A, site.origin);
		const queued = await requestFull(A);
		expect((await runChain(A, queued.id)).at(-1)).toBe("complete");

		const rows = await crawlRows(queued.id);
		expect(listed.every((path) => rows.get(path)?.inSitemap)).toBe(true);
		expect(rows.get("/print/drains")?.inSitemap).toBe(false);

		const results = await owner.select().from(siteAuditResults).where(eq(siteAuditResults.auditId, queued.id));
		const site_ = (checkId: string) => results.find((r) => r.checkId === checkId && r.pageId === null);
		const paths = (urls: readonly string[] | undefined) => (urls ?? []).map((u) => new URL(u).pathname);

		const duplicates = site_("duplicate-content");
		expect(duplicates?.status).toBe("fail");
		expect(duplicates?.evidence.duplicates?.map((group) => [group.kind, paths(group.pages)])).toEqual([
			["exact", ["/print/drains", "/services/drains"]],
			["near", ["/areas/apex", "/areas/cary"]],
		]);

		const links = site_("internal-links");
		expect(links?.status).toBe("fail");
		expect(paths(links?.evidence.pages)).toEqual(["/lonely"]);

		const sitemap = site_("sitemap-coverage");
		expect(sitemap?.status).toBe("fail");
		expect(sitemap?.evidence.issues?.map((issue) => [new URL(issue.page).pathname, issue.issue])).toEqual(
			expect.arrayContaining([
				["/old-page", `Redirects to ${site.origin}/services/heaters`],
				["/hidden", "Is marked noindex"],
			]),
		);
		expect(sitemap?.evidence.issues).toHaveLength(2);

		const pages = await owner.select().from(siteAuditPages).where(eq(siteAuditPages.auditId, queued.id));
		const template = (path: string) => pages.find((p) => new URL(p.url).pathname === path)?.templateUrl;
		expect(template("/services/drains")).toBe(`${site.origin}/services/drains`);
		expect(template("/services/heaters")).toBe(`${site.origin}/services/drains`);
		expect(template("/areas/cary")).toBe(`${site.origin}/areas/apex`);
		expect(template("/areas/apex")).toBe(`${site.origin}/areas/apex`);
		expect(template("/print/drains")).toBeNull();
		expect(pages.some((p) => p.contentHash && p.links === null)).toBe(false);
	});

	it("judges city pages that are one template with the town swapped, reading them again after the crawl", async () => {
		const towns = ["Cary", "Apex", "Garner", "Clayton"];
		const city = (town: string) =>
			`<!doctype html><html><head><title>Plumber in ${town}, NC</title></head><body><main><h1>Plumber in ${town}, NC</h1>${[
				`Looking for a reliable plumber in ${town}? Our licensed team fixes leaks, clogs and water heaters for ${town} homeowners every day.`,
				`We know ${town} homes and treat every one like our own, with upfront prices and clean work from start to finish.`,
				"Our trucks carry the parts for most repairs, so most jobs are done on the first visit without a second trip.",
				`Call today to book the most trusted plumbing company serving ${town} and the surrounding communities.`,
				"Every repair comes with a written warranty on parts and labor, and we never charge extra for nights or weekends.",
			]
				.map((text) => `<p>${text}</p>`)
				.join("")}</main></body></html>`;
		const paths = towns.map((town) => `/areas/${town.toLowerCase()}`);
		const site = await serveSite((origin) => ({
			"/robots.txt": { type: "text/plain", body: `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n` },
			"/sitemap.xml": { type: "application/xml", body: urlset(origin, ["/", ...paths]) },
			"/": { body: page("Raleigh Plumbing", paths) },
			...Object.fromEntries(towns.map((town, index) => [paths[index], { body: city(town) }])),
		}));
		const doorway: DoorwayJudgeCall = async () => ({
			output: {
				reason: "Town pages from one template.",
				areaPages: true,
				pages: towns.map((town, index) => ({
					page: index + 1,
					place: town,
					reason: "Only the town name changes.",
					areaSpecific: false,
					quote: null,
				})),
			},
			usage: { inputTokens: 2000, outputTokens: 300, cacheWriteTokens: 0, cacheReadTokens: 0 },
			stopReason: "end_turn",
		});
		await setWebsite(A, site.origin);
		const queued = await requestFull(A);
		expect((await runChain(A, queued.id, { doorway })).at(-1)).toBe("complete");

		const results = await owner.select().from(siteAuditResults).where(eq(siteAuditResults.auditId, queued.id));
		const result = results.find((r) => r.checkId === "doorway-risk");
		expect(result?.status).toBe("fail");
		const [cluster] = result?.evidence.doorways ?? [];
		expect(cluster?.outcome).toBe("doorway");
		expect(cluster?.pages.map((url) => new URL(url).pathname).sort()).toEqual([...paths].sort());
		expect(cluster?.sharedShare).toBeGreaterThan(0.5);
		expect(
			site.requests
				.slice(-paths.length)
				.map((r) => r.path)
				.sort(),
		).toEqual([...paths].sort());
		expect((await audit(queued.id))?.costUsd).toBeGreaterThan(0);
	});

	it("frees the subject's slot when a full audit's jobs stop, however long it has run", async () => {
		const queued = await requestFull(A);
		const longAgo = new Date(Date.now() - 3 * STALE_AUDIT_MINUTES * 60 * 1000);
		await owner
			.update(siteAudits)
			.set({ status: "running", createdAt: longAgo, startedAt: longAgo, heartbeatAt: new Date() })
			.where(eq(siteAudits.id, queued.id));
		expect(await withSubject(A, () => failStaleAudits())).toBe(0);

		const silent = new Date(Date.now() - (STALE_AUDIT_MINUTES + 1) * 60 * 1000);
		await owner.update(siteAudits).set({ heartbeatAt: silent }).where(eq(siteAudits.id, queued.id));
		expect(await withSubject(A, () => failStaleAudits())).toBe(1);
		expect(await audit(queued.id)).toMatchObject({ status: "failed", error: expect.stringMatching(/lost/) });
	});
});

describe("site audit settings", () => {
	it("defaults the page limit, keeps one the subject sets, and refuses one out of range", async () => {
		const defaults = { pageLimit: PAGE_LIMIT.default, monthlyFullAudit: false };
		expect(await withSubject(A, () => siteAuditSettings(A))).toEqual(defaults);
		await withSubject(A, () => saveSiteAuditSettings(A, { pageLimit: 1200, monthlyFullAudit: false }, []));
		expect(await withSubject(A, () => siteAuditSettings(A))).toEqual({ pageLimit: 1200, monthlyFullAudit: false });
		expect(await withSubject(B, () => siteAuditSettings(B))).toEqual(defaults);

		for (const pageLimit of [PAGE_LIMIT.min - 1, PAGE_LIMIT.max + 1, 100.5]) {
			await expect(
				withSubject(A, () => saveSiteAuditSettings(A, { pageLimit, monthlyFullAudit: false }, [])),
			).rejects.toBeInstanceOf(SiteAuditSettingsError);
		}
		const [row] = await owner.select().from(settingsTable).where(eq(settingsTable.subjectId, A));
		expect(row?.pageLimit).toBe(1200);
	});
});
