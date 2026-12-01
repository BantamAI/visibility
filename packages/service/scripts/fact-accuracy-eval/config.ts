import type { RunLocation } from "@workspace/lib/providers/types";
import type { ExtractedClaim } from "../../src/local/fact-accuracy/extract";
import type { BusinessFacts } from "../../src/local/fact-accuracy/facts";
import type { LatLng } from "../../src/local/service-areas/geo";

export type BusinessId = "parrish" | "swift" | "plumbline" | "applewood" | "beequick" | "lacassa";

export interface EvalBusiness {
	id: BusinessId;
	name: string;
	city: string;
	region: string;
	timezone: string;
	center: LatLng;
	/** The service area staff would draw around the cities the business's site lists. */
	radiusMeters: number;
}

/** Plumbers from the SP5-L areas, two per area, so answers about namesakes elsewhere turn up. */
export const BUSINESSES: readonly EvalBusiness[] = [
	{
		id: "parrish",
		name: "William Parrish Plumbing",
		city: "Raleigh",
		region: "NC",
		timezone: "America/New_York",
		center: { lat: 35.7796, lng: -78.6382 },
		radiusMeters: 32187,
	},
	{
		id: "swift",
		name: "Swift Brothers Plumbing",
		city: "Raleigh",
		region: "NC",
		timezone: "America/New_York",
		center: { lat: 35.7796, lng: -78.6382 },
		radiusMeters: 64374,
	},
	{
		id: "plumbline",
		name: "Plumbline Services",
		city: "Denver",
		region: "CO",
		timezone: "America/Denver",
		center: { lat: 39.7392, lng: -104.9903 },
		radiusMeters: 48280,
	},
	{
		id: "applewood",
		name: "Applewood Plumbing, Heating & Electric",
		city: "Denver",
		region: "CO",
		timezone: "America/Denver",
		center: { lat: 39.7392, lng: -104.9903 },
		radiusMeters: 40234,
	},
	{
		id: "beequick",
		name: "Bee Quick Plumbing & Sewer",
		city: "Naperville",
		region: "IL",
		timezone: "America/Chicago",
		center: { lat: 41.7508, lng: -88.1535 },
		radiusMeters: 40234,
	},
	{
		id: "lacassa",
		name: "Lacassa Plumbing",
		city: "Naperville",
		region: "IL",
		timezone: "America/Chicago",
		center: { lat: 41.7508, lng: -88.1535 },
		radiusMeters: 24140,
	},
];

/** The two branded prompts the templates generate, and one a person might add to ask about the rest. */
export const PROMPTS = [
	{ id: "licensed", text: (b: EvalBusiness) => `Is ${b.name} in ${b.city}, ${b.region} licensed?` },
	{ id: "hours", text: (b: EvalBusiness) => `What are the hours for ${b.name} in ${b.city}, ${b.region}?` },
	{
		id: "about",
		text: (b: EvalBusiness) =>
			`What services does ${b.name} in ${b.city}, ${b.region} offer, what areas does it serve, and what does it charge?`,
	},
] as const;

export const ROUTES = [
	{ id: "google-ai-mode:dataforseo", engine: "google-ai-mode", provider: "dataforseo" },
	{ id: "claude:anthropic-api", engine: "claude", provider: "anthropic-api" },
] as const;

export const location = (b: EvalBusiness): RunLocation => ({
	pointId: `${b.id}-c`,
	latitude: b.center.lat,
	longitude: b.center.lng,
	city: b.city,
	region: b.region,
	country: "US",
	timezone: b.timezone,
});

export interface Answer {
	id: string;
	business: BusinessId;
	route: string;
	engine: string;
	prompt: string;
	text: string;
	citations: string[];
	ranAt: string;
}

/** A claim's hand label: whether the business's own site contradicts it. */
export type Truth = "wrong" | "right" | "unknown";

export interface LabelledClaim extends ExtractedClaim {
	id: string;
	answer: string;
	/** Where the claim's city is, for a service area claim, from the Census places table. */
	cityLocation?: LatLng | null;
	truth: Truth | "proposed";
	note: string;
}

/** What each business's own site says, as staff would enter it; its service area comes from `BUSINESSES`. */
export type EvalFacts = Record<BusinessId, Omit<BusinessFacts, "source" | "areas"> & { sources: string[] }>;
