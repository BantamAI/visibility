import { describe, expect, it, vi } from "vitest";
import type { SiteAuditDoorwayCluster } from "../../schema";
import { measureDoorwayAgreement, type SavedDoorwayRun } from "./agreement";
import { doorwayRisk } from "./audit";
import { doorwayClusters, samplePages } from "./clusters";
import type { DoorwayEvalSet } from "./eval-set";
import { cityPageHtml, cityPath, clusterPage, crawled, ORIGIN, ownPageHtml } from "./fixtures";
import type { DoorwayJudgeCall, DoorwayJudgeOutput } from "./judge";
import { judgeCluster } from "./judge";
import { PLACE_MARK, readCluster } from "./reader";

const CITIES = ["Cary", "Apex", "Holly Springs", "Garner", "Fuquay Varina"];

const LOCAL =
	"Most Garner homes were built before 1970 with galvanized supply lines, so we replace a lot of corroded pipe in the Vandora Springs area.";

const usage = { inputTokens: 1000, outputTokens: 200, cacheWriteTokens: 0, cacheReadTokens: 0 };

function judgeReturning(output: DoorwayJudgeOutput | null, stopReason: string | null = "end_turn") {
	return vi.fn<DoorwayJudgeCall>(async () => ({ output, usage, stopReason }));
}

const verdicts = (count: number, specific: (index: number) => boolean = () => false) =>
	Array.from({ length: count }, (_, index) => ({
		page: index + 1,
		place: CITIES[index] ?? null,
		reason: specific(index) ? "Names local pipe problems." : "Only the city name changes.",
		areaSpecific: specific(index),
		quote: specific(index) ? LOCAL : null,
	}));

describe("doorwayClusters", () => {
	it("groups city pages that are one template with the city swapped", () => {
		const pages = CITIES.map((city) => crawled(cityPath(city), cityPageHtml(city)));
		const [cluster, ...rest] = doorwayClusters(pages);

		expect(rest).toEqual([]);
		expect(cluster?.pages).toHaveLength(5);
		expect(cluster?.ownTerms[`${ORIGIN}/areas/holly-springs`]).toEqual(expect.arrayContaining(["holly", "springs"]));
	});

	it("leaves out pages with their own text, and groups too small to be a pattern", () => {
		const pages = [
			crawled("/blog/frozen-pipes", ownPageHtml("Frozen pipes", 1)),
			crawled("/blog/sump-pumps", ownPageHtml("Sump pumps", 2)),
			crawled("/blog/water-heaters", ownPageHtml("Water heaters", 3)),
			...CITIES.slice(0, 2).map((city) => crawled(cityPath(city), cityPageHtml(city))),
		];

		expect(doorwayClusters(pages)).toEqual([]);
	});

	it("leaves copies that name nothing of their own to duplicate-content", () => {
		const body = cityPageHtml("Cary");
		const pages = ["/a", "/b", "/c"].map((path) => crawled(path, body.replace("<title>", `<title>${path} `)));

		expect(doorwayClusters(pages.map((page) => ({ ...page, placeTerms: ["plumber", "cary"] })))).toEqual([]);
	});

	it("doesn't compare pages that name another canonical or can't be indexed", () => {
		const pages = CITIES.slice(0, 3).map((city) => crawled(cityPath(city), cityPageHtml(city)));
		const [first, second, third] = pages;

		expect(
			doorwayClusters([first, { ...second, indexable: false }, third].flatMap((page) => (page ? [page] : []))),
		).toEqual([]);
	});
});

describe("samplePages", () => {
	it("spreads the pages it reads across the group, first and last included", () => {
		const pages = Array.from({ length: 11 }, (_, index) => `${ORIGIN}/areas/${index}`);

		expect(samplePages(pages, 3)).toEqual([`${ORIGIN}/areas/0`, `${ORIGIN}/areas/5`, `${ORIGIN}/areas/10`]);
		expect(samplePages(pages.slice(0, 2), 6)).toHaveLength(2);
	});
});

