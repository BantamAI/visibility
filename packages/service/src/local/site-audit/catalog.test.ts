import { createHash } from "node:crypto";
import {
	type Fetched,
	type HostResolution,
	reachChecks,
	readChecks,
	type SiteArtifacts,
	understandChecks,
} from "@workspace/site-audit";
import { describe, expect, it } from "vitest";
import { CATALOG_VERSION, type CatalogCheck, CHECK_CATALOG, catalogCheck, isScored } from "./catalog";
import { doorwayEvalMeetsBar } from "./doorway/agreement";
import { DOORWAY_CHECK } from "./doorway/audit";
import { readDoorwayEvalSet, readDoorwayJudgeEval } from "./doorway/eval-set";
import { DOORWAY_JUDGE } from "./doorway/judge";
import { evalStatus } from "./helpful-content/agreement";
import { readEvalSet, readJudgeEval } from "./helpful-content/eval-files";
import { HELPFUL_CONTENT_JUDGE } from "./helpful-content/judge";
import { reviewCatalog, SOURCE_AGING_DAYS } from "./review";
import type { CheckSource } from "./sources";

/**
 * One entry per catalog version. Changing a tier, weight, scope, flow or upstream mapping changes
 * the fingerprint: bump CATALOG_VERSION and add a line here, never edit an old one.
 */
const FINGERPRINTS: Record<number, string> = {
	1: "525474caabe3ff94",
	// Same scoring fields: the per-page Google checks started reporting results.
	2: "525474caabe3ff94",
	// The helpful-content judge started reporting; content-organization is parked until its judge meets the eval bar.
	3: "a6603d70fa422b7b",
	// Same scoring fields: core-web-vitals started reporting CrUX field data.
	4: "a6603d70fa422b7b",
	// Same scoring fields: the local business checks started reporting.
	5: "a6603d70fa422b7b",
	// Same scoring fields: duplicate-content, internal-links and sitemap-coverage started reporting.
	6: "a6603d70fa422b7b",
	// doorway-risk started reporting, parked until its judge meets the doorway eval bar.
	7: "f657da9f7c07f850",
};

function fingerprint(catalog: readonly CatalogCheck[]): string {
	const scoring = [...catalog]
		.sort((a, b) => a.id.localeCompare(b.id))
		.map(({ id, tier, weight, scope, flows, upstream, parked }) => ({
			id,
			tier,
			weight,
			scope,
			flows,
			upstream,
			parked: Boolean(parked),
		}));
	return createHash("sha256").update(JSON.stringify(scoring)).digest("hex").slice(0, 16);
}

function upstreamCheckIds(): string[] {
	const skipped = (url: string): Fetched => ({ kind: "skipped", requestedUrl: url, reason: "budget" });
	const origin = "https://example.com";
	const site: SiteArtifacts = {
		origin,
		robotsFetch: skipped(`${origin}/robots.txt`),
		pages: [{ url: `${origin}/`, html: skipped(`${origin}/`) }],
		sitemap: { fetches: [], entries: [], valid: false },
		llmsLinkProbes: [],
		botProbes: [],
		trust: { about: {}, contact: {}, privacy: {} },
		pricing: {},
	};
	const alias: HostResolution = { host: "example.net", outcome: "alias", hops: [] };
	return [...reachChecks(site, [alias]), ...readChecks(site), ...understandChecks(site)].map((check) => check.id);
}

