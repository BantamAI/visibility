import {
	brands,
	citations,
	organization,
	promptRuns,
	prompts,
	runExtractions,
	usageEvents,
} from "@workspace/lib/db/schema";
import { createOwnerDb } from "@workspace/lib/test/integration/owner-db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	answerFactClaims,
	businessContacts,
	refUsPlaces,
	runLocations,
	subjectServiceAreas,
	subjectServices,
} from "../schema";
import { withSubject } from "../tenancy";
import { CLAIMS_USAGE_EVENT, type ExtractClaims, extractFactClaims } from "./derive";
import { type ExtractedClaims, FACT_CLAIMS_VERSION } from "./extract";
import { type FactsInput, SubjectFactsError, saveEnteredFacts } from "./record";
import { factAccuracy } from "./report";

const ORG = "fact-accuracy-test-org";
const S = "fact-accuracy-test-s";
const CARY = "fact-accuracy-test-cary";
const SOURCE = "https://directory.example/oak-city-plumbing";

const owner = createOwnerDb();

const ANSWER = `Oak City Plumbing is a licensed plumber in Raleigh.

- Hours: Monday–Friday, 7 AM to 6 PM
- Phone: (919) 555-0199
- They serve Cary and Garner
- They offer drain cleaning`;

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

const prompted: string[] = [];
const extractor: ExtractClaims = async (prompt) => {
	prompted.push(prompt);
	return {
		modelVersion: "test-model",
		object: {
			claims: [
				raw({ kind: "licensed", passage: "Oak City Plumbing is a licensed plumber in Raleigh." }),
				raw({
					kind: "hours",
					passage: "Hours: Monday–Friday, 7 AM to 6 PM",
					days: ["mon", "tue", "wed", "thu", "fri"],
					opens: "07:00",
					closes: "18:00",
				}),
				raw({ kind: "phone", passage: "Phone: (919) 555-0199", phone: "(919) 555-0199", sourceUrl: SOURCE }),
				raw({ kind: "service_area", passage: "They serve Cary and Garner", city: "Cary", state: "NC" }),
				raw({ kind: "service", passage: "They offer drain cleaning", service: "drain cleaning" }),
				raw({ kind: "insured", passage: "Oak City Plumbing is fully insured." }),
			],
		},
	};
};

const FACTS: FactsInput = {
	hours: {
		mon: [{ opens: "08:00", closes: "17:00" }],
		tue: [{ opens: "08:00", closes: "17:00" }],
		wed: [{ opens: "08:00", closes: "17:00" }],
		thu: [{ opens: "08:00", closes: "17:00" }],
		fri: [{ opens: "08:00", closes: "17:00" }],
	},
	emergency24h: true,
	otherPhones: [],
	licensed: true,
	licenseNumbers: [],
	insured: null,
	status: "operating",
	otherServices: [],
	servicesNotOffered: [],
	prices: [],
	updatedBy: "staff",
};

async function saveRun(promptId: string, text: string): Promise<string> {
	const [run] = await owner
		.insert(promptRuns)
		.values({
			promptId,
			brandId: S,
			model: "google-ai-mode",
			provider: "dataforseo",
			version: "test",
			webSearchEnabled: true,
			rawOutput: {},
		})
		.returning({ id: promptRuns.id });
	await owner.insert(runExtractions).values({ runId: run.id, textContent: text });
	await owner.insert(runLocations).values({
		runId: run.id,
		subjectId: S,
		pointId: crypto.randomUUID(),
		requestedLocation: {
			pointId: "p",
			latitude: 35.78,
			longitude: -78.64,
			country: "US",
			timezone: "America/New_York",
		},
		locationMethod: "geo_coordinate",
		fidelityTier: "T1",
	});
	await owner.insert(citations).values({
		promptRunId: run.id,
		promptId,
		brandId: S,
		model: "google-ai-mode",
		url: SOURCE,
		domain: "directory.example",
		title: "Oak City Plumbing",
		citationIndex: 0,
		createdAt: new Date(),
	});
	return run.id;
}

const extract = () => withSubject(S, () => extractFactClaims(extractor, S, 10));
const report = () =>
	withSubject(S, () =>
		factAccuracy(S, { since: new Date(Date.now() - 86_400_000), until: new Date(Date.now() + 60_000) }),
	);

async function cleanUp() {
	await owner.delete(refUsPlaces).where(eq(refUsPlaces.geoid, CARY));
	await owner.delete(usageEvents).where(eq(usageEvents.brandId, S));
	await owner.delete(citations).where(eq(citations.brandId, S));
	await owner.delete(promptRuns).where(eq(promptRuns.brandId, S));
	await owner.delete(prompts).where(eq(prompts.brandId, S));
	await owner.delete(brands).where(eq(brands.id, S));
	await owner.delete(organization).where(eq(organization.id, ORG));
}

let branded: string;
let unbranded: string;

