import type { CheckStatus } from "@workspace/site-audit";
import { describe, expect, it } from "vitest";
import { type CatalogCheck, CHECK_CATALOG, type CheckScope, type CheckTier, isScored, TIER_WEIGHT } from "./catalog";
import { type AuditedPage, type Scorecard, type ScoreInput, type StoredResult, scoreAudit } from "./score";

function entry(id: string, tier: CheckTier, scope: CheckScope, flows: CatalogCheck["flows"] = ["quick", "full"]) {
	return {
		id,
		title: id,
		tier,
		weight: TIER_WEIGHT[tier],
		scope,
		flows,
		fix: "Fix it.",
		effort: "S",
		sources: [],
	} satisfies CatalogCheck;
}

const scorecard: Scorecard = {
	version: 1,
	checks: [
		entry("indexable", "G1", "page"),
		entry("sitemap", "G2", "site"),
		entry("ai-crawlers", "E", "site"),
		entry("pricing", "I", "site"),
		entry("llms-txt", "O", "site"),
		entry("search-console", "G2", "site", ["full"]),
	],
};

const HOME: AuditedPage = { id: "home", priority: ["homepage"] };
const page = (id: string, ...priority: AuditedPage["priority"]): AuditedPage => ({ id, priority });
const site = (checkId: string, status: CheckStatus): StoredResult => ({ checkId, pageId: null, status });
const on = (pageId: string, checkId: string, status: CheckStatus): StoredResult => ({ checkId, pageId, status });

function audit(results: StoredResult[], overrides: Partial<ScoreInput> = {}): ScoreInput {
	return { flow: "quick", blocked: false, pages: [HOME], results, ...overrides };
}

const healthy = [
	on("home", "indexable", "pass"),
	site("sitemap", "pass"),
	site("ai-crawlers", "pass"),
	site("pricing", "pass"),
];