describe("readCluster", () => {
	it("shows the template once with the place masked, and each page's own lines as written", () => {
		const reading = readCluster([
			clusterPage(cityPath("Cary"), cityPageHtml("Cary")),
			clusterPage(cityPath("Apex"), cityPageHtml("Apex")),
			clusterPage(cityPath("Garner"), cityPageHtml("Garner", [LOCAL])),
		]);

		expect(reading.shared).toContain(`# Plumber in ${PLACE_MARK}, NC`);
		expect(reading.shared.filter((line) => line.includes("Holly Springs"))).toHaveLength(1);
		expect(reading.pages.map((page) => page.own)).toEqual([[], [], [LOCAL]]);
		expect(reading.pages[2]?.h1).toBe("Plumber in Garner, NC");
		expect(reading.sharedShare).toBe(1);
	});

	it("reports how little is shared between pages with their own text", () => {
		const reading = readCluster([
			clusterPage("/blog/a", ownPageHtml("Frozen pipes", 1)),
			clusterPage("/blog/b", ownPageHtml("Sump pumps", 2)),
			clusterPage("/blog/c", ownPageHtml("Water heaters", 3)),
		]);

		expect(reading.sharedShare).toBeLessThan(0.5);
	});
});

describe("judgeCluster", () => {
	const reading = () =>
		readCluster([
			clusterPage(cityPath("Cary"), cityPageHtml("Cary")),
			clusterPage(cityPath("Apex"), cityPageHtml("Apex")),
			clusterPage(cityPath("Garner"), cityPageHtml("Garner", [LOCAL])),
		]);

	it("keeps only quotes that are in the page's own lines", async () => {
		const pages = verdicts(3, (index) => index > 0);
		const call = judgeReturning({ reason: "City pages.", areaPages: true, pages });

		const judgement = await judgeCluster(call, reading());

		expect(judgement.pages.map((page) => [page.areaSpecific, page.quote])).toEqual([
			[false, null],
			[true, null],
			[true, LOCAL],
		]);
		expect(judgement.costUsd).toBeGreaterThan(0);
	});

	it("counts no page as area-specific when the pages aren't for different places", async () => {
		const call = judgeReturning({ reason: "Service pages.", areaPages: false, pages: verdicts(3, () => true) });

		const judgement = await judgeCluster(call, reading());

		expect(judgement.pages.every((page) => !page.areaSpecific)).toBe(true);
	});

	it("fails with its cost when the model refuses, is cut off, or skips most pages", async () => {
		await expect(judgeCluster(judgeReturning(null, "refusal"), reading())).rejects.toMatchObject({
			name: "DoorwayJudgeError",
			costUsd: expect.any(Number),
		});
		await expect(judgeCluster(judgeReturning(null, "max_tokens"), reading())).rejects.toThrow("cut off");
		await expect(
			judgeCluster(judgeReturning({ reason: "", areaPages: true, pages: verdicts(1) }), reading()),
		).rejects.toThrow("too few");
	});
});