describe("check catalog", () => {
	it("scores every check the upstream audit runs", () => {
		const wrapped = new Set(CHECK_CATALOG.flatMap((entry) => (entry.upstream ? [entry.upstream] : [])));
		const upstream = upstreamCheckIds();
		expect(upstream.filter((id) => !wrapped.has(id))).toEqual([]);
		expect([...wrapped].filter((id) => !upstream.includes(id))).toEqual([]);
	});

	it("gives each check one entry", () => {
		const ids = CHECK_CATALOG.map((entry) => entry.id);
		expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
	});

	it("rests every scored check on a current source", () => {
		const review = reviewCatalog(CHECK_CATALOG, new Date());
		if (review.aging.length > 0) {
			console.warn(
				`Re-verify these check sources within ${SOURCE_AGING_DAYS} days of their last check:\n${review.aging
					.map((problem) => `  ${problem.checkId}: ${problem.url} (${problem.ageDays} days)`)
					.join("\n")}`,
			);
		}
		expect(review.unsourced).toEqual([]);
		expect(review.stale).toEqual([]);
	});

	it("scores a check judged by an LLM only once its judge has met the eval bar", () => {
		const judge = HELPFUL_CONTENT_JUDGE;
		for (const status of evalStatus(readEvalSet(), readJudgeEval(judge))) {
			if (!isScored(catalogCheck(status.check) as CatalogCheck)) continue;
			expect(
				status.meetsBar,
				`${status.check} is scored, but ${judge.model} with prompt ${judge.promptVersion} hasn't met the eval bar on enough runs: run pnpm judge:helpful-content, or park the check`,
			).toBe(true);
		}
	});

	it("scores doorway-risk only once its judge has met the doorway eval bar", () => {
		if (!isScored(catalogCheck(DOORWAY_CHECK) as CatalogCheck)) return;
		expect(
			doorwayEvalMeetsBar(readDoorwayEvalSet(), readDoorwayJudgeEval(DOORWAY_JUDGE)),
			`${DOORWAY_CHECK} is scored, but ${DOORWAY_JUDGE.model} with prompt ${DOORWAY_JUDGE.promptVersion} hasn't met the doorway eval bar on enough runs: run pnpm judge:doorway, or park the check`,
		).toBe(true);
	});

	it("bumps the catalog version when scoring changes", () => {
		expect(
			fingerprint(CHECK_CATALOG),
			"The catalog's scoring changed: bump CATALOG_VERSION and record its fingerprint",
		).toBe(FINGERPRINTS[CATALOG_VERSION]);
	});
});

describe("reviewCatalog", () => {
	const today = new Date("2026-12-03T12:00:00Z");
	const google = (verified: string): CheckSource => ({
		title: "Google doc",
		url: "https://developers.google.com/search/docs/x",
		publisher: "google",
		verified,
	});
	const research: CheckSource = {
		title: "Paper",
		url: "https://arxiv.org/abs/1",
		publisher: "research",
		verified: "2026-12-01",
	};
	const entry = (tier: CatalogCheck["tier"], sources: CheckSource[]): CatalogCheck => ({
		id: `check-${tier}`,
		title: "Check",
		tier,
		weight: tier === "O" ? 0 : 1,
		scope: "site",
		flows: ["quick", "full"],
		fix: "Fix it.",
		effort: "S",
		sources,
	});

	it("flags a scored check with no source", () => {
		expect(reviewCatalog([entry("I", [])], today).unsourced).toEqual([{ checkId: "check-I" }]);
	});

	it("flags a Google-tier check backed only by research", () => {
		expect(reviewCatalog([entry("G2", [research])], today).unsourced).toEqual([{ checkId: "check-G2" }]);
		expect(reviewCatalog([entry("I", [research])], today).unsourced).toEqual([]);
	});

	it("ignores optional checks", () => {
		expect(reviewCatalog([entry("O", [])], today)).toEqual({ unsourced: [], stale: [], aging: [] });
		expect(reviewCatalog([entry("O", [google("2025-01-01")])], today).stale).toEqual([]);
	});

	it("doesn't hold a parked check to the source rules", () => {
		const parked = { ...entry("I", []), weight: 0, parked: "Needs direct evidence." };
		expect(reviewCatalog([parked], today).unsourced).toEqual([]);
	});

	it("warns after 90 days and fails after 180", () => {
		const fresh = reviewCatalog([entry("G1", [google("2026-09-04")])], today);
		expect(fresh.aging).toEqual([]);
		expect(fresh.stale).toEqual([]);

		const aging = reviewCatalog([entry("G1", [google("2026-09-03")])], today);
		expect(aging.aging.map((p) => p.ageDays)).toEqual([91]);
		expect(aging.stale).toEqual([]);

		const stale = reviewCatalog([entry("G1", [google("2026-06-05")])], today);
		expect(stale.stale.map((p) => p.ageDays)).toEqual([181]);
	});

	it("treats a source with no valid date as stale", () => {
		expect(reviewCatalog([entry("G1", [google("not a date")])], today).stale).toHaveLength(1);
	});
});
