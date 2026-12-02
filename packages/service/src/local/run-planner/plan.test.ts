import type { LocationSupport, ModelConfig, Provider } from "@workspace/lib/providers";
import { describe, expect, it } from "vitest";
import { NEAR_ME_TAG } from "./constants";
import { budgetRefusal, type PlanInput, type PlannerPoint, planRuns } from "./plan";

function provider(id: string, support: Record<string, LocationSupport[]> = {}): Provider {
	return {
		id,
		name: id,
		access: "scraped",
		isConfigured: () => true,
		run: async () => ({ rawOutput: {}, webQueries: [] }),
		locationSupport: (config: ModelConfig) => support[config.model] ?? [],
	};
}

const coordinates: LocationSupport[] = [{ tier: "T1", reads: ["latitude", "longitude"] }];
const providers: Record<string, Provider> = {
	dataforseo: provider("dataforseo", { "google-ai-mode": coordinates, "google-ai-overview": coordinates }),
	cloro: provider("cloro", { "google-ai-mode": [{ tier: "T1", reads: ["googleCanonicalName"] }] }),
	"anthropic-api": provider("anthropic-api", { claude: [{ tier: "T4", reads: ["city", "region", "country"] }] }),
	brightdata: provider("brightdata"),
	searchapi: provider("searchapi"),
	unpriced: provider("unpriced"),
};
const getProvider = (id: string) => providers[id] as Provider;

const target = (spec: string): ModelConfig => {
	const [model, provider, version] = spec.split(":");
	return { model, provider, webSearch: true, ...(version ? { version } : {}) };
};

let nextPoint = 0;
function point(kind: PlannerPoint["kind"], fields: Partial<PlannerPoint> = {}): PlannerPoint {
	nextPoint += 1;
	return {
		id: `point-${nextPoint}`,
		areaId: "raleigh",
		kind,
		label: `${kind} ${nextPoint}`,
		lat: 35.78,
		lng: -78.64,
		city: "Raleigh",
		region: "NC",
		country: "US",
		postalCode: "27601",
		timezone: "America/New_York",
		googleCanonicalName: "Raleigh,North Carolina,United States",
		...fields,
	};
}

const grid = Array.from({ length: 9 }, () => point("grid"));
const centroid = point("centroid");
const zip = point("zip");
const nearMe = { id: "plumber-near-me", tags: [NEAR_ME_TAG] };
const cityNamed = { id: "plumber-in-raleigh", tags: [] };
const weekly = { scanIntervalDays: 7, centroidIntervalDays: 1, repeats: 1 };

function plan(overrides: Partial<PlanInput>) {
	return planRuns({
		targets: [],
		prompts: [nearMe, cityNamed],
		points: [...grid, centroid, zip],
		cadence: weekly,
		getProvider,
		...overrides,
	});
}

const seriesOf = (result: ReturnType<typeof planRuns>, engine: string) =>
	result.series
		.filter((s) => s.engine === engine)
		.map((s) => ({
			provider: s.config.provider,
			tier: s.tier,
			kind: s.pointKind,
			points: s.pointIds.length,
			prompts: s.promptIds,
			intervalDays: s.intervalDays,
		}));

