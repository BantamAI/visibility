import type { FidelityTier } from "@workspace/lib/providers";
import { describe, expect, it } from "vitest";
import type { MetricRun } from "../local-metrics/metrics";
import type { RouteHealth, RouteWeek } from "../location-canaries/weeks";
import { areaCompetition, engineSummaries, reportWindow, topSources } from "./summary";

let nextRun = 0;
function run(overrides: Partial<MetricRun> & { named?: boolean; tier?: FidelityTier } = {}): MetricRun {
	const { named = false, ...rest } = overrides;
	return {
		runId: `run-${nextRun++}`,
		promptId: "prompt",
		model: "chatgpt",
		areaId: "raleigh",
		phrasing: "near-me",
		tier: "T1",
		createdAt: new Date("2026-11-20T12:00:00Z"),
		subject: named ? { position: 1, positionFrom: "card", sentiment: "positive" } : null,
		competitors: [],
		...rest,
	};
}

const week = (model: string, provider: string, weekStart: string, judged: number, passed: number): RouteWeek => ({
	model,
	provider,
	weekStart,
	checks: judged,
	judged,
	passed,
});

describe("reportWindow", () => {
	it("covers whole UTC days ending with today", () => {
		const window = reportWindow(new Date("2026-12-01T15:30:00Z"), 30);
		expect(window.since.toISOString()).toBe("2026-11-02T00:00:00.000Z");
		expect(window.until.toISOString()).toBe("2026-12-02T00:00:00.000Z");
	});
});

describe("engineSummaries", () => {
	it("gives each engine its own mention rate, tier mix and canary pass rate", () => {
		const runs = [
			run({ model: "chatgpt", tier: "T2", named: true }),
			run({ model: "chatgpt", tier: "T2" }),
			run({ model: "claude", tier: "T4", named: true }),
		];
		const engines = engineSummaries(
			runs,
			[
				{ model: "chatgpt", provider: "brightdata" },
				{ model: "claude", provider: "anthropic" },
			],
			[
				week("chatgpt", "brightdata", "2026-11-16", 10, 9),
				week("chatgpt", "brightdata", "2026-11-23", 10, 7),
				week("chatgpt", "dataforseo", "2026-11-23", 10, 0),
			],
			new Map(),
		);
		expect(engines.map((engine) => engine.model)).toEqual(["chatgpt", "claude"]);
		const [chatgpt, claude] = engines;
		expect(chatgpt.mentionRate).toMatchObject({ successes: 1, trials: 2 });
		expect(chatgpt.tiers).toMatchObject({ T2: 2, T4: 0 });
		expect(chatgpt.approximation).toBe(false);
		expect(chatgpt.canary).toEqual({ checks: 20, judged: 20, passed: 16, rate: 0.8, degraded: false });
		expect(claude.approximation).toBe(true);
		expect(claude.canary).toBeNull();
	});

	it("reads an engine as an API approximation only when none of its answers came from the point", () => {
		const [engine] = engineSummaries(
			[run({ model: "gemini", tier: "T4" }), run({ model: "gemini", tier: "T1" })],
			[],
			[],
			new Map(),
		);
		expect(engine.approximation).toBe(false);
	});

	it("flags an engine whose route the canaries have paused, even with no recent canaries", () => {
		const health = new Map<string, RouteHealth>([
			[
				"perplexity|perplexity",
				{ model: "perplexity", provider: "perplexity", degraded: true, degradedSince: "2026-11-09" },
			],
		]);
		const [engine] = engineSummaries(
			[run({ model: "perplexity", tier: "T4" })],
			[{ model: "perplexity", provider: "perplexity" }],
			[],
			health,
		);
		expect(engine.canary).toEqual({ checks: 0, judged: 0, passed: 0, rate: null, degraded: true });
	});
});

describe("areaCompetition", () => {
	it("lists every tracked competitor of each area, named or not, with its share of the area's answers", () => {
		const areas = [
			{ id: "raleigh", name: "Raleigh" },
			{ id: "durham", name: "Durham" },
		];
		const runs = [
			run({ areaId: "raleigh", named: true, competitors: ["Ace Plumbing"] }),
			run({ areaId: "raleigh", competitors: ["Ace Plumbing", "Bolt Drains"] }),
			run({ areaId: "durham", competitors: ["Ace Plumbing"] }),
		];
		const tracked = [
			{ areaId: "raleigh", name: "Ace Plumbing", website: "https://ace.example" },
			{ areaId: "raleigh", name: "Bolt Drains", website: null },
			{ areaId: "raleigh", name: "Quiet Pipes", website: null },
			{ areaId: "durham", name: "Ace Plumbing", website: null },
		];
		const [raleigh, durham] = areaCompetition(areas, runs, tracked);
		expect(raleigh.mentionRate).toMatchObject({ successes: 1, trials: 2 });
		expect(raleigh.shareOfVoice).toMatchObject({ subjectMentions: 1, totalMentions: 4, share: 0.25 });
		expect(raleigh.competitors.map(({ name, mentions }) => [name, mentions])).toEqual([
			["Ace Plumbing", 2],
			["Bolt Drains", 1],
			["Quiet Pipes", 0],
		]);
		expect(raleigh.competitors[0].rate).toMatchObject({ successes: 2, trials: 2, rate: 1 });
		expect(durham.mentionRate).toMatchObject({ successes: 0, trials: 1 });
		expect(durham.competitors).toHaveLength(1);
	});
});

describe("topSources", () => {
	it("ranks domains by the answers citing them and counts those naming the subject", () => {
		const cited = [
			{ runId: "a", model: "chatgpt", domain: "yelp.com", category: "listings" as const },
			{ runId: "a", model: "chatgpt", domain: "yelp.com", category: "listings" as const },
			{ runId: "b", model: "gemini", domain: "yelp.com", category: "listings" as const },
			{ runId: "b", model: "gemini", domain: "news.example", category: "local-news" as const },
			{ runId: "c", model: "gemini", domain: "angi.com", category: "listings" as const },
		];
		const sources = topSources(cited, new Set(["a"]), 2);
		expect(sources).toEqual([
			{ domain: "yelp.com", category: "listings", runs: 2, namingSubject: 1, engines: ["chatgpt", "gemini"] },
			{ domain: "angi.com", category: "listings", runs: 1, namingSubject: 0, engines: ["gemini"] },
		]);
	});
});
