import { describe, expect, it } from "vitest";
import { citedPages, citedPriorityPages, QUICK_CITED_PAGES } from "./quick";

const ORIGIN = "https://www.raleighplumbing.example";
const HOSTS = ["raleighplumbing.example", "www.raleighplumbing.example"];

describe("cited pages for a quick audit", () => {
	it("moves cited URLs on any of the site's hosts to the audited origin, most cited first", () => {
		expect(
			citedPages(
				[
					{ url: "http://raleighplumbing.example/drain-cleaning", citations: 4 },
					{ url: "https://www.raleighplumbing.example/water-heaters", citations: 9 },
				],
				ORIGIN,
				HOSTS,
			),
		).toEqual([`${ORIGIN}/water-heaters`, `${ORIGIN}/drain-cleaning`]);
	});

	it("counts URLs that differ by tracking parameters, a fragment or a trailing slash as one page", () => {
		expect(
			citedPages(
				[
					{ url: `${ORIGIN}/drain-cleaning?utm_source=chatgpt.com`, citations: 2 },
					{ url: `${ORIGIN}/drain-cleaning/#pricing`, citations: 2 },
					{ url: `${ORIGIN}/water-heaters`, citations: 3 },
					{ url: `${ORIGIN}/blog?page=2&utm_medium=ai`, citations: 1 },
				],
				ORIGIN,
				HOSTS,
			),
		).toEqual([`${ORIGIN}/drain-cleaning`, `${ORIGIN}/water-heaters`, `${ORIGIN}/blog?page=2`]);
	});

	it("leaves out other sites, the homepage and URLs that don't parse", () => {
		expect(
			citedPages(
				[
					{ url: "https://yelp.example/biz/raleigh-plumbing", citations: 20 },
					{ url: `${ORIGIN}/`, citations: 10 },
					{ url: "https://raleighplumbing.example/?utm_source=openai", citations: 5 },
					{ url: "mailto:office@raleighplumbing.example", citations: 3 },
					{ url: "http://[not a url", citations: 3 },
				],
				ORIGIN,
				HOSTS,
			),
		).toEqual([]);
	});

	it(`audits at most ${QUICK_CITED_PAGES} cited pages`, () => {
		const cited = Array.from({ length: 8 }, (_, index) => ({ url: `${ORIGIN}/page-${index}`, citations: 8 - index }));
		expect(citedPages(cited, ORIGIN, HOSTS)).toEqual(
			Array.from({ length: QUICK_CITED_PAGES }, (_, index) => `${ORIGIN}/page-${index}`),
		);
	});

	it("offers the sampler the pages on the www twin too, without counting them twice", () => {
		expect(
			citedPriorityPages([{ url: "https://raleighplumbing.example/drain-cleaning", citations: 1 }], ORIGIN, HOSTS),
		).toEqual({
			urls: [`${ORIGIN}/drain-cleaning`, "https://raleighplumbing.example/drain-cleaning"],
			count: 1,
		});
	});
});
