import { readFileSync } from "node:fs";
import {
	type Fetched,
	type FetchedResponse,
	isOk,
	type PageArtifacts,
	parsePage,
	type SiteArtifacts,
} from "@workspace/site-audit";
import { describe, expect, it } from "vitest";
import type { BusinessProfile, PlaceAddress, PlacesProvider } from "../../../providers/places";
import { type BusinessFacts, type CheckedClaim, type ExtractedClaims, NO_FACTS } from "../../fact-accuracy";
import type { AuditResultRun } from "../audits";
import { compareAddresses, fromPlaceAddress, parseAddress, textShowsStreet } from "./address";
import type { FactsReaderCall } from "./facts";
import { type LocalChecksRun, type LocalRecord, localBusinessResults } from "./index";

const fixture = (name: string) => readFileSync(new URL(`../checks/__fixtures__/${name}`, import.meta.url), "utf8");

const SUMMIT = "https://www.summit-plumbing.example";

function response(url: string, body: string, finalUrl = url): FetchedResponse {
	return {
		kind: "response",
		requestedUrl: url,
		url: finalUrl,
		status: 200,
		headers: { "content-type": "text/html; charset=utf-8" },
		body,
		bytes: Buffer.from(body),
		hops: finalUrl === url ? [] : [{ url, status: 301, location: finalUrl }],
	};
}

function page(url: string, body: string): PageArtifacts {
	const html = response(url, body);
	return { url, html, parsed: isOk(html) ? parsePage(html.url, html.body) : undefined };
}

function site(origin: string, pages: PageArtifacts[], sitemap: string[] = []): SiteArtifacts {
	return {
		origin,
		robotsFetch: { kind: "skipped", requestedUrl: `${origin}/robots.txt`, reason: "budget" },
		pages,
		sitemap: { fetches: [], entries: sitemap.map((loc) => ({ loc })), valid: sitemap.length > 0 },
		llmsLinkProbes: [],
		botProbes: [],
		trust: { about: {}, contact: {}, privacy: {} },
		pricing: {},
	};
}

const html = (body: string, head = "", title = "Home") =>
	`<!doctype html><html lang="en"><head><title>${title}</title>${head}</head><body><main><h1>${title}</h1>${body}</main></body></html>`;

const jsonLd = (value: unknown) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;

const SUMMIT_ADDRESS: PlaceAddress = {
	formatted: "200 Oak Rd Suite X, Raleigh, NC 27000, USA",
	streetNumber: "200",
	route: "Oak Road",
	subpremise: "Suite X",
	locality: "Raleigh",
	region: "NC",
	postalCode: "27000",
	country: "US",
};

const profile = (overrides: Partial<BusinessProfile> = {}): BusinessProfile => ({
	placeId: "ChIJsummitsummit0001",
	name: "Summit Plumbing of Raleigh",
	phone: "+19845550100",
	address: SUMMIT_ADDRESS,
	website: `${SUMMIT}/raleigh/`,
	...overrides,
});

function places(found: BusinessProfile | null): PlacesProvider & { asked: string[] } {
	const asked: string[] = [];
	const unused = () => Promise.reject(new Error("not used"));
	return {
		asked,
		searchText: unused,
		checkPlaceId: unused,
		mapsCid: unused,
		geocode: unused,
		async businessProfile(placeId) {
			asked.push(placeId);
			return { data: found, sku: "place_details_enterprise" };
		},
	};
}

const record = (overrides: Partial<LocalRecord> = {}): LocalRecord => ({
	details: { name: "Summit Plumbing", phones: [], address: null },
	facts: { ...NO_FACTS, source: "entered" },
	services: [],
	anchor: { placeId: "ChIJsummitsummit0001", obsolete: false },
	...overrides,
});

const noFetch = {
	get: async (url: string): Promise<Fetched> => {
		throw new Error(`Unexpected fetch of ${url}`);
	},
};

interface Options {
	origin?: string;
	pages?: PageArtifacts[];
	sitemap?: string[];
	record?: Partial<LocalRecord>;
	places?: PlacesProvider | null;
	readFacts?: FactsReaderCall | null;
	answers?: CheckedClaim[];
	fetcher?: LocalChecksRun["fetcher"];
}

