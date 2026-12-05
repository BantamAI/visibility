import type { CheckStatus } from "@workspace/site-audit";
import { describe, expect, it } from "vitest";
import { type CatalogCheck, type CheckScope, type CheckTier, type FixEffort, TIER_WEIGHT } from "./catalog";
import { type FixInput, rankFixes } from "./fixes";
import type { Scorecard } from "./score";
import type { CheckSource } from "./sources";

const SOURCE: CheckSource = {
	title: "Google: technical requirements",
	url: "https://developers.google.com/search/docs/essentials/technical",
	publisher: "google",
	verified: "2026-12-02",
};

function entry(
	id: string,
	tier: CheckTier,
	effort: FixEffort,
	options: { scope?: CheckScope; flows?: CatalogCheck["flows"]; parked?: string } = {},
): CatalogCheck {
	return {
		id,
		title: id,
		tier,
		weight: options.parked ? 0 : TIER_WEIGHT[tier],
		scope: options.scope ?? "page",
		flows: options.flows ?? ["quick", "full"],
		fix: `Fix ${id}.`,
		effort,
		sources: [SOURCE],
		...(options.parked && { parked: options.parked }),
	};
}

const scorecard: Scorecard = {
	version: 1,
	checks: [
		entry("indexable", "G1", "S"),
		entry("helpful", "G1", "L"),
		entry("viewport", "G2", "S"),
		entry("headings", "G2", "M"),
		entry("sitemap", "G2", "S", { scope: "site" }),
		entry("ai-crawlers", "E", "S", { scope: "site" }),
		entry("llms-txt", "O", "S", { scope: "site" }),
		entry("service-pages", "I", "S", { scope: "site", parked: "Needs better sources." }),
		entry("gsc-indexed", "G1", "S", { flows: ["full"] }),
	],
};

const ORIGIN = "https://plumber.example";
const url = (path: string) => `${ORIGIN}${path}`;
const PAGES: FixInput["pages"] = [
	{ id: "home", url: url("/"), priority: ["homepage"] },
	{ id: "drains", url: url("/services/drain-cleaning"), priority: ["cited"] },
	{ id: "heaters", url: url("/services/water-heaters"), priority: [] },
	{ id: "repipe", url: url("/services/repiping"), priority: [] },
	{ id: "about", url: url("/about"), priority: [] },
];

type Result = FixInput["results"][number];
const on = (pageId: string, checkId: string, status: CheckStatus): Result => ({ checkId, pageId, status });
const site = (checkId: string, status: CheckStatus, pages?: string[]): Result => ({
	checkId,
	pageId: null,
	status,
	evidence: { pages },
});
const everyPage = (checkId: string, status: CheckStatus) => PAGES.map((page) => on(page.id, checkId, status));

const rank = (results: Result[], overrides: Partial<FixInput> = {}) =>
	rankFixes({ flow: "quick", blocked: false, pages: PAGES, results, ...overrides }, scorecard);

