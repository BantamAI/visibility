import { describe, expect, it } from "vitest";
import { checkClaim, describeClaim } from "./compare";
import type { FactClaim } from "./extract";
import { type BusinessFacts, NO_FACTS, type WeeklyHours } from "./facts";

const weekdays = [{ opens: "08:00", closes: "17:00" }];
const HOURS: WeeklyHours = {
	mon: weekdays,
	tue: weekdays,
	wed: weekdays,
	thu: weekdays,
	fri: weekdays,
	sat: [{ opens: "09:00", closes: "13:00" }],
	sun: [],
};

const RALEIGH = { name: "Raleigh", centerLat: 35.7796, centerLng: -78.6382, radiusMeters: 16093 };

const facts = (overrides: Partial<BusinessFacts> = {}): BusinessFacts => ({
	...NO_FACTS,
	source: "entered",
	phones: ["+19195550100"],
	hours: HOURS,
	emergency24h: false,
	licensed: true,
	licenseNumbers: ["PL-12345"],
	insured: true,
	status: "operating",
	services: ["Drain Cleaning", "water heater repair and installation"],
	servicesNotOffered: ["septic pumping"],
	prices: [{ service: "drain cleaning", low: 150, high: 300 }],
	areas: [RALEIGH],
	...overrides,
});

const hours = (claim: Partial<Extract<FactClaim, { kind: "hours" }>>): FactClaim => ({
	kind: "hours",
	days: [],
	open: true,
	opens: null,
	closes: null,
	roundTheClock: false,
	...claim,
});

