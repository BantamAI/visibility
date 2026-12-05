import { readFileSync } from "node:fs";
import { db } from "@workspace/lib/db/db";
import { brands, organization, prompts, usageEvents } from "@workspace/lib/db/schema";
import type { ModelConfig, Provider, ScrapeResult } from "@workspace/lib/providers";
import { createOwnerDb } from "@workspace/lib/test/integration/owner-db";
import { and, eq, gte } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PlaceCandidate, PlacesProvider } from "../../providers/places";
import type { Extract } from "../named-businesses/derive";
import { DEFAULT_RUN_SCHEDULE, NEAR_ME_TAG, previewRunPlan, saveRunSchedule } from "../run-planner";
import { canaryRouteWeeks, locationCanaries, refUsPlaces, subjectServices } from "../schema";
import { saveServiceArea } from "../service-areas";
import { withSubject } from "../tenancy";
import { degradedRoutes, rollUpCanaryWeeks } from "./health";
import { type CanaryDeps, runCanary } from "./run";
import { canarySpendThisMonth, startDueCanaries } from "./start";
import { routeKey } from "./weeks";

const ORG = "canary-test-org";
const A = "canary-test-a";
const NAPERVILLE = "canary-test-naperville";
const owner = createOwnerDb();
const targets: ModelConfig[] = [{ model: "google-ai-mode", provider: "dataforseo", webSearch: true }];
const route = routeKey(targets[0] as ModelConfig);
const schedule = { ...DEFAULT_RUN_SCHEDULE, enabled: true, monthlyBudgetUsd: 50 };

// Weeks of their own (Wednesdays), so no other test's canaries count in them.
const WEEK_1 = new Date("2031-06-04T12:00:00Z");
const week = (n: number) => new Date(WEEK_1.getTime() + (n - 1) * 7 * 24 * 60 * 60 * 1000);

const AI_MODE_ANSWER = JSON.parse(
	readFileSync(new URL("../answer-businesses/__fixtures__/dataforseo-ai-mode.json", import.meta.url), "utf8"),
);
const AI_MODE_NAMES = ["Bee Quick Plumbing & Sewer", "Wiz Plumbing Inc.", "LaCassa Plumbing"];
const answerSaying = (markdown: string) => ({ tasks: [{ result: [{ items: [{ type: "ai_overview", markdown }] }] }] });

const napervilleAt = { lat: 41.7508, lng: -88.1535 };
const ashburnAt = { lat: 39.0438, lng: -77.4874 };

/** A located AI Mode route that answers as told, counting the questions it's asked. */
function fakeRoute(answers: { probe: string; local: unknown; failLocal?: boolean }) {
	const asked: string[] = [];
	const provider: Provider = {
		id: "dataforseo",
		name: "DataForSEO",
		access: "scraped",
		isConfigured: () => true,
		locationSupport: () => [{ tier: "T1", reads: ["latitude", "longitude"] }],
		run: async (_model, prompt): Promise<ScrapeResult> => {
			asked.push(prompt);
			if (prompt.includes("what city")) {
				return { rawOutput: answerSaying(answers.probe), webQueries: [], costUsd: 0.004 };
			}
			if (answers.failLocal) throw new Error("40101 Internal SE Server Error");
			return { rawOutput: answers.local, webQueries: [], costUsd: 0.004 };
		},
	};
	return { provider, asked };
}

const extract: Extract = async () => ({
	object: { businesses: AI_MODE_NAMES.map((name) => ({ name, phone: null, address: null, website: null })) },
	modelVersion: "test-llm",
});

function placesAt(at: { lat: number; lng: number }): PlacesProvider {
	const candidate = (query: string): PlaceCandidate => ({
		placeId: `ChIJ${query.replace(/\W/g, "").padEnd(12, "x")}`,
		cid: null,
		name: query,
		phone: null,
		address: null,
		lat: at.lat,
		lng: at.lng,
		primaryType: "plumber",
		types: ["plumber"],
		mapsUrl: null,
		website: null,
	});
	return {
		searchText: async (query) => ({ data: [candidate(query)], sku: "text_search_enterprise" }),
		checkPlaceId: async () => {
			throw new Error("not used");
		},
		mapsCid: async () => {
			throw new Error("not used");
		},
		geocode: async () => {
			throw new Error("not used");
		},
		businessProfile: async () => {
			throw new Error("not used");
		},
	};
}

const deps = (provider: Provider, places: PlacesProvider): CanaryDeps => ({
	getProvider: () => provider,
	extract,
	places,
});

beforeAll(async () => {
	await cleanUp();
	await owner.insert(organization).values({ id: ORG, name: "Canary Test", slug: ORG, createdAt: new Date() });
	await owner
		.insert(brands)
		.values({ id: A, name: A, website: "https://a.example", organizationId: ORG, enabled: true });
	await owner.insert(prompts).values({ brandId: A, value: "plumber near me", tags: [NEAR_ME_TAG] });
	await owner.insert(subjectServices).values({ subjectId: A, name: "Plumber" });
	await owner.insert(refUsPlaces).values({
		geoid: NAPERVILLE,
		name: "Naperville",
		state: "IL",
		lat: napervilleAt.lat,
		lng: napervilleAt.lng,
		landAreaM2: 1,
		googleCanonicalName: "Naperville,Illinois,United States",
		vintage: 2024,
	});
	await withSubject(A, async () => {
		await saveServiceArea(A, {
			name: "Naperville",
			centerLat: napervilleAt.lat,
			centerLng: napervilleAt.lng,
			radiusMeters: 9_600,
			timezone: "America/Chicago",
		});
		await saveRunSchedule(A, schedule, targets);
	});
});

afterAll(async () => {
	await cleanUp();
	await owner.$client.end();
});