describe("rankFixes", () => {
	it("ranks fixes by weight × share of pages affected ÷ effort", () => {
		const fixes = rank([
			...everyPage("helpful", "fail"),
			...everyPage("viewport", "fail"),
			on("home", "headings", "fail"),
			on("about", "headings", "pass"),
		]);

		expect(fixes.map((fix) => [fix.checkId, fix.rank])).toEqual([
			["viewport", 2],
			["helpful", 0.75],
			["headings", (2 * (2 / 3)) / 2],
		]);
	});

	it("counts priority pages double and warnings half", () => {
		const fixes = rank([
			on("home", "indexable", "fail"),
			on("about", "indexable", "pass"),
			on("home", "viewport", "pass"),
			on("about", "viewport", "warn"),
		]);

		const share = Object.fromEntries(fixes.map((fix) => [fix.checkId, fix.affectedShare]));
		expect(share).toEqual({ indexable: 2 / 3, viewport: 0.5 / 3 });
	});

	it("leaves passing and unchecked results out, even when the site blocked the audit", () => {
		const fixes = rank(
			[...everyPage("indexable", "pass"), site("sitemap", "not_checked"), site("ai-crawlers", "info")],
			{ blocked: true },
		);
		expect(fixes).toEqual([]);
	});

	it("groups a fix's pages by template and lists its pages and sources", () => {
		const [fix] = rank([
			on("home", "viewport", "pass"),
			on("drains", "viewport", "fail"),
			on("heaters", "viewport", "warn"),
			on("repipe", "viewport", "fail"),
			on("about", "viewport", "fail"),
		]);

		expect(fix).toMatchObject({ checkId: "viewport", status: "fail", fix: "Fix viewport.", sources: [SOURCE] });
		expect(fix?.templates).toEqual([
			{
				pattern: "/services/*",
				pages: [
					{ url: url("/services/drain-cleaning"), status: "fail", priority: ["cited"] },
					{ url: url("/services/repiping"), status: "fail", priority: [] },
					{ url: url("/services/water-heaters"), status: "warn", priority: [] },
				],
			},
			{ pattern: "/about", pages: [{ url: url("/about"), status: "fail", priority: [] }] },
		]);
	});

	it("groups pages that share a layout, even under different directories", () => {
		const pages: FixInput["pages"] = [
			...PAGES.map((page) =>
				page.id === "drains" || page.id === "heaters"
					? { ...page, templateUrl: url("/services/drain-cleaning") }
					: page,
			),
			{ id: "cary", url: url("/cary/drain-cleaning"), priority: [], templateUrl: url("/services/drain-cleaning") },
		];
		const [fix] = rank(
			[
				on("drains", "viewport", "fail"),
				on("heaters", "viewport", "fail"),
				on("repipe", "viewport", "fail"),
				on("cary", "viewport", "fail"),
			],
			{ pages },
		);

		expect(fix?.templates).toEqual([
			{
				pattern: "/services/drain-cleaning",
				layoutOf: url("/services/drain-cleaning"),
				pages: [
					{ url: url("/services/drain-cleaning"), status: "fail", priority: ["cited"] },
					{ url: url("/cary/drain-cleaning"), status: "fail", priority: [] },
					{ url: url("/services/water-heaters"), status: "fail", priority: [] },
				],
			},
			{ pattern: "/services/repiping", pages: [{ url: url("/services/repiping"), status: "fail", priority: [] }] },
		]);
	});

	it("measures a site-wide result by the pages it names, or the whole site when it names none", () => {
		const fixes = rank([site("sitemap", "fail", [url("/about")]), site("ai-crawlers", "fail")]);

		expect(fixes.map((fix) => [fix.checkId, fix.affectedShare])).toEqual([
			["ai-crawlers", 1],
			["sitemap", 1 / 7],
		]);
		expect(fixes.find((fix) => fix.checkId === "ai-crawlers")?.templates).toEqual([]);
		expect(fixes.find((fix) => fix.checkId === "sitemap")?.templates).toEqual([
			{ pattern: "/about", pages: [{ url: url("/about"), status: "fail", priority: [] }] },
		]);
	});

	it("lists optional and parked checks after every scored fix, labelled optional", () => {
		const fixes = rank([
			site("llms-txt", "fail"),
			site("service-pages", "fail"),
			on("home", "headings", "pass"),
			on("about", "headings", "warn"),
		]);

		expect(fixes.map((fix) => [fix.checkId, fix.optional, fix.rank])).toEqual([
			["headings", false, (2 * (0.5 / 3)) / 2],
			["service-pages", true, 0],
			["llms-txt", true, 0],
		]);
	});

	it("marks the fixes that hold the score at the cap", () => {
		const fixes = rank([
			on("home", "indexable", "fail"),
			...PAGES.slice(1).map((page) => on(page.id, "indexable", "pass")),
			...everyPage("viewport", "fail"),
		]);
		expect(fixes.map((fix) => [fix.checkId, fix.capsScore])).toEqual([
			["viewport", false],
			["indexable", true],
		]);
	});

	it("ignores checks outside the audit's flow and results the catalog doesn't know", () => {
		const fixes = rank([...everyPage("gsc-indexed", "fail"), site("retired-check", "fail")]);
		expect(fixes).toEqual([]);
		expect(rank(everyPage("gsc-indexed", "fail"), { flow: "full" }).map((fix) => fix.checkId)).toEqual(["gsc-indexed"]);
	});
});
