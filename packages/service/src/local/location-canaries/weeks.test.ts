import { describe, expect, it } from "vitest";
import { type RouteWeek, routeHealth, weekStartOf } from "./weeks";

describe("weekStartOf", () => {
	it("is the Monday of the week in UTC", () => {
		expect(weekStartOf(new Date("2026-12-01T12:00:00Z"))).toBe("2026-11-30");
		expect(weekStartOf(new Date("2026-11-30T00:00:00Z"))).toBe("2026-11-30");
		expect(weekStartOf(new Date("2026-12-06T23:59:59Z"))).toBe("2026-11-30");
	});
});

describe("routeHealth", () => {
	const now = new Date("2026-12-02T12:00:00Z");
	const week = (weekStart: string, passed: number, judged = 10): RouteWeek => ({
		model: "google-ai-mode",
		provider: "dataforseo",
		weekStart,
		checks: judged,
		judged,
		passed,
	});
	const health = (weeks: RouteWeek[]) => routeHealth(weeks, now).get("google-ai-mode|dataforseo");

	it("degrades a route after two finished weeks under 70% in a row", () => {
		expect(health([week("2026-11-16", 6), week("2026-11-23", 5)])).toMatchObject({
			degraded: true,
			degradedSince: "2026-11-16",
		});
	});

	it("doesn't degrade a route for one low week", () => {
		expect(health([week("2026-11-16", 9), week("2026-11-23", 5)])?.degraded).toBe(false);
	});

	it("restores a route after a week at 70% or more", () => {
		expect(health([week("2026-11-09", 1), week("2026-11-16", 2), week("2026-11-23", 7)])?.degraded).toBe(false);
	});

	it("skips weeks with nothing judged", () => {
		expect(health([week("2026-11-09", 1), week("2026-11-16", 0, 0), week("2026-11-23", 2)])?.degraded).toBe(true);
	});

	it("doesn't count the week under way", () => {
		expect(health([week("2026-11-23", 1), week("2026-11-30", 0)])?.degraded).toBe(false);
	});

	it("judges each route on its own weeks", () => {
		const other = { ...week("2026-11-23", 0), provider: "cloro" };
		const result = routeHealth(
			[week("2026-11-16", 1), week("2026-11-23", 9), { ...other, weekStart: "2026-11-16" }, other],
			now,
		);
		expect(result.get("google-ai-mode|dataforseo")?.degraded).toBe(false);
		expect(result.get("google-ai-mode|cloro")?.degraded).toBe(true);
	});
});