describe("doorwayRisk", () => {
	const site = (pages: Record<string, string>) => ({
		input: {
			pages: Object.entries(pages).map(([path, body]) => crawled(path, body)),
			cutShort: false,
			sitemapUnfetched: 0,
		},
		fetchPage: vi.fn(async (url: string) => {
			const path = new URL(url).pathname;
			return pages[path] ? clusterPage(path, pages[path] as string) : null;
		}),
		recordSpend: vi.fn(async () => {}),
		signal: new AbortController().signal,
	});
	const cityPages = (own: Record<string, string[]> = {}) =>
		Object.fromEntries(CITIES.map((city) => [cityPath(city), cityPageHtml(city, own[city])]));

	it("fails when most pages read add nothing for their place, naming the group, its share and an example pair", async () => {
		const audit = site(cityPages());
		const call = judgeReturning({ reason: "City pages.", areaPages: true, pages: verdicts(5) });

		const result = await doorwayRisk({ ...audit, call });

		const [cluster] = result.evidence.doorways as SiteAuditDoorwayCluster[];
		expect(result.status).toBe("fail");
		expect(cluster?.pages).toHaveLength(5);
		expect(cluster?.sharedShare).toBe(1);
		expect(cluster?.examplePair).toHaveLength(2);
		expect(result.evidence.text).toContain("5 pages share about 100% of their text");
		expect(result.fix).toMatch(/doorway abuse[\s\S]*scaled content abuse/);
		expect(audit.recordSpend).toHaveBeenCalledWith({ model: "claude-sonnet-5-5", costUsd: expect.any(Number) });
	});

	it("warns when only some pages add nothing, and passes when each says something of its own", async () => {
		const some = judgeReturning({ reason: "", areaPages: true, pages: verdicts(5, (index) => index < 3) });
		const all = judgeReturning({ reason: "", areaPages: true, pages: verdicts(5, () => true) });

		expect((await doorwayRisk({ ...site(cityPages()), call: some })).status).toBe("warn");
		expect((await doorwayRisk({ ...site(cityPages()), call: all })).status).toBe("pass");
	});

	it("passes without calling the judge when no pages look alike", async () => {
		const call = judgeReturning(null);
		const pages = Object.fromEntries(
			["a", "b", "c"].map((slug, index) => [`/blog/${slug}`, ownPageHtml(`Topic ${slug}`, index + 1)]),
		);

		const result = await doorwayRisk({ ...site(pages), call });

		expect(result.status).toBe("pass");
		expect(call).not.toHaveBeenCalled();
	});

	it("leaves the check unchecked without a judge, or when the pages can't be fetched again", async () => {
		const noJudge = await doorwayRisk({ ...site(cityPages()), call: null });
		const audit = site(cityPages());
		audit.fetchPage.mockResolvedValue(null);
		const unfetched = await doorwayRisk({ ...audit, call: judgeReturning(null) });

		expect(noJudge.status).toBe("not_checked");
		expect(unfetched.status).toBe("not_checked");
		expect(unfetched.evidence.text).toContain("couldn't be judged");
	});
});

describe("measureDoorwayAgreement", () => {
	const label = (areaPages: boolean, specific: boolean[]) => ({
		labeller: "test",
		labelledAt: "2026-12-05",
		areaPages,
		note: "n",
		pages: specific.map((areaSpecific) => ({ areaSpecific, note: "n" })),
	});
	const set: DoorwayEvalSet = {
		clusters: [
			{
				id: "doorway",
				trade: "plumbing",
				capturedAt: "2026-12-05",
				clusterSize: 3,
				label: label(true, [false, false, false]),
			},
			{
				id: "fine",
				trade: "plumbing",
				capturedAt: "2026-12-05",
				clusterSize: 3,
				label: label(true, [true, true, true]),
			},
			{
				id: "services",
				trade: "plumbing",
				capturedAt: "2026-12-05",
				clusterSize: 3,
				label: label(false, [false, false, false]),
			},
		],
	};
	const run = (outcomes: SavedDoorwayRun["outcomes"]): SavedDoorwayRun => ({
		ranAt: "2026-12-05T00:00",
		costUsd: 0,
		outcomes,
		details: {},
	});

	it("counts a warning or failure worse than the label as a false positive", () => {
		const report = measureDoorwayAgreement(
			set,
			run({ doorway: "doorway", fine: "partial", services: "not-area-pages" }),
		);

		expect(report.negatives).toBe(2);
		expect(report.falsePositives.map((pair) => pair.clusterId)).toEqual(["fine"]);
		expect(report.falsePositiveRate).toBe(0.5);
		expect(report.meetsBar).toBe(false);
	});

	it("meets the bar with no false positives, even when it misses a doorway", () => {
		const report = measureDoorwayAgreement(
			set,
			run({ doorway: "partial", fine: "area-specific", services: "not-area-pages" }),
		);

		expect(report.missed.map((pair) => pair.clusterId)).toEqual(["doorway"]);
		expect(report.meetsBar).toBe(true);
	});

	it("misses the bar when a labelled cluster has no verdict", () => {
		const report = measureDoorwayAgreement(set, run({ doorway: "doorway", fine: "area-specific" }));

		expect(report.missing).toEqual(["services"]);
		expect(report.meetsBar).toBe(false);
	});
});