async function cleanUp() {
	await owner.delete(canaryRouteWeeks).where(gte(canaryRouteWeeks.weekStart, "2031-01-01"));
	await owner.delete(refUsPlaces).where(eq(refUsPlaces.geoid, NAPERVILLE));
	await owner.delete(usageEvents).where(eq(usageEvents.organizationId, ORG));
	await owner.delete(prompts).where(eq(prompts.brandId, A));
	await owner.delete(brands).where(eq(brands.id, A));
	await owner.delete(organization).where(eq(organization.id, ORG));
}

const start = (at: Date, allowanceUsd = 10) => withSubject(A, () => startDueCanaries(A, targets, allowanceUsd, at));
const run = (id: string, d: CanaryDeps, at: Date) => withSubject(A, () => runCanary(id, d, at));
const canary = async (id: string) => (await db.select().from(locationCanaries).where(eq(locationCanaries.id, id)))[0];

describe("location canaries", () => {
	let first: string;

	it("starts a canary for each located route in each area once a week", async () => {
		const started = await start(week(1));
		expect(started.canaries).toEqual([{ id: expect.any(String), provider: "dataforseo" }]);
		first = started.canaries[0]?.id as string;
		expect(await canary(first)).toMatchObject({
			weekStart: "2031-06-02",
			localPrompt: "plumber near me",
			probePrompt: "what city am I in right now?",
			location: expect.objectContaining({ city: "Naperville", region: "IL" }),
		});
		expect((await start(week(1))).canaries).toEqual([]);
	});

	it("holds a canary back when the agency's canary budget has no room", async () => {
		expect(await start(week(2), 0)).toMatchObject({ canaries: [], heldForBudget: 1 });
	});

	it("fails a canary whose answers place the user somewhere else", async () => {
		const { provider } = fakeRoute({ probe: "You appear to be in Ashburn, Virginia.", local: AI_MODE_ANSWER });
		expect(await run(first, deps(provider, placesAt(ashburnAt)), week(1))).toBe("complete");
		expect(await canary(first)).toMatchObject({
			status: "complete",
			verdict: "fail",
			cityMatch: false,
			businessesNamed: 3,
			businessesPlaced: 3,
		});
		expect((await canary(first))?.medianMiles).toBeGreaterThan(500);
	});

	it("retries a failed run without asking again what was already answered", async () => {
		const [id] = (await start(week(2))).canaries.map((c) => c.id) as [string];
		const failing = fakeRoute({ probe: "You're in Ashburn, Virginia.", local: AI_MODE_ANSWER, failLocal: true });
		await expect(run(id, deps(failing.provider, placesAt(ashburnAt)), week(2))).rejects.toThrow(/40101/);
		expect(await canary(id)).toMatchObject({
			status: "pending",
			attempts: 1,
			lastError: expect.stringMatching(/40101/),
		});

		const retry = fakeRoute({ probe: "unused", local: AI_MODE_ANSWER });
		expect(await run(id, deps(retry.provider, placesAt(ashburnAt)), week(2))).toBe("complete");
		expect(retry.asked).toEqual(["plumber near me"]);
		expect(await canary(id)).toMatchObject({ verdict: "fail", attempts: 2 });

		const events = await db
			.select({ type: usageEvents.eventType })
			.from(usageEvents)
			.where(and(eq(usageEvents.brandId, A), eq(usageEvents.provider, "dataforseo")));
		expect(events.map((e) => e.type).sort()).toEqual([
			"canary_run",
			"canary_run",
			"canary_run",
			"canary_run",
			"canary_run_failed",
		]);
	});

	it("degrades a route after two weeks under 70% and pauses its engine for every subject", async () => {
		await rollUpCanaryWeeks(week(3));
		const degraded = await withSubject(A, () => degradedRoutes(week(3)));
		expect(degraded.get(route)).toMatchObject({ degraded: true, degradedSince: "2031-06-02" });

		const { plan } = await withSubject(A, () => previewRunPlan(A, schedule, targets, [], week(3)));
		expect(plan.series).toEqual([]);
		expect(plan.paused).toEqual([expect.objectContaining({ engine: "google-ai-mode" })]);
		expect(plan.canaries).toHaveLength(1);
	});

	it("passes a canary that puts the user in the point's city, and restores the route after a good week", async () => {
		const [id] = (await start(week(3))).canaries.map((c) => c.id) as [string];
		const { provider } = fakeRoute({ probe: "You're in Naperville, Illinois.", local: AI_MODE_ANSWER });
		expect(await run(id, deps(provider, placesAt(napervilleAt)), week(3))).toBe("complete");
		const passed = await canary(id);
		expect(passed).toMatchObject({ verdict: "pass", cityMatch: true, medianMiles: 0 });
		// Two runs and three Google lookups.
		expect(passed?.costUsd).toBeCloseTo(2 * 0.004 + 3 * 0.035);

		await rollUpCanaryWeeks(week(4));
		expect((await withSubject(A, () => degradedRoutes(week(4)))).has(route)).toBe(false);
	});

	it("counts every canary's runs and lookups, failed runs too, in the month's canary spend", async () => {
		const costs = await db
			.select({ usd: locationCanaries.costUsd })
			.from(locationCanaries)
			.where(eq(locationCanaries.subjectId, A));
		expect(costs).toHaveLength(3);
		// The retried canary's failed run counts at the vendor's estimate.
		expect(costs.reduce((sum, c) => sum + c.usd, 0)).toBeGreaterThan(3 * (2 * 0.004 + 3 * 0.035));
		expect(await canarySpendThisMonth()).toBeCloseTo(costs.reduce((sum, c) => sum + c.usd, 0));
	});
});
