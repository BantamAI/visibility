import { NEAR_AREA_FACTOR } from "../local-mentions/near";
import { distanceMeters, insideArea, type LatLng } from "../service-areas/geo";
import type { FactClaim } from "./extract";
import {
	type BusinessFacts,
	DAY_NAMES,
	displayIntervals,
	displayPrice,
	displayTime,
	minutesOf,
	type OpenInterval,
	type OperatingStatus,
	WEEKDAYS,
	type Weekday,
} from "./facts";

export type Verdict = "match" | "mismatch" | "unverified";

export interface Checked {
	verdict: Verdict;
	/** What the subject's record says, for a claim it can be checked against. */
	onRecord: string | null;
}

const unverified: Checked = { verdict: "unverified", onRecord: null };
const checked = (agrees: boolean, onRecord: string): Checked => ({
	verdict: agrees ? "match" : "mismatch",
	onRecord,
});

/**
 * A city the answer names is clearly served inside an area or just past its edge, where a business
 * serving the area still works, and clearly not served well beyond that. In between can't be told.
 */
const SERVED_OUTSIDE_FACTOR = 2;

export interface CheckContext {
	/** Where the claim's city is; null when it couldn't be placed. */
	cityLocation?: LatLng | null;
}

const STATUS_NAMES: Record<OperatingStatus, string> = {
	operating: "Operating",
	temporarily_closed: "Temporarily closed",
	permanently_closed: "Permanently closed",
};

const STOPWORDS = new Set(["and", "or", "of", "the", "a", "an", "for", "service", "services"]);

/** Words of a service name, singular, so "Drain Cleaning Services" and "drain cleaning" agree. */
function serviceWords(service: string): Set<string> {
	return new Set(
		service
			.toLowerCase()
			.replace(/&/g, " and ")
			.split(/[^\p{L}\p{N}]+/u)
			.filter((word) => word && !STOPWORDS.has(word))
			.map((word) => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word)),
	);
}

const covers = (outer: Set<string>, inner: Set<string>) =>
	inner.size > 0 && [...inner].every((word) => outer.has(word));

/** The record's service is the claim's, or a broader or narrower name for the same work. */
export function sameService(claimed: string, recorded: string): boolean {
	const a = serviceWords(claimed);
	const b = serviceWords(recorded);
	return covers(a, b) || covers(b, a);
}

/** A service the record rules out, named at least as specifically as the record names it. */
const ruledOut = (claimed: string, notOffered: string) => covers(serviceWords(claimed), serviceWords(notOffered));

function checkService(claim: Extract<FactClaim, { kind: "service" }>, facts: BusinessFacts): Checked {
	const excluded = facts.servicesNotOffered.find((service) => ruledOut(claim.service, service));
	if (excluded) return checked(!claim.offers, `Doesn't offer ${excluded}`);
	const offered = facts.services.find((service) => sameService(claim.service, service));
	if (offered) return checked(claim.offers, `Offers ${offered}`);
	return unverified;
}

const roundTheClock = (hours: BusinessFacts["hours"]) =>
	hours !== null &&
	WEEKDAYS.every((day) => hours[day].some(({ opens, closes }) => opens === "00:00" && closes === "24:00"));

function dayRuns(days: readonly Weekday[], hours: NonNullable<BusinessFacts["hours"]>): string {
	return days.map((day) => `${DAY_NAMES[day]} ${displayIntervals(hours[day])}`).join("; ");
}

/** The times the answer gives agree with a day's first opening and last closing. */
function sameTimes(day: readonly OpenInterval[], opens: string | null, closes: string | null): boolean {
	if (day.length === 0) return false;
	const first = minutesOf(day[0].opens);
	const last = minutesOf(day[day.length - 1].closes);
	return (opens === null || minutesOf(opens) === first) && (closes === null || minutesOf(closes) === last);
}

function checkHours(claim: Extract<FactClaim, { kind: "hours" }>, facts: BusinessFacts): Checked {
	const { hours } = facts;
	if (claim.roundTheClock) {
		if (facts.emergency24h === true || roundTheClock(hours)) return checked(true, "Open 24 hours");
		if (facts.emergency24h === false && hours) return checked(false, dayRuns(WEEKDAYS, hours));
		return unverified;
	}
	if (!hours) return unverified;
	if (!claim.open) {
		if (claim.days.length === 0) return unverified;
		return checked(
			claim.days.every((day) => hours[day].length === 0),
			dayRuns(claim.days, hours),
		);
	}
	if (claim.days.length === 0) {
		const openDays = WEEKDAYS.filter((day) => hours[day].length > 0);
		if (openDays.length === 0) return checked(false, "Closed every day");
		return checked(
			openDays.some((day) => sameTimes(hours[day], claim.opens, claim.closes)),
			dayRuns(openDays, hours),
		);
	}
	return checked(
		claim.days.every((day) => sameTimes(hours[day], claim.opens, claim.closes)),
		dayRuns(claim.days, hours),
	);
}