describe("scoreAudit", () => {
	it("weights checks by tier and counts a warning half", () => {
		const result = scoreAudit(
			audit([
				on("home", "indexable", "pass"),
				site("sitemap", "warn"),
				site("ai-crawlers", "fail"),
				site("pricing", "pass"),
			]),
			scorecard,
		);
		expect(result.score).toBe(Math.round((100 * (3 + 1 + 0 + 1)) / 7));
		expect(result.tiers).toEqual({
			G1: { earned: 3, checked: 3, total: 3 },
			G2: { earned: 1, checked: 2, total: 2 },
			E: { earned: 0, checked: 1, total: 1 },
			I: { earned: 1, checked: 1, total: 1 },
		});
		expect(result.cap).toBeNull();
	});

	it("scores a page-level check by the share of pages passing, priority pages counting double", () => {
		const pages = [HOME, page("cited", "cited"), page("blog-1"), page("blog-2"), page("blog-3")];
		const result = scoreAudit(
			audit(
				[
					on("home", "indexable", "pass"),
					on("cited", "indexable", "pass"),
					on("blog-1", "indexable", "pass"),
					on("blog-2", "indexable", "fail"),
					on("blog-3", "indexable", "fail"),
				],
				{ pages },
			),
			scorecard,
		);
		expect(result.tiers.G1.earned).toBeCloseTo((3 * 5) / 7);
		expect(result.cap).toBeNull();
	});

	it("leaves unchecked and optional results out of the score and reports how much was checked", () => {
		const result = scoreAudit(
			audit([on("home", "indexable", "pass"), site("sitemap", "not_checked"), site("pricing", "info")]),
			scorecard,
		);
		expect(result.score).toBe(100);
		expect(result.checkedShare).toBeCloseTo(3 / 7);
	});

	it("returns no score when nothing scored was checked", () => {
		const result = scoreAudit(audit([site("sitemap", "not_checked"), site("llms-txt", "fail")]), scorecard);
		expect(result.score).toBeNull();
		expect(result.checkedShare).toBe(0);
	});

	it("counts unchecked results as failures when the site blocked the audit, without capping", () => {
		const results = [
			on("home", "indexable", "not_checked"),
			site("sitemap", "not_checked"),
			site("ai-crawlers", "pass"),
			site("pricing", "not_checked"),
		];
		expect(scoreAudit(audit(results), scorecard).score).toBe(100);

		const blocked = scoreAudit(audit(results, { blocked: true }), scorecard);
		expect(blocked.score).toBe(Math.round(100 / 7));
		expect(blocked.checkedShare).toBe(1);
		expect(blocked.cap).toBeNull();
	});

	it("caps the score at 40 when a Google requirement fails on the homepage", () => {
		const pages = [HOME, ...Array.from({ length: 4 }, (_, i) => page(`cited-${i}`, "cited"))];
		const results = [
			on("home", "indexable", "fail"),
			...pages.slice(1).map((p) => on(p.id, "indexable", "pass")),
			site("sitemap", "pass"),
			site("ai-crawlers", "pass"),
			site("pricing", "pass"),
		];
		const result = scoreAudit(audit(results, { pages }), scorecard);
		expect(result.score).toBe(40);
		expect(result.cap).toEqual({ reasons: ["homepage"], checks: ["indexable"] });
	});

	it("caps the score when more than 20% of priority pages fail a Google requirement", () => {
		const pages = [
			HOME,
			page("a", "cited"),
			page("b", "cited"),
			page("c", "losing-service"),
			page("d", "search-console"),
		];
		const failing = (n: number) => [
			...healthy.filter((row) => row.checkId !== "indexable"),
			...pages.map((p, i) => on(p.id, "indexable", i > 0 && i <= n ? "fail" : "pass")),
		];

		expect(scoreAudit(audit(failing(1), { pages }), scorecard).cap).toBeNull();
		const capped = scoreAudit(audit(failing(2), { pages }), scorecard);
		expect(capped.cap).toEqual({ reasons: ["priority-pages"], checks: ["indexable"] });
		expect(capped.score).toBe(40);
	});

	it("caps the score when a site-wide Google requirement fails", () => {
		const card: Scorecard = { ...scorecard, checks: [...scorecard.checks, entry("doorways", "G1", "site")] };
		const result = scoreAudit(audit([...healthy, site("doorways", "fail")]), card);
		expect(result.cap).toEqual({ reasons: ["site"], checks: ["doorways"] });
		expect(result.score).toBe(40);
	});

	it("keeps a score already below 40 when capped", () => {
		const result = scoreAudit(
			audit([
				on("home", "indexable", "fail"),
				site("sitemap", "fail"),
				site("ai-crawlers", "pass"),
				site("pricing", "fail"),
			]),
			scorecard,
		);
		expect(result.score).toBe(Math.round(100 / 7));
		expect(result.cap).not.toBeNull();
	});

	it("doesn't cap for a warning on a Google requirement", () => {
		const results = healthy.map((row) => (row.checkId === "indexable" ? { ...row, status: "warn" as const } : row));
		expect(scoreAudit(audit(results), scorecard).cap).toBeNull();
	});

	it("ignores checks that don't run in the audit's flow", () => {
		const results = [...healthy, site("search-console", "fail")];
		expect(scoreAudit(audit(results), scorecard).score).toBe(100);
		expect(scoreAudit(audit(results, { flow: "full" }), scorecard).score).toBe(Math.round((100 * 7) / 9));
	});

	it("leaves the score at 100 when only optional checks fail", () => {
		const optional = CHECK_CATALOG.filter((check) => !isScored(check));
		expect(optional.some((check) => check.tier === "O")).toBe(true);
		const results = CHECK_CATALOG.filter((check) => check.flows.includes("quick")).map((check) =>
			on("home", check.id, isScored(check) ? "pass" : "fail"),
		);

		const result = scoreAudit(audit(results));
		expect(result.score).toBe(100);
		expect(result.checkedShare).toBe(1);
		expect(result.cap).toBeNull();
	});

	it("re-scores stored results under a newer scorecard", () => {
		const results = [
			on("home", "indexable", "pass"),
			site("sitemap", "fail"),
			site("ai-crawlers", "pass"),
			site("pricing", "pass"),
			site("retired-check", "fail"),
		];
		const v2: Scorecard = {
			version: 2,
			checks: scorecard.checks.map((check) => (check.id === "sitemap" ? entry("sitemap", "G1", "site") : check)),
		};

		const before = scoreAudit(audit(results), scorecard);
		const after = scoreAudit(audit(results), v2);
		expect(before).toMatchObject({ scorecardVersion: 1, score: Math.round((100 * 5) / 7), cap: null });
		expect(after).toMatchObject({
			scorecardVersion: 2,
			score: 40,
			cap: { reasons: ["site"], checks: ["sitemap"] },
		});
	});
});