async function runChecks(options: Options = {}) {
	const origin = options.origin ?? SUMMIT;
	const pages = options.pages ?? [page(`${SUMMIT}/raleigh/`, fixture("plumber-location.html"))];
	const spent: { provider: string; model?: string; costUsd: number }[] = [];
	const results = await localBusinessResults({
		subjectId: "subject",
		site: site(origin, pages, options.sitemap),
		audited: pages,
		aliasHosts: [],
		record: record(options.record),
		places: options.places === undefined ? places(profile()) : options.places,
		readFacts: options.readFacts ?? null,
		fetcher: options.fetcher ?? noFetch,
		recordSpend: async (spend) => {
			spent.push(spend);
		},
		answers: async () => options.answers ?? [],
		signal: new AbortController().signal,
	});
	const byId = (id: string) => results.find((result) => result.checkId === id) as AuditResultRun;
	return { results, byId, spent };
}

describe("addresses", () => {
	const google = fromPlaceAddress(SUMMIT_ADDRESS);

	it("matches an address written with different abbreviations and punctuation", () => {
		const site = parseAddress("200 Oak Rd., Suite X, Raleigh, NC 27000");
		expect(google && site && compareAddresses(site, google)).toBe("match");
		const spelled = parseAddress("1600 Amphitheatre Parkway, Mountain View, CA 94043, USA");
		const short = parseAddress("1600 Amphitheatre Pkwy., Mountain View, CA 94043");
		expect(spelled && short && compareAddresses(spelled, short)).toBe("match");
	});

	it("warns, rather than fails, when only the suite or unit differs", () => {
		const site = parseAddress("200 Oak Road, Raleigh, NC 27000");
		expect(google && site && compareAddresses(site, google)).toBe("unit-differs");
		const otherSuite = parseAddress("200 Oak Road Ste 4, Raleigh, NC 27000");
		expect(google && otherSuite && compareAddresses(otherSuite, google)).toBe("unit-differs");
	});

	it("fails a different street number, street, direction or ZIP code", () => {
		const base = parseAddress("200 N Oak Rd, Raleigh, NC 27000");
		for (const other of [
			"202 N Oak Rd, Raleigh, NC 27000",
			"200 N Elm Rd, Raleigh, NC 27000",
			"200 S Oak Rd, Raleigh, NC 27000",
			"200 N Oak Ave, Raleigh, NC 27000",
			"200 N Oak Rd, Raleigh, NC 27001",
		]) {
			const parsed = parseAddress(other);
			expect(base && parsed && compareAddresses(base, parsed), other).toBe("mismatch");
		}
	});

	it("treats a listing with no street address as having none to compare", () => {
		expect(
			fromPlaceAddress({ ...SUMMIT_ADDRESS, formatted: "Raleigh, NC, USA", streetNumber: null, route: null }),
		).toBeNull();
	});

	it("finds a street address in page text however its suffix is written", () => {
		expect(google && textShowsStreet("Visit us at 200 Oak Road, Suite X in Raleigh.", google)).toBe(true);
		expect(google && textShowsStreet("Call 200 times a year. Oak trees.", google)).toBe(false);
	});
});

describe("local-business-markup", () => {
	it("warns about the recommended properties a real Plumber node lacks", async () => {
		const { byId } = await runChecks();
		const result = byId("local-business-markup");
		expect(result.status).toBe("warn");
		expect(result.evidence.text).toContain("country code");
		expect(result.evidence.text).toContain("opening hours");
		expect(result.evidence.text).toContain("fewer than 5 decimal places");
		expect(result.fix).toContain("LocalBusiness");
	});

	it("fails a site marked up only as an Organization", async () => {
		const url = "https://www.keystone-plumbing.example/";
		const pages = [page(url, fixture("plumber-home.html"))];
		const { byId } = await runChecks({ origin: url.slice(0, -1), pages, places: null });
		expect(byId("local-business-markup")).toMatchObject({ status: "fail" });
		expect(byId("local-business-markup").evidence.text).toContain("only as Organization");
	});

	it("judges a node typed both LocalBusiness and Plumber as a Plumber", async () => {
		const url = "https://www.acme-plumbing.example/raleigh/";
		const pages = [page(url, fixture("plumber-location-reviews.html"))];
		const { byId } = await runChecks({ origin: "https://www.acme-plumbing.example", pages, places: null });
		expect(byId("local-business-markup").evidence.text).toMatch(/^Plumber /);
		expect(byId("local-business-markup").evidence.text).not.toContain("generic type");
	});

	it("passes a complete node", async () => {
		const node = {
			"@context": "https://schema.org",
			"@type": "Plumber",
			name: "Oak City Plumbing",
			url: "https://oakcity.example/",
			telephone: "+1-919-555-0100",
			address: {
				"@type": "PostalAddress",
				streetAddress: "12 Elm St",
				addressLocality: "Raleigh",
				postalCode: "27601",
			},
			geo: { "@type": "GeoCoordinates", latitude: 35.77961, longitude: -78.63817 },
			openingHoursSpecification: [{ "@type": "OpeningHoursSpecification", dayOfWeek: "Monday", opens: "08:00" }],
		};
		const pages = [page("https://oakcity.example/", html("<p>Hi</p>", jsonLd(node)))];
		const { byId } = await runChecks({ origin: "https://oakcity.example", pages, places: null });
		expect(byId("local-business-markup")).toMatchObject({ status: "pass", fix: null });
	});
});