describe("checkClaim", () => {
	it("leaves a claim unverified when nothing on record covers it", () => {
		const bare: BusinessFacts = { ...NO_FACTS, source: "entered" };
		const claims: FactClaim[] = [
			{ kind: "phone", phone: "+19195550100" },
			hours({ days: ["mon"], opens: "08:00", closes: "17:00" }),
			{ kind: "licensed", licensed: true, licenseNumber: null },
			{ kind: "insured", insured: true },
			{ kind: "status", status: "permanently_closed" },
			{ kind: "service", service: "drain cleaning", offers: true },
			{ kind: "price", service: "drain cleaning", low: 100, high: null },
			{ kind: "service_area", city: "Cary", state: "NC", serves: true },
		];
		for (const claim of claims) expect(checkClaim(claim, bare).verdict).toBe("unverified");
	});

	it("flags a phone the business doesn't publish", () => {
		expect(checkClaim({ kind: "phone", phone: "+19195550100" }, facts()).verdict).toBe("match");
		expect(checkClaim({ kind: "phone", phone: "+19195559999" }, facts())).toEqual({
			verdict: "mismatch",
			onRecord: "+19195550100",
		});
	});

	describe("hours", () => {
		it("agrees with the hours on record for the days named", () => {
			const claim = hours({ days: ["mon", "tue", "wed", "thu", "fri"], opens: "08:00", closes: "17:00" });
			expect(checkClaim(claim, facts()).verdict).toBe("match");
		});

		it("flags a day the answer gets wrong", () => {
			const claim = hours({ days: ["sat"], opens: "08:00", closes: "17:00" });
			expect(checkClaim(claim, facts())).toEqual({ verdict: "mismatch", onRecord: "Sat 9:00 AM–1:00 PM" });
		});

		it("flags a day the answer says is open when it's closed, and the reverse", () => {
			expect(checkClaim(hours({ days: ["sun"], opens: "09:00", closes: "13:00" }), facts()).verdict).toBe("mismatch");
			expect(checkClaim(hours({ days: ["sun"], open: false }), facts()).verdict).toBe("match");
			expect(checkClaim(hours({ days: ["sat"], open: false }), facts()).verdict).toBe("mismatch");
		});

		it("checks times given without days against any open day", () => {
			expect(checkClaim(hours({ opens: "09:00", closes: "13:00" }), facts()).verdict).toBe("match");
			expect(checkClaim(hours({ opens: "07:00", closes: "19:00" }), facts()).verdict).toBe("mismatch");
		});

		it("checks only the end of the day the answer gives", () => {
			expect(checkClaim(hours({ days: ["fri"], closes: "17:00" }), facts()).verdict).toBe("match");
			expect(checkClaim(hours({ days: ["fri"], closes: "18:00" }), facts()).verdict).toBe("mismatch");
		});

		it("accepts round-the-clock claims for a business with 24-hour emergency service", () => {
			const claim = hours({ roundTheClock: true });
			expect(checkClaim(claim, facts({ emergency24h: true })).verdict).toBe("match");
			expect(checkClaim(claim, facts({ emergency24h: false })).verdict).toBe("mismatch");
			expect(checkClaim(claim, facts({ emergency24h: null })).verdict).toBe("unverified");
		});
	});

	it("flags a license claim that contradicts the record", () => {
		expect(checkClaim({ kind: "licensed", licensed: true, licenseNumber: "L.12345" }, facts()).verdict).toBe("match");
		expect(checkClaim({ kind: "licensed", licensed: false, licenseNumber: null }, facts())).toEqual({
			verdict: "mismatch",
			onRecord: "Licensed (PL-12345)",
		});
	});

	it("can't tell from a license number the record doesn't list", () => {
		expect(checkClaim({ kind: "licensed", licensed: true, licenseNumber: "MP210586" }, facts()).verdict).toBe(
			"unverified",
		);
	});

	it("checks insurance and whether it's operating", () => {
		expect(checkClaim({ kind: "insured", insured: false }, facts()).verdict).toBe("mismatch");
		expect(checkClaim({ kind: "status", status: "operating" }, facts()).verdict).toBe("match");
		expect(checkClaim({ kind: "status", status: "permanently_closed" }, facts())).toEqual({
			verdict: "mismatch",
			onRecord: "Operating",
		});
	});

	describe("services", () => {
		it("matches a service by a broader or narrower name", () => {
			expect(checkClaim({ kind: "service", service: "drain cleaning services", offers: true }, facts()).verdict).toBe(
				"match",
			);
			expect(checkClaim({ kind: "service", service: "water heater installation", offers: true }, facts()).verdict).toBe(
				"match",
			);
		});

		it("flags a service the business doesn't offer, and denying one it does", () => {
			expect(checkClaim({ kind: "service", service: "septic tank pumping", offers: true }, facts())).toEqual({
				verdict: "mismatch",
				onRecord: "Doesn't offer septic pumping",
			});
			expect(checkClaim({ kind: "service", service: "drain cleaning", offers: false }, facts()).verdict).toBe(
				"mismatch",
			);
		});

		it("doesn't rule out a broad service for a narrower one the business doesn't offer", () => {
			const record = facts({ services: [], servicesNotOffered: ["commercial plumbing"] });
			expect(checkClaim({ kind: "service", service: "plumbing", offers: true }, record).verdict).toBe("unverified");
		});

		it("leaves a service nobody listed unverified", () => {
			expect(checkClaim({ kind: "service", service: "gas line repair", offers: true }, facts()).verdict).toBe(
				"unverified",
			);
		});
	});

	it("flags a price outside the range on record", () => {
		expect(checkClaim({ kind: "price", service: "drain cleaning", low: 99, high: 199 }, facts()).verdict).toBe("match");
		expect(checkClaim({ kind: "price", service: "drain cleaning", low: 450, high: null }, facts())).toEqual({
			verdict: "mismatch",
			onRecord: "drain cleaning $150–$300",
		});
		expect(checkClaim({ kind: "price", service: "sewer replacement", low: 5000, high: null }, facts()).verdict).toBe(
			"unverified",
		);
	});

	describe("service area", () => {
		const claim: FactClaim = { kind: "service_area", city: "Cary", state: "NC", serves: true };

		it("agrees for a city inside an area or just past its edge", () => {
			expect(checkClaim(claim, facts(), { cityLocation: { lat: 35.7915, lng: -78.7811 } }).verdict).toBe("match");
			expect(checkClaim(claim, facts(), { cityLocation: { lat: 35.8235, lng: -78.8256 } }).verdict).toBe("match");
		});

		it("flags a city far from every area", () => {
			const greensboro = { lat: 36.0726, lng: -79.792 };
			expect(checkClaim(claim, facts(), { cityLocation: greensboro }).verdict).toBe("mismatch");
			expect(checkClaim({ ...claim, serves: false }, facts(), { cityLocation: greensboro }).verdict).toBe("match");
		});

		it("can't tell for a city it couldn't place, or one between near and far", () => {
			expect(checkClaim(claim, facts(), { cityLocation: null }).verdict).toBe("unverified");
			expect(checkClaim(claim, facts(), { cityLocation: { lat: 35.9799, lng: -78.5097 } }).verdict).toBe("unverified");
		});
	});
});

describe("describeClaim", () => {
	it("puts a claim in the report's words", () => {
		expect(describeClaim(hours({ days: ["mon", "tue"], opens: "08:00", closes: "17:30" }))).toBe(
			"Mon, Tue 8:00 AM–5:30 PM",
		);
		expect(describeClaim(hours({ days: ["sun"], open: false }))).toBe("Sun Closed");
		expect(describeClaim({ kind: "price", service: "drain cleaning", low: 150, high: 300 })).toBe(
			"drain cleaning $150–$300",
		);
		expect(describeClaim({ kind: "service_area", city: "Cary", state: "NC", serves: false })).toBe(
			"Doesn't serve Cary, NC",
		);
	});
});
