import type { CanaryVerdict } from "../schema";
import { distanceMeters, type LatLng } from "../service-areas/geo";

const METERS_PER_MILE = 1609.344;

/** Lower case, accents and periods dropped, "Saint" read as "St", so "St. Louis" and "Saint Louis" agree. */
function placeWords(text: string): string {
	return text
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/\./g, "")
		.replace(/\bsaint\b/g, "st")
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
}

/**
 * Whether the probe's answer puts the user in the point's city. Null when there's nothing to judge:
 * no probe, no answer, or a point with no city. An answer that names no city, or says it can't tell,
 * is a miss: the location didn't reach the engine.
 */
export function cityMatch(answer: string | null, city: string | undefined): boolean | null {
	if (!city || answer === null || answer.trim() === "") return null;
	const wanted = placeWords(city);
	if (!wanted) return null;
	return ` ${placeWords(answer)} `.includes(` ${wanted} `);
}

export function median(values: readonly number[]): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function medianMiles(point: LatLng, businesses: readonly LatLng[]): number | null {
	return median(businesses.map((business) => distanceMeters(point, business) / METERS_PER_MILE));
}

/**
 * Passes when the probe puts the user in the point's city, or the businesses the local prompt's answer
 * names lie, at the median, within the area's radius of the point. Unjudged when neither can be told.
 */
export function canaryVerdict(input: {
	cityMatch: boolean | null;
	medianMiles: number | null;
	radiusMeters: number;
}): CanaryVerdict {
	const nearby = input.medianMiles === null ? null : input.medianMiles * METERS_PER_MILE <= input.radiusMeters;
	if (input.cityMatch === true || nearby === true) return "pass";
	if (input.cityMatch === false || nearby === false) return "fail";
	return "unjudged";
}
