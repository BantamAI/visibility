import { describe, expect, it } from "vitest";
import { crawlUrl, deferReason, isNonHtmlPath, pathKey } from "./crawl-scope";

const ORIGIN = "https://www.raleighplumbing.example";

describe("which URLs a full crawl follows", () => {
	it("keeps same-site pages, without a fragment or tracking parameters", () => {
		expect(crawlUrl("/drain-cleaning?utm_source=chatgpt.com&page=2#pricing", ORIGIN)).toBe(
			`${ORIGIN}/drain-cleaning?page=2`,
		);
		expect(crawlUrl(`${ORIGIN}/water-heaters`, ORIGIN)).toBe(`${ORIGIN}/water-heaters`);
	});

	it("leaves other sites, other hosts of the same site and non-web links alone", () => {
		expect(crawlUrl("https://yelp.example/biz/raleigh-plumbing", ORIGIN)).toBeUndefined();
		expect(crawlUrl("https://raleighplumbing.example/about", ORIGIN)).toBeUndefined();
		expect(crawlUrl("http://www.raleighplumbing.example/about", ORIGIN)).toBeUndefined();
		expect(crawlUrl("mailto:office@raleighplumbing.example", ORIGIN)).toBeUndefined();
		expect(crawlUrl("tel:+19195550100", ORIGIN)).toBeUndefined();
	});

	it("never fetches files the address says aren't pages", () => {
		expect(isNonHtmlPath(`${ORIGIN}/brochure.pdf`)).toBe(true);
		expect(isNonHtmlPath(`${ORIGIN}/images/van.JPG`)).toBe(true);
		expect(isNonHtmlPath(`${ORIGIN}/services/drain-cleaning`)).toBe(false);
		expect(isNonHtmlPath(`${ORIGIN}/blog/pdf-guide`)).toBe(false);
	});
});

describe("which pages a full crawl leaves for last", () => {
	const known = new Set([`${ORIGIN}/services/drain-cleaning`, `${ORIGIN}/about`].map(pathKey));

	it("defers legal and careers pages as boilerplate", () => {
		expect(deferReason(`${ORIGIN}/privacy-policy`, known)).toBe("boilerplate");
		expect(deferReason(`${ORIGIN}/careers/apprentice-plumber`, known)).toBe("boilerplate");
		expect(deferReason(`${ORIGIN}/terms`, known)).toBe("boilerplate");
	});

	it("defers translations: a known non-English locale, or a locale-shaped prefix on a page the crawl knows", () => {
		expect(deferReason(`${ORIGIN}/es/servicios`, known)).toBe("translation");
		expect(deferReason(`${ORIGIN}/en-gb/about`, known)).toBe("translation");
	});

	it("crawls service pages, and short segments that aren't translations, in their turn", () => {
		expect(deferReason(`${ORIGIN}/services/drain-cleaning`, known)).toBeUndefined();
		expect(deferReason(`${ORIGIN}/ac/repair`, known)).toBeUndefined();
		expect(deferReason(`${ORIGIN}/`, known)).toBeUndefined();
	});
});
