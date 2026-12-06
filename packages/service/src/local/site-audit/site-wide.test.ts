import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { minHash, shingles, TEXT_SIGNATURE_SIZE, words } from "./page-signals";
import {
	assignTemplates,
	duplicateContent,
	internalLinks,
	type SiteWideInput,
	type SiteWidePage,
	sitemapCoverage,
} from "./site-wide";

const ORIGIN = "https://plumber.example";
const url = (path: string) => `${ORIGIN}${path}`;

const ARTICLE = Array.from(
	{ length: 40 },
	(_, i) => `Paragraph ${i} explains how we clear drains with cameras and jetting.`,
).join(" ");

function text(body: string) {
	const tokens = words(body);
	return {
		textHash: createHash("sha256").update(tokens.join(" ")).digest("hex"),
		textSignature: minHash(shingles(tokens), TEXT_SIGNATURE_SIZE),
	};
}

function page(path: string, overrides: Partial<SiteWidePage> = {}): SiteWidePage {
	return {
		url: url(path),
		finalUrl: url(path),
		httpStatus: 200,
		homepage: path === "/",
		inSitemap: true,
		canonicalUrl: null,
		indexable: true,
		links: [url("/")],
		placeTerms: null,
		placeSignature: null,
		...text(Array.from({ length: 60 }, (_, i) => `${path} sentence ${i}`).join(" ")),
		...overrides,
	};
}

const input = (pages: SiteWidePage[], overrides: Partial<SiteWideInput> = {}): SiteWideInput => ({
	pages,
	cutShort: false,
	sitemapUnfetched: 0,
	...overrides,
});

describe("duplicateContent", () => {
	it("fails on exact copies and names each group of copies", () => {
		const copy = text(`/services/drains ${ARTICLE} /services/drains`);
		const result = duplicateContent(
			input([
				page("/"),
				page("/services/drains", copy),
				page("/print/drains", copy),
				page("/about", text("About us. ".repeat(60))),
			]),
		);

		expect(result.status).toBe("fail");
		expect(result.evidence.duplicates).toEqual([
			{ kind: "exact", similarity: 1, pages: [url("/print/drains"), url("/services/drains")] },
		]);
		expect(result.evidence.pages).toEqual([url("/print/drains"), url("/services/drains")]);
	});

	it("warns on near copies, saying how much text they share at least", () => {
		const cary = text(`Drain cleaning in Cary. ${ARTICLE}`);
		const apex = text(`Drain cleaning in Apex. ${ARTICLE}`);
		const result = duplicateContent(
			input([
				page("/"),
				page("/areas/cary", cary),
				page("/areas/apex", apex),
				page("/about", text("About us. ".repeat(60))),
			]),
		);

		expect(result.status).toBe("warn");
		const [group] = result.evidence.duplicates ?? [];
		expect(group).toMatchObject({ kind: "near", pages: [url("/areas/apex"), url("/areas/cary")] });
		expect(group?.similarity).toBeGreaterThanOrEqual(0.9);
		expect(result.evidence.text).toMatch(/at least 9\d% the same/);
	});

	it("leaves out pages already pointed at a canonical, marked noindex, or redirected to a page already counted", () => {
		const copy = text(`/services/drains ${ARTICLE} /services/drains`);
		const result = duplicateContent(
			input([
				page("/"),
				page("/services/drains", copy),
				page("/print/drains", { ...copy, canonicalUrl: url("/services/drains") }),
				page("/old/drains", { ...copy, finalUrl: url("/services/drains") }),
				page("/draft/drains", { ...copy, indexable: false }),
			]),
		);

		expect(result.status).toBe("pass");
	});

	it("isn't checked when fewer than two pages have text to compare", () => {
		expect(duplicateContent(input([page("/"), page("/thanks", { textHash: null, textSignature: null })])).status).toBe(
			"not_checked",
		);
	});
});

describe("internalLinks", () => {
	const home = page("/", { links: [url("/services"), url("/old")] });

	it("fails when sitemap pages no crawled page links to are more than a tenth of them", () => {
		const result = internalLinks(
			input([home, page("/services"), page("/lonely"), page("/new", { finalUrl: url("/old") })]),
		);

		expect(result.status).toBe("fail");
		expect(result.evidence.pages).toEqual([url("/lonely")]);
		expect(result.evidence.issues?.[0]).toMatchObject({ page: url("/lonely") });
	});

	it("only warns about orphans when the crawl stopped before reaching every page", () => {
		const result = internalLinks(input([home, page("/services"), page("/lonely")], { cutShort: true }));

		expect(result.status).toBe("warn");
		expect(result.evidence.text).toMatch(/pages it didn't fetch/);
	});

	it("fails when the homepage has no crawlable links", () => {
		const result = internalLinks(input([page("/", { links: [] }), page("/services", { inSitemap: false })]));

		expect(result.status).toBe("fail");
		expect(result.evidence.text).toMatch(/homepage has no `<a href>` links/);
	});

	it("passes when every sitemap page has a link from another page", () => {
		const result = internalLinks(input([home, page("/services"), page("/old")]));
		expect(result.status).toBe("pass");
	});
});

describe("sitemapCoverage", () => {
	it("names sitemap URLs that redirect, fail, are noindex or name another canonical", () => {
		const result = sitemapCoverage(
			input(
				[
					page("/"),
					page("/old", { finalUrl: url("/services") }),
					page("/gone", { httpStatus: 404, indexable: null, links: null }),
					page("/draft", { indexable: false }),
					page("/print", { canonicalUrl: url("/services") }),
					page("/services"),
					page("/unlisted", { inSitemap: false, indexable: false }),
				],
				{ sitemapUnfetched: 3 },
			),
		);

		expect(result.status).toBe("fail");
		expect(result.evidence.issues).toEqual([
			{ page: url("/old"), issue: `Redirects to ${url("/services")}` },
			{ page: url("/gone"), issue: "Returns HTTP 404" },
			{ page: url("/draft"), issue: "Is marked noindex" },
			{ page: url("/print"), issue: `Names ${url("/services")} as its canonical` },
		]);
		expect(result.evidence.text).toMatch(/3 other sitemap URLs weren't fetched/);
	});

	it("isn't checked when the crawl fetched nothing a sitemap lists", () => {
		expect(sitemapCoverage(input([page("/", { inSitemap: false })])).status).toBe("not_checked");
	});
});

describe("assignTemplates", () => {
	it("puts pages built alike under the template of the one with the shortest path, and leaves loners out", () => {
		const service = Array.from({ length: 32 }, (_, i) => i);
		const area = Array.from({ length: 32 }, (_, i) => 100 + i);
		const templates = assignTemplates([
			{ id: "heaters", url: url("/services/water-heaters"), layoutSignature: service },
			{ id: "drains", url: url("/services/drains"), layoutSignature: [...service.slice(0, 30), 7, 8] },
			{ id: "cary", url: url("/areas/cary"), layoutSignature: area },
			{ id: "home", url: url("/"), layoutSignature: [...area.slice(0, 10), ...service.slice(10)] },
			{ id: "thin", url: url("/thanks"), layoutSignature: null },
		]);

		expect(Object.fromEntries(templates)).toEqual({
			drains: url("/services/drains"),
			heaters: url("/services/drains"),
		});
	});
});