describe("planRuns", () => {
	it("runs near-me prompts on the grid and every prompt on centroids for a point-level route", () => {
		expect(seriesOf(plan({ targets: [target("google-ai-mode:dataforseo")] }), "google-ai-mode")).toEqual([
			{ provider: "dataforseo", tier: "T1", kind: "grid", points: 9, prompts: [nearMe.id], intervalDays: 7 },
			{
				provider: "dataforseo",
				tier: "T1",
				kind: "centroid",
				points: 1,
				prompts: [nearMe.id, cityNamed.id],
				intervalDays: 1,
			},
		]);
	});

	it("runs only city-named prompts on centroids for an engine with no route below T5", () => {
		expect(seriesOf(plan({ targets: [target("chatgpt:brightdata")] }), "chatgpt")).toEqual([
			{ provider: "brightdata", tier: "T5", kind: "centroid", points: 1, prompts: [cityNamed.id], intervalDays: 7 },
		]);
	});

	it("runs Claude on centroids at T4, near-me prompts included", () => {
		expect(seriesOf(plan({ targets: [target("claude:anthropic-api:claude-sonnet-5")] }), "claude")).toEqual([
			{
				provider: "anthropic-api",
				tier: "T4",
				kind: "centroid",
				points: 1,
				prompts: [nearMe.id, cityNamed.id],
				intervalDays: 7,
			},
		]);
	});

	it("runs each engine on its best configured route only", () => {
		const result = plan({ targets: [target("google-ai-mode:cloro"), target("google-ai-mode:dataforseo")] });
		expect(new Set(result.series.map((s) => s.config.provider))).toEqual(new Set(["dataforseo"]));
	});

	it("lets a point the route can't place take the nearest city it can, without another route", () => {
		const near = point("centroid", { lat: 35.8 });
		const far = point("centroid", { lat: 36.5 });
		const unnamed = point("centroid", { lat: 35.79, googleCanonicalName: null });
		const result = plan({ targets: [target("google-ai-mode:cloro")], points: [far, near, unnamed] });
		expect(seriesOf(result, "google-ai-mode")).toEqual([
			{
				provider: "cloro",
				tier: "T1",
				kind: "centroid",
				points: 2,
				prompts: [nearMe.id, cityNamed.id],
				intervalDays: 1,
			},
		]);
		expect(result.uncovered).toEqual([
			{
				engine: "google-ai-mode",
				pointId: unnamed.id,
				pointLabel: unnamed.label,
				reason: expect.stringContaining("googleCanonicalName"),
				standIn: { pointId: near.id, pointLabel: near.label },
			},
		]);
	});

	it("leaves a gap when no city in the area can stand in", () => {
		const result = plan({
			targets: [target("claude:anthropic-api:claude-sonnet-5")],
			points: [point("centroid", { city: null }), point("centroid", { areaId: "durham" })],
		});
		expect(result.uncovered).toEqual([expect.objectContaining({ engine: "claude", standIn: null })]);
		expect(seriesOf(result, "claude")).toEqual([
			expect.objectContaining({ provider: "anthropic-api", tier: "T4", points: 1 }),
		]);
	});

	it("pauses an engine whose route is degraded instead of switching routes", () => {
		const result = plan({
			targets: [target("google-ai-mode:dataforseo"), target("google-ai-mode:cloro")],
			isDegraded: (route) => route.config.provider === "dataforseo",
		});
		expect(result.series).toEqual([]);
		expect(result.paused).toEqual([expect.objectContaining({ engine: "google-ai-mode", tier: "T1" })]);
	});

	describe("canaries", () => {
		const raleigh = { id: "raleigh", centerLat: 35.78, centerLng: -78.64, radiusMeters: 16_000 };
		const garner = point("centroid", { city: "Garner", lat: 35.71, lng: -78.61 });
		const withCanaries = (overrides: Partial<PlanInput>) =>
			plan({ areas: [raleigh], canaryService: "Plumber", points: [...grid, garner, centroid], ...overrides });

		it("runs one a week per located route and area, from the city nearest the area's center", () => {
			const result = withCanaries({
				targets: [target("google-ai-mode:dataforseo"), target("claude:anthropic-api:claude-sonnet-5")],
			});
			expect(
				result.canaries.map((c) => ({ engine: c.engine, point: c.pointId, asks: [c.localPrompt, c.probePrompt] })),
			).toEqual([
				{ engine: "google-ai-mode", point: centroid.id, asks: ["plumber near me", "what city am I in right now?"] },
				{ engine: "claude", point: centroid.id, asks: ["plumber near me", null] },
			]);
		});

		it("counts their runs and Google lookups in the plan's cost", () => {
			const without = plan({ targets: [target("google-ai-mode:dataforseo")], points: [...grid, garner, centroid] });
			const result = withCanaries({ targets: [target("google-ai-mode:dataforseo")] });
			const weeksPerMonth = 30 / 7;
			expect(result.runsPerMonth - without.runsPerMonth).toBeCloseTo(2 * weeksPerMonth);
			expect(result.costPerMonthUsd - without.costPerMonthUsd).toBeCloseTo((2 * 0.004 + 5 * 0.035) * weeksPerMonth);
		});

		it("keeps running for an engine paused as degraded, so it can recover", () => {
			const result = withCanaries({
				targets: [target("google-ai-mode:dataforseo")],
				isDegraded: () => true,
			});
			expect(result.series).toEqual([]);
			expect(result.canaries).toEqual([expect.objectContaining({ engine: "google-ai-mode" })]);
			expect(result.costPerMonthUsd).toBeGreaterThan(0);
		});

		it("skips routes that send no location, and subjects with no service to ask about", () => {
			expect(withCanaries({ targets: [target("chatgpt:brightdata")] }).canaries).toEqual([]);
			expect(withCanaries({ targets: [target("claude:anthropic-api")], canaryService: null }).canaries).toEqual([]);
		});
	});

	it("reports grid points the route can't place", () => {
		const result = plan({ targets: [target("google-ai-overview:searchapi")], points: [grid[0] as PlannerPoint] });
		expect(result.uncovered).toEqual([
			{
				engine: "google-ai-overview",
				pointId: grid[0]?.id,
				pointLabel: grid[0]?.label,
				reason: expect.stringMatching(/doesn't place/),
				standIn: null,
			},
		]);
		expect(result.series).toEqual([]);
	});

	it("runs centroids daily only on the two cheapest T1 routes", () => {
		const result = plan({
			targets: [
				target("google-ai-mode:dataforseo"),
				target("google-ai-overview:dataforseo"),
				target("claude:anthropic-api:claude-sonnet-5"),
			],
		});
		const centroidCadence = Object.fromEntries(
			result.series.filter((s) => s.pointKind === "centroid").map((s) => [s.engine, s.intervalDays]),
		);
		expect(centroidCadence).toEqual({ "google-ai-mode": 1, "google-ai-overview": 1, claude: 7 });
	});

	it("projects monthly runs and cost from points, prompts, repeats and cadence", () => {
		const result = plan({
			targets: [target("google-ai-mode:dataforseo")],
			cadence: { scanIntervalDays: 7, centroidIntervalDays: 1, repeats: 2 },
		});
		// Grid: 9 points × 1 prompt × 2 repeats × 30/7. Centroid: 1 point × 2 prompts × 2 repeats × 30.
		const runs = 9 * 2 * (30 / 7) + 2 * 2 * 30;
		expect(result.runsPerMonth).toBeCloseTo(runs);
		expect(result.costPerMonthUsd).toBeCloseTo(runs * 0.004);
		expect(result.unpricedRunsPerMonth).toBe(0);
	});
});

describe("budgetRefusal", () => {
	const located = plan({ targets: [target("google-ai-mode:dataforseo")] });

	it("accepts a plan within budget", () => {
		expect(budgetRefusal(located, 5)).toBeNull();
	});

	it("refuses a plan over budget", () => {
		expect(budgetRefusal(located, 0.1)).toMatch(/over the \$0\.10 budget/);
	});

	it("refuses without a budget", () => {
		expect(budgetRefusal(located, null)).toMatch(/Set a monthly budget/);
	});

	it("refuses a plan it can't price", () => {
		expect(budgetRefusal(plan({ targets: [target("chatgpt:unpriced")] }), 1000)).toMatch(
			/no cost estimate for unpriced/,
		);
	});
});