function checkServiceArea(
	claim: Extract<FactClaim, { kind: "service_area" }>,
	facts: BusinessFacts,
	city: LatLng | null | undefined,
): Checked {
	if (!city || facts.areas.length === 0) return unverified;
	const names = facts.areas.map(({ name }) => name).join(", ");
	const distances = facts.areas.map((area) => ({
		area,
		ratio: distanceMeters({ lat: area.centerLat, lng: area.centerLng }, city) / area.radiusMeters,
	}));
	const served = distances.some(({ area, ratio }) => insideArea(city, area) || ratio <= NEAR_AREA_FACTOR);
	if (served) return checked(claim.serves, `Serves ${names}`);
	if (distances.every(({ ratio }) => ratio > SERVED_OUTSIDE_FACTOR)) return checked(!claim.serves, `Serves ${names}`);
	return unverified;
}

/** Boards and directories prefix the same number differently ("L.15210", "15210"), so only its digits count. */
const licenseKey = (license: string) => license.replace(/\D/g, "").replace(/^0+/, "");

function checkLicensed(claim: Extract<FactClaim, { kind: "licensed" }>, facts: BusinessFacts): Checked {
	if (facts.licensed === null) return unverified;
	const numbers = facts.licenseNumbers.length > 0 ? ` (${facts.licenseNumbers.join(", ")})` : "";
	const onRecord = `${facts.licensed ? "Licensed" : "Not licensed"}${numbers}`;
	if (claim.licensed !== facts.licensed) return checked(false, onRecord);
	const wanted = claim.licenseNumber && licenseKey(claim.licenseNumber);
	// A business holds licenses its record may not list, in other trades and states, so a number not on
	// record is no evidence the answer is wrong.
	if (wanted && !facts.licenseNumbers.some((license) => licenseKey(license) === wanted)) return unverified;
	return checked(true, onRecord);
}

function checkPrice(claim: Extract<FactClaim, { kind: "price" }>, facts: BusinessFacts): Checked {
	const service = claim.service;
	const prices = service
		? facts.prices.filter((price) => sameService(service, price.service))
		: facts.prices.length === 1
			? facts.prices
			: [];
	if (prices.length === 0) return unverified;
	const high = claim.high ?? claim.low;
	const overlaps = prices.some((price) => claim.low <= (price.high ?? price.low) && high >= price.low);
	return checked(overlaps, prices.map((price) => `${price.service} ${displayPrice(price)}`).join("; "));
}

/** Whether the subject's record agrees with a claim an answer makes about it. */
export function checkClaim(claim: FactClaim, facts: BusinessFacts, context: CheckContext = {}): Checked {
	switch (claim.kind) {
		case "phone":
			if (facts.phones.length === 0) return unverified;
			return checked(facts.phones.includes(claim.phone), facts.phones.join(", "));
		case "hours":
			return checkHours(claim, facts);
		case "service_area":
			return checkServiceArea(claim, facts, context.cityLocation);
		case "service":
			return checkService(claim, facts);
		case "licensed":
			return checkLicensed(claim, facts);
		case "insured":
			if (facts.insured === null) return unverified;
			return checked(claim.insured === facts.insured, facts.insured ? "Insured" : "Not insured");
		case "status":
			if (facts.status === null) return unverified;
			return checked(claim.status === facts.status, STATUS_NAMES[facts.status]);
		case "price":
			return checkPrice(claim, facts);
	}
}

function describeHours(claim: Extract<FactClaim, { kind: "hours" }>): string {
	if (claim.roundTheClock) return "Open 24 hours";
	const days = claim.days.length > 0 ? `${claim.days.map((day) => DAY_NAMES[day]).join(", ")} ` : "";
	if (!claim.open) return `${days}Closed`;
	if (claim.opens && claim.closes) return `${days}${displayIntervals([{ opens: claim.opens, closes: claim.closes }])}`;
	if (claim.opens) return `${days}From ${displayTime(claim.opens)}`;
	if (claim.closes) return `${days}Until ${displayTime(claim.closes)}`;
	return `${days}Open`;
}

/** What the claim says, in the words the report shows beside what's on record. */
export function describeClaim(claim: FactClaim): string {
	switch (claim.kind) {
		case "phone":
			return claim.phone;
		case "hours":
			return describeHours(claim);
		case "service_area":
			return `${claim.serves ? "Serves" : "Doesn't serve"} ${claim.city}${claim.state ? `, ${claim.state}` : ""}`;
		case "service":
			return `${claim.offers ? "Offers" : "Doesn't offer"} ${claim.service}`;
		case "licensed":
			return `${claim.licensed ? "Licensed" : "Not licensed"}${claim.licenseNumber ? ` (${claim.licenseNumber})` : ""}`;
		case "insured":
			return claim.insured ? "Insured" : "Not insured";
		case "status":
			return STATUS_NAMES[claim.status];
		case "price":
			return `${claim.service ? `${claim.service} ` : ""}${displayPrice(claim)}`;
	}
}