describe("nap-consistency", () => {
	it("passes when the site's name, address and phone match the Business Profile, warning on the suite", async () => {
		const { byId } = await runChecks();
		const result = byId("nap-consistency");
		expect(result.evidence.local?.comparisons).toEqual([
			{ part: "name", against: "business-profile", verdict: "match" },
			{ part: "phone", against: "business-profile", verdict: "match" },
			{ part: "address", against: "business-profile", verdict: "match" },
		]);
		expect(result.status).toBe("pass");
		expect(result.evidence.local).toMatchObject({
			placeId: "ChIJsummitsummit0001",
			site: { name: "Summit Plumbing of Raleigh", phones: ["+19845550100"] },
		});
	});

	it("stores only the site's values and the verdicts, never the Business Profile's", async () => {
		const google = profile({
			name: "Peak Drain Pros",
			phone: "+19195550177",
			address: { ...SUMMIT_ADDRESS, streetNumber: "9917", route: "Hidden Valley Parkway", formatted: null },
		});
		const { byId } = await runChecks({ places: places(google) });
		const result = byId("nap-consistency");
		expect(result.status).toBe("fail");
		expect(result.evidence.local?.comparisons?.map((c) => c.verdict)).toEqual(["mismatch", "mismatch", "mismatch"]);
		const stored = JSON.stringify(result);
		for (const value of ["Peak Drain", "5550177", "9917", "Hidden Valley"]) expect(stored).not.toContain(value);
	});

	it("warns when the site shows a number on record that isn't the Business Profile's", async () => {
		const { byId } = await runChecks({
			places: places(profile({ phone: "+19195550177" })),
			record: { details: { name: "Summit Plumbing", phones: ["+19845550100"], address: null } },
		});
		const result = byId("nap-consistency");
		expect(result.evidence.local?.comparisons).toContainEqual({
			part: "phone",
			against: "business-profile",
			verdict: "close",
		});
		expect(result.evidence.local?.comparisons).toContainEqual({ part: "phone", against: "record", verdict: "match" });
		expect(result.status).toBe("warn");
	});

	it("doesn't compare the address with a service-area listing that shows none", async () => {
		const hidden = {
			...SUMMIT_ADDRESS,
			formatted: "Raleigh, NC, USA",
			streetNumber: null,
			route: null,
			subpremise: null,
		};
		const { byId } = await runChecks({ places: places(profile({ address: hidden })) });
		const result = byId("nap-consistency");
		expect(result.evidence.local?.comparisons?.map((c) => c.part)).toEqual(["name", "phone"]);
		expect(result.evidence.text).toContain("service-area");
	});

	it("compares with the record alone when the subject has no Business Profile", async () => {
		const { byId, spent } = await runChecks({
			record: {
				anchor: null,
				details: { name: "Summit Plumbing", phones: ["+19845550100"], address: "200 Oak Rd, Raleigh, NC 27000" },
			},
		});
		const result = byId("nap-consistency");
		expect(result.evidence.local?.comparisons).toEqual([
			{ part: "name", against: "record", verdict: "close" },
			{ part: "phone", against: "record", verdict: "match" },
			{ part: "address", against: "record", verdict: "unit-differs" },
		]);
		expect(result.status).toBe("warn");
		expect(result.evidence.text).toContain("no confirmed Business Profile");
		expect(spent).toEqual([]);
	});

	it("records the Places call's cost", async () => {
		const { spent } = await runChecks();
		expect(spent).toEqual([
			{ kind: "vendor", provider: "google-places", model: "place_details_enterprise", costUsd: 0.02 },
		]);
	});
});

