import { gzipSync } from "node:zlib";
import { type Fetched, parseRobots } from "@workspace/site-audit";
import { describe, expect, it } from "vitest";
import { walkSitemaps } from "./sitemaps";

const ORIGIN = "https://www.raleighplumbing.example";

const urlset = (paths: string[]) =>
	`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((path) => `<url><loc>${ORIGIN}${path}</loc></url>`).join("")}</urlset>`;
const index = (paths: string[]) =>
	`<?xml version="1.0"?><sitemapindex>${paths.map((path) => `<sitemap><loc>${ORIGIN}${path}</loc><lastmod>2026-11-01</lastmod></sitemap>`).join("")}</sitemapindex>`;

function fakeFetcher(files: Record<string, string | Buffer>, options: { budget?: number } = {}) {
	const requested: string[] = [];
	return {
		requested,
		get: async (url: string): Promise<Fetched> => {
			if (options.budget !== undefined && requested.length >= options.budget) {
				return { kind: "skipped", requestedUrl: url, reason: "budget" };
			}
			requested.push(url);
			const file = files[new URL(url).pathname];
			const bytes = typeof file === "string" ? Buffer.from(file) : (file ?? Buffer.from("Not found"));
			return {
				kind: "response",
				requestedUrl: url,
				url,
				hops: [],
				status: file === undefined ? 404 : 200,
				headers: { "content-type": "application/xml" },
				bytes,
				body: bytes.toString("utf8"),
			} as Fetched;
		},
	};
}

const robots = (sitemaps: string[]) =>
	parseRobots(
		`${ORIGIN}/robots.txt`,
		`User-agent: *\nAllow: /\n${sitemaps.map((url) => `Sitemap: ${url}`).join("\n")}\n`,
	);

describe("walking a site's sitemaps for a full crawl", () => {
	it("reads every child of a sitemap index, not just the freshest", async () => {
		const fetcher = fakeFetcher({
			"/sitemap_index.xml": index(["/page-sitemap.xml", "/post-sitemap.xml.gz"]),
			"/page-sitemap.xml": urlset(["/", "/drain-cleaning"]),
			"/post-sitemap.xml.gz": gzipSync(urlset(["/blog/frozen-pipes", "/drain-cleaning"])),
		});
		const walk = await walkSitemaps(fetcher, robots([`${ORIGIN}/sitemap_index.xml`]), ORIGIN, 100);
		expect(walk.urls).toEqual([`${ORIGIN}/`, `${ORIGIN}/drain-cleaning`, `${ORIGIN}/blog/frozen-pipes`]);
		expect(walk.sitemapsRead).toBe(3);
	});

	it("reads every sitemap robots.txt declares, on the site's scheme", async () => {
		const fetcher = fakeFetcher({
			"/services.xml": urlset(["/water-heaters"]),
			"/areas.xml": urlset(["/areas/cary"]),
		});
		const walk = await walkSitemaps(
			fetcher,
			robots(["http://www.raleighplumbing.example/services.xml", `${ORIGIN}/areas.xml`]),
			ORIGIN,
			100,
		);
		expect(walk.urls).toEqual([`${ORIGIN}/water-heaters`, `${ORIGIN}/areas/cary`]);
		expect(fetcher.requested).toEqual([`${ORIGIN}/services.xml`, `${ORIGIN}/areas.xml`]);
	});

	it("falls back to /sitemap.xml when robots.txt declares none", async () => {
		const fetcher = fakeFetcher({ "/sitemap.xml": urlset(["/about"]) });
		expect((await walkSitemaps(fetcher, undefined, ORIGIN, 100)).urls).toEqual([`${ORIGIN}/about`]);
	});

	it("stops at the URL cap, and when the audit's budget runs out", async () => {
		const files = {
			"/sitemap.xml": index(["/a.xml", "/b.xml"]),
			"/a.xml": urlset(["/one", "/two", "/three"]),
			"/b.xml": urlset(["/four"]),
		};
		expect((await walkSitemaps(fakeFetcher(files), undefined, ORIGIN, 2)).urls).toHaveLength(2);
		const walk = await walkSitemaps(fakeFetcher(files, { budget: 2 }), undefined, ORIGIN, 100);
		expect(walk.urls).toEqual([`${ORIGIN}/one`, `${ORIGIN}/two`, `${ORIGIN}/three`]);
	});

	it("skips a sitemap that's missing or broken and reads the rest", async () => {
		const fetcher = fakeFetcher({
			"/sitemap.xml": index(["/gone.xml", "/broken.xml.gz", "/ok.xml"]),
			"/broken.xml.gz": Buffer.from([0x1f, 0x8b, 0x00, 0x01]),
			"/ok.xml": urlset(["/contact"]),
		});
		expect((await walkSitemaps(fetcher, undefined, ORIGIN, 100)).urls).toEqual([`${ORIGIN}/contact`]);
	});
});
