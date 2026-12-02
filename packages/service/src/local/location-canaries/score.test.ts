import { describe, expect, it } from "vitest";
import { canaryVerdict, cityMatch, medianMiles } from "./score";

describe("cityMatch", () => {
	it("passes an answer that puts the user in the point's city", () => {
		expect(cityMatch("Based on your location, you appear to be in Raleigh, North Carolina.", "Raleigh")).toBe(true);
		expect(cityMatch("You're in **Saint Louis**, Missouri.", "St. Louis")).toBe(true);
		expect(cityMatch("Looks like Winston-Salem, NC.", "Winston-Salem")).toBe(true);
	});

	it("misses an answer that names another city or can't tell", () => {
		expect(cityMatch("You appear to be in Durham, North Carolina.", "Raleigh")).toBe(false);
		expect(cityMatch("I don't have access to your location.", "Raleigh")).toBe(false);
		expect(cityMatch("You're in Raleighwood.", "Raleigh")).toBe(false);
	});

	it("has nothing to judge without an answer or a city", () => {
		expect(cityMatch(null, "Raleigh")).toBeNull();
		expect(cityMatch("  ", "Raleigh")).toBeNull();
		expect(cityMatch("You're in Raleigh.", undefined)).toBeNull();
	});
});

describe("medianMiles", () => {
	const raleigh = { lat: 35.7796, lng: -78.6382 };

	it("is the median distance to the businesses placed", () => {
		const cary = { lat: 35.7915, lng: -78.7811 };
		const durham = { lat: 35.994, lng: -78.8986 };
		const denver = { lat: 39.7392, lng: -104.9903 };
		expect(medianMiles(raleigh, [cary, durham, denver])).toBeCloseTo(20.6, 0);
	});

	it("is null with nothing placed", () => {
		expect(medianMiles(raleigh, [])).toBeNull();
	});
});

describe("canaryVerdict", () => {
	const tenMiles = 16_093;

	it("passes on the right city or on nearby businesses", () => {
		expect(canaryVerdict({ cityMatch: true, medianMiles: 400, radiusMeters: tenMiles })).toBe("pass");
		expect(canaryVerdict({ cityMatch: false, medianMiles: 4, radiusMeters: tenMiles })).toBe("pass");
		expect(canaryVerdict({ cityMatch: null, medianMiles: 9.9, radiusMeters: tenMiles })).toBe("pass");
	});

	it("fails when what could be judged was wrong", () => {
		expect(canaryVerdict({ cityMatch: false, medianMiles: null, radiusMeters: tenMiles })).toBe("fail");
		expect(canaryVerdict({ cityMatch: null, medianMiles: 40, radiusMeters: tenMiles })).toBe("fail");
	});

	it("is unjudged when nothing could be judged", () => {
		expect(canaryVerdict({ cityMatch: null, medianMiles: null, radiusMeters: tenMiles })).toBe("unjudged");
	});
});