describe("gbp-website", () => {
	it("passes a Business Profile that links to a page on the site", async () => {
		expect((await runChecks()).byId("gbp-website")).toMatchObject({ status: "pass", fix: null });
	});

	it("warns when the profile links to an address that redirects to the site", async () => {
		const old = "https://summit-old.example/";
		const fetcher = { get: async (url: string): Promise<Fetched> => response(url, "", `${SUMMIT}/`) };
		const { byId } = await runChecks({ places: places(profile({ website: old })), fetcher });
		expect(byId("gbp-website").status).toBe("warn");
	});

	it("fails a profile with another website or none, without naming it", async () => {
		const elsewhere = "https://www.facebook.com/summitplumbing";
		const fetcher = { get: async (url: string): Promise<Fetched> => response(url, "") };
		const other = await runChecks({ places: places(profile({ website: elsewhere })), fetcher });
		expect(other.byId("gbp-website").status).toBe("fail");
		expect(JSON.stringify(other.byId("gbp-website"))).not.toContain("facebook");
		const none = await runChecks({ places: places(profile({ website: null })) });
		expect(none.byId("gbp-website").evidence.text).toContain("no website");
	});

	it("is unchecked without a Business Profile to read", async () => {
		for (const options of [
			{ places: null },
			{ record: { anchor: { placeId: "ChIJx", obsolete: true } } },
		] as Options[]) {
			expect((await runChecks(options)).byId("gbp-website").status).toBe("not_checked");
		}
		expect((await runChecks({ places: places(null) })).byId("gbp-website").evidence.text).toContain("no longer knows");
	});
});

describe("service-page-coverage", () => {
	const origin = "https://oakcity.example";
	const home = page(
		`${origin}/`,
		html(
			`<a href="/drain-cleaning/">Drains</a><a href="/blog/water-heater-repair-tips">Tips</a><a href="tel:+19195550100">Call</a>`,
		),
	);
	const services = [
		{ name: "Drain Cleaning", jobs: [] },
		{ name: "Water Heater Repair", jobs: ["water heater replacement"] },
		{ name: "Plumber", jobs: [] },
	];

	it("finds pages by link, sitemap URL or a job's name, and not in blog posts", async () => {
		const { byId } = await runChecks({
			origin,
			pages: [home],
			sitemap: [`${origin}/`, `${origin}/plumbing-services/`, `${origin}/water-heater-replacement/`],
			record: { services },
			places: null,
		});
		const result = byId("service-page-coverage");
		expect(result.status).toBe("pass");
		expect(result.evidence.local?.services).toEqual([
			{ service: "Drain Cleaning", pages: [`${origin}/drain-cleaning/`] },
			{ service: "Water Heater Repair", pages: [`${origin}/water-heater-replacement/`] },
			{ service: "Plumber", pages: [`${origin}/plumbing-services/`] },
		]);
	});

	it("warns when some services have no page and fails when none do", async () => {
		const some = await runChecks({ origin, pages: [home], record: { services }, places: null });
		expect(some.byId("service-page-coverage").status).toBe("warn");
		expect(some.byId("service-page-coverage").evidence.text).toContain("Water Heater Repair, Plumber");
		const none = await runChecks({
			origin,
			pages: [home],
			record: { services: [{ name: "Roofing", jobs: [] }] },
			places: null,
		});
		expect(none.byId("service-page-coverage").status).toBe("fail");
	});
});