beforeAll(async () => {
	await cleanUp();
	await owner.insert(organization).values({ id: ORG, name: "Fact Accuracy Test", slug: ORG, createdAt: new Date() });
	await owner
		.insert(brands)
		.values({ id: S, name: "Oak City Plumbing", website: "https://oakcity.example", organizationId: ORG });
	const [brandedPrompt, unbrandedPrompt] = await owner
		.insert(prompts)
		.values([
			{ brandId: S, value: "Is Oak City Plumbing in Raleigh, NC licensed?", systemTags: ["branded"] },
			{ brandId: S, value: "best plumber near me", systemTags: ["unbranded"] },
		])
		.returning({ id: prompts.id });
	await owner.insert(subjectServiceAreas).values({
		subjectId: S,
		name: "Raleigh",
		centerLat: 35.7796,
		centerLng: -78.6382,
		radiusMeters: 16000,
		isPrimary: true,
		timezone: "America/New_York",
	});
	await owner.insert(businessContacts).values({
		subjectId: S,
		phone: "+19195550100",
		address: "1 Main St, Raleigh, NC 27601",
		updatedBy: "staff",
	});
	await owner.insert(subjectServices).values({ subjectId: S, name: "plumber", jobs: ["drain cleaning"] });
	await owner.insert(refUsPlaces).values({
		geoid: CARY,
		name: "Cary",
		state: "NC",
		lat: 35.7915,
		lng: -78.7811,
		landAreaM2: 1,
		vintage: 2024,
	});
	await withSubject(S, () => saveEnteredFacts(S, FACTS));
	branded = await saveRun(brandedPrompt.id, ANSWER);
	unbranded = await saveRun(unbrandedPrompt.id, ANSWER);
});

afterAll(async () => {
	await cleanUp();
	await owner.$client.end();
});

describe("fact accuracy", () => {
	it("lists the claims of branded answers only, keeping only passages the answer contains", async () => {
		expect(await extract()).toEqual({ extracted: 1, failed: [] });
		expect(prompted).toHaveLength(1);
		expect(prompted[0]).toContain("1 Main St, Raleigh, NC 27601");

		const stored = await owner
			.select({ runId: answerFactClaims.runId, kind: answerFactClaims.kind, subjectId: answerFactClaims.subjectId })
			.from(answerFactClaims)
			.where(inArray(answerFactClaims.runId, [branded, unbranded]));
		expect(stored.map(({ kind }) => kind).sort()).toEqual(["hours", "licensed", "phone", "service", "service_area"]);
		expect(stored.every(({ runId, subjectId }) => runId === branded && subjectId === S)).toBe(true);

		const [version] = await owner
			.select({ version: runLocations.factClaimsVersion })
			.from(runLocations)
			.where(eq(runLocations.runId, branded));
		expect(version.version).toBe(FACT_CLAIMS_VERSION);

		const usage = await owner.select().from(usageEvents).where(eq(usageEvents.eventType, CLAIMS_USAGE_EVENT));
		expect(usage.filter(({ brandId }) => brandId === S)).toHaveLength(1);
		expect(await extract()).toEqual({ extracted: 0, failed: [] });
	});

	it("shows each mismatch with its engine, passage and source", async () => {
		const checked = await report();
		expect(checked.answers).toBe(1);
		expect(checked.total).toEqual({ claims: 5, match: 3, mismatch: 2, unverified: 0 });
		expect(checked.claims.slice(0, 2)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					verdict: "mismatch",
					kind: "phone",
					model: "google-ai-mode",
					tier: "T1",
					passage: "Phone: (919) 555-0199",
					claimed: "+19195550199",
					onRecord: "+19195550100",
					sources: [{ url: SOURCE, title: "Oak City Plumbing", inPassage: true }],
				}),
				expect.objectContaining({
					verdict: "mismatch",
					kind: "hours",
					onRecord: expect.stringContaining("Mon 8:00 AM–5:00 PM"),
					sources: [{ url: SOURCE, title: "Oak City Plumbing", inPassage: false }],
				}),
			]),
		);
		expect(checked.byModel).toEqual([{ model: "google-ai-mode", claims: 5, match: 3, mismatch: 2, unverified: 0 }]);
	});

	it("checks past answers against facts entered later", async () => {
		await withSubject(S, () =>
			saveEnteredFacts(S, { ...FACTS, otherPhones: ["919-555-0199"], servicesNotOffered: ["drain cleaning"] }),
		);
		const checked = await report();
		expect(checked.claims.find(({ kind }) => kind === "phone")?.verdict).toBe("match");
		expect(checked.claims.find(({ kind }) => kind === "service")?.verdict).toBe("mismatch");
	});

	it("refuses facts it can't check against", async () => {
		await expect(
			withSubject(S, () => saveEnteredFacts(S, { ...FACTS, hours: { mon: [{ opens: "17:00", closes: "08:00" }] } })),
		).rejects.toThrow(SubjectFactsError);
		await expect(withSubject(S, () => saveEnteredFacts(S, { ...FACTS, otherPhones: ["555"] }))).rejects.toThrow(
			SubjectFactsError,
		);
	});
});
