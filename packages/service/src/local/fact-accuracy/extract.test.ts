import { describe, expect, it } from "vitest";
import { claimsFrom, type ExtractedClaims } from "./extract";

type RawClaim = ExtractedClaims["claims"][number];

const raw = (claim: Partial<RawClaim>): RawClaim => ({
	kind: "phone",
	passage: "",
	sourceUrl: null,
	affirms: true,
	days: [],
	opens: null,
	closes: null,
	roundTheClock: false,
	phone: null,
	city: null,
	state: null,
	service: null,
	priceLow: null,
	priceHigh: null,
	status: null,
	licenseNumber: null,
	...claim,
});

const ANSWER = `**Acme Plumbing** is licensed by the North Carolina State Board (license #PL-12345).

- **Hours:** Monday–Friday, 8 AM to 5 PM; closed Sundays
- **Phone:** (919) 555-0100
- Serves Raleigh, Cary and Apex [source](https://acme.example/about)`;

describe("claimsFrom", () => {
	it("keeps claims whose passage is the answer's own words, however it's formatted", () => {
		const claims = claimsFrom(
			{
				claims: [
					raw({ kind: "phone", passage: "Phone: (919) 555-0100", phone: "(919) 555-0100" }),
					raw({
						kind: "licensed",
						passage: "Acme Plumbing is licensed by the North Carolina State Board (license #PL-12345)",
						licenseNumber: "PL-12345",
					}),
				],
			},
			ANSWER,
			[],
		);
		expect(claims.map(({ claim }) => claim)).toEqual([
			{ kind: "phone", phone: "+19195550100" },
			{ kind: "licensed", licensed: true, licenseNumber: "PL-12345" },
		]);
		expect(claims.map(({ position }) => position)).toEqual([1, 2]);
	});

	it("drops a claim whose passage the answer doesn't contain", () => {
		const claims = claimsFrom(
			{ claims: [raw({ kind: "insured", passage: "Acme Plumbing is fully insured." })] },
			ANSWER,
			[],
		);
		expect(claims).toEqual([]);
	});

	it("drops claims missing what they claim", () => {
		const claims = claimsFrom(
			{
				claims: [
					raw({ kind: "phone", passage: "Phone: (919) 555-0100", phone: "555" }),
					raw({ kind: "service_area", passage: "Serves Raleigh, Cary and Apex", city: " " }),
					raw({ kind: "hours", passage: "Monday–Friday, 8 AM to 5 PM", opens: "8am" }),
				],
			},
			ANSWER,
			[],
		);
		expect(claims).toEqual([]);
	});

	it("reads hours as days and 24-hour times, and closed days as closed", () => {
		const claims = claimsFrom(
			{
				claims: [
					raw({
						kind: "hours",
						passage: "Monday–Friday, 8 AM to 5 PM",
						days: ["fri", "mon", "tue", "wed", "thu"],
						opens: "8:00",
						closes: "17:00",
					}),
					raw({ kind: "hours", passage: "closed Sundays", days: ["sun"], affirms: false }),
				],
			},
			ANSWER,
			[],
		);
		expect(claims.map(({ claim }) => claim)).toEqual([
			{
				kind: "hours",
				days: ["mon", "tue", "wed", "thu", "fri"],
				open: true,
				opens: "08:00",
				closes: "17:00",
				roundTheClock: false,
			},
			{ kind: "hours", days: ["sun"], open: false, opens: null, closes: null, roundTheClock: false },
		]);
	});

	it("keeps a passage's link only when the answer gives it", () => {
		const claims = claimsFrom(
			{
				claims: [
					raw({
						kind: "service_area",
						passage: "Serves Raleigh, Cary and Apex",
						city: "Cary",
						state: "nc",
						sourceUrl: "https://acme.example/about",
					}),
					raw({
						kind: "service_area",
						passage: "Serves Raleigh, Cary and Apex",
						city: "Apex",
						sourceUrl: "https://made-up.example/",
					}),
				],
			},
			ANSWER,
			[],
		);
		expect(claims.map(({ sourceUrl, claim }) => ({ sourceUrl, claim }))).toEqual([
			{
				sourceUrl: "https://acme.example/about",
				claim: { kind: "service_area", city: "Cary", state: "NC", serves: true },
			},
			{ sourceUrl: null, claim: { kind: "service_area", city: "Apex", state: null, serves: true } },
		]);
	});

	it("lists a repeated claim once", () => {
		const phone = raw({ kind: "phone", passage: "Phone: (919) 555-0100", phone: "919-555-0100" });
		expect(claimsFrom({ claims: [phone, phone] }, ANSWER, [])).toHaveLength(1);
	});
});