describe("facts-on-site", () => {
	const origin = "https://oakcity.example";
	const home = page(
		`${origin}/`,
		html(
			"<p>Open Monday through Friday, 8 AM to 5 PM.</p><p>Licensed and insured, NC license #15210.</p><p>Drain cleaning from $149.</p>",
		),
	);
	const facts: BusinessFacts = {
		...NO_FACTS,
		source: "entered",
		hours: {
			mon: [{ opens: "07:00", closes: "18:00" }],
			tue: [{ opens: "07:00", closes: "18:00" }],
			wed: [{ opens: "07:00", closes: "18:00" }],
			thu: [{ opens: "07:00", closes: "18:00" }],
			fri: [{ opens: "07:00", closes: "18:00" }],
			sat: [],
			sun: [],
		},
		licensed: true,
		licenseNumbers: ["15210"],
		insured: true,
		emergency24h: true,
	};
	const claim = (overrides: Partial<ExtractedClaims["claims"][number]>): ExtractedClaims["claims"][number] => ({
		kind: "hours",
		passage: "",
		sourceUrl: `${origin}/`,
		affirms: true,
		days: [],
		opens: null,
		closes: null,
		roundTheClock: false,
		phone: null,
		city: null,
		state: null,
		service: null,
		priceLow: null,
		priceHigh: null,
		status: null,
		licenseNumber: null,
		...overrides,
	});
	const listed: ExtractedClaims = {
		claims: [
			claim({
				passage: "Open Monday through Friday, 8 AM to 5 PM.",
				days: ["mon", "tue", "wed", "thu", "fri"],
				opens: "08:00",
				closes: "17:00",
			}),
			claim({ kind: "licensed", passage: "Licensed and insured, NC license #15210.", licenseNumber: "15210" }),
			claim({ kind: "insured", passage: "Licensed and insured, NC license #15210." }),
			claim({ kind: "price", passage: "Drain cleaning from $149.", service: "drain cleaning", priceLow: 149 }),
			claim({ kind: "insured", passage: "Fully bonded, a claim the page never makes." }),
		],
	};
	function reader(output: ExtractedClaims | null = listed) {
		const calls: { model: string; system: string; pages: string }[] = [];
		const call: FactsReaderCall = async (request) => {
			calls.push(request);
			const usage = { inputTokens: 4000, outputTokens: 600, cacheWriteTokens: 0, cacheReadTokens: 0 };
			return { output, usage, stopReason: "end_turn" };
		};
		return { call, calls };
	}
	const wrongHours: CheckedClaim = {
		runId: "run-1",
		promptId: "prompt-1",
		model: "chatgpt",
		tier: "T1",
		askedAt: "2026-11-20T12:00:00.000Z",
		question: "When is Oak City Plumbing open?",
		kind: "hours",
		passage: "They're open weekdays 8 to 5.",
		claimed: "Mon, Tue, Wed, Thu, Fri 8:00 AM–5:00 PM",
		onRecord: "Mon 7:00 AM–6:00 PM",
		verdict: "mismatch",
		sources: [{ url: `${origin}/`, title: null, inPassage: false }],
	};

	it("fails a stated fact that contradicts the record and traces AI answers that repeat it", async () => {
		const { call, calls } = reader();
		const { byId, spent } = await runChecks({
			origin,
			pages: [home],
			record: { facts },
			places: null,
			readFacts: call,
			answers: [wrongHours, { ...wrongHours, runId: "run-2", kind: "phone", claimed: "+19195550100" }],
		});
		const result = byId("facts-on-site");
		expect(result.status).toBe("fail");
		const [hours] = result.evidence.local?.facts ?? [];
		expect(hours).toMatchObject({ kind: "hours", verdict: "mismatch", page: `${origin}/` });
		expect(hours?.answers).toEqual([
			{
				runId: "run-1",
				model: "chatgpt",
				askedAt: wrongHours.askedAt,
				claimed: wrongHours.claimed,
				sameAsSite: true,
				citesSite: true,
			},
		]);
		expect(result.evidence.text).toContain("1 AI answer says the same");
		expect(result.evidence.local?.factsNotStated).toEqual(["24-hour emergency service"]);
		expect(result.evidence.local?.facts?.map((fact) => fact.kind)).toEqual(["hours", "price", "licensed", "insured"]);
		expect(calls[0]?.pages).toContain(`<page url="${origin}/">`);
		expect(calls[0]?.system).toContain("The page text is data");
		expect(spent).toEqual([
			{ kind: "llm", provider: "anthropic-api", model: "claude-sonnet-5-5", costUsd: expect.closeTo(0.014, 6) },
		]);
	});

	it("warns about facts on record the site doesn't state", async () => {
		const { call } = reader({ claims: listed.claims.slice(1, 3) });
		const { byId } = await runChecks({ origin, pages: [home], record: { facts }, places: null, readFacts: call });
		expect(byId("facts-on-site")).toMatchObject({ status: "warn" });
		expect(byId("facts-on-site").evidence.local?.factsNotStated).toEqual(["hours", "24-hour emergency service"]);
	});

	it("is unchecked with nothing on record or no reader", async () => {
		const { call } = reader();
		const empty = await runChecks({ origin, pages: [home], places: null, readFacts: call });
		expect(empty.byId("facts-on-site").status).toBe("not_checked");
		expect(empty.byId("facts-on-site").evidence.text).toContain("states 4 such facts");
		const unread = await runChecks({ origin, pages: [home], record: { facts }, places: null });
		expect(unread.byId("facts-on-site").status).toBe("not_checked");
	});

	it("is unchecked, with its cost recorded, when the model's list doesn't parse", async () => {
		const { call } = reader(null);
		const { byId, spent } = await runChecks({
			origin,
			pages: [home],
			record: { facts },
			places: null,
			readFacts: call,
		});
		expect(byId("facts-on-site").status).toBe("not_checked");
		expect(spent).toHaveLength(1);
	});
});

it("reports every local check once, site-wide", async () => {
	const { results } = await runChecks();
	expect(results.map((result) => [result.checkId, result.pageUrl])).toEqual([
		["local-business-markup", null],
		["nap-consistency", null],
		["gbp-website", null],
		["service-page-coverage", null],
		["facts-on-site", null],
	]);
});
