import { db } from "@workspace/lib/db/db";
import type { ModelConfig, Provider } from "@workspace/lib/providers";
import { extractorFor, extractRun } from "@workspace/lib/text-extraction";
import { estimateRunCostUsd } from "@workspace/lib/usage";
import { and, eq, sql } from "drizzle-orm";
import { PLACES_SKU_COST_USD, type PlacesProvider } from "../../providers/places";
import { parseAnswerBusinesses } from "../answer-businesses/parse";
import { LocationNotHonouredError, type LocationRequest, providerOptionsFor, runCost } from "../locations/route";
import type { Extract } from "../named-businesses/derive";
import { extractionPrompt, type NamedBusiness, namedBusinessesFrom } from "../named-businesses/extract";
import { sameBusinessName } from "../named-businesses/names";
import { searchQuery } from "../named-businesses/resolve";
import { PLACES_CALLS_PER_DAY, placesCallsToday, recordPlacesUsage } from "../places/usage";
import { type CanaryCard, type LocationCanary, locationCanaries } from "../schema";
import type { LatLng } from "../service-areas/geo";
import { assertVendorRunning, VendorStoppedError } from "../vendor-spend/stops";
import { MAX_CANARY_ATTEMPTS, PLACES_LOOKUPS_PER_CANARY } from "./constants";
import { canaryVerdict, cityMatch, medianMiles } from "./score";
import { recordCanaryRun } from "./usage";

export interface CanaryDeps {
	getProvider: (id: string) => Provider;
	/** Lists the businesses an answer names. Without it, only the cards the vendor placed count. */
	extract: Extract | null;
	/** Places the businesses the vendor didn't. Without it, only the vendor's cards count. */
	places: PlacesProvider | null;
}

export type CanaryOutcome = "complete" | "failed" | "settled";

const configOf = (canary: LocationCanary): ModelConfig => ({
	model: canary.model,
	provider: canary.provider,
	webSearch: canary.webSearchEnabled,
	...(canary.version ? { version: canary.version } : {}),
});

const addCost = (usd: number) => sql`${locationCanaries.costUsd} + ${usd.toFixed(6)}::numeric`;

interface Answer {
	text: string | null;
	cards: CanaryCard[];
	costUsd: number;
}

/** One run on the canary's route, its cost recorded as usage whether it answers or not. */
async function ask(canary: LocationCanary, provider: Provider, prompt: string): Promise<Answer> {
	const config = configOf(canary);
	const request: LocationRequest = { location: canary.location, tier: canary.fidelityTier };
	const options = providerOptionsFor(provider, config, request);
	await assertVendorRunning(config.provider);
	let result: Awaited<ReturnType<Provider["run"]>>;
	try {
		result = await provider.run(config.model, prompt, options);
	} catch (error) {
		const estimate = estimateRunCostUsd(config.provider, config.webSearch);
		await recordCanaryRun({ subjectId: canary.subjectId, config, failed: true, costUsd: estimate });
		if (estimate !== null) {
			await db
				.update(locationCanaries)
				.set({ costUsd: addCost(estimate) })
				.where(eq(locationCanaries.id, canary.id));
		}
		throw error;
	}
	const cost = runCost(config, result)?.usd ?? null;
	await recordCanaryRun({ subjectId: canary.subjectId, config, failed: false, costUsd: cost });
	const { textContent } = extractRun(result.rawOutput, extractorFor(config));
	const cards = parseAnswerBusinesses(result.rawOutput, config.provider).flatMap((card) =>
		card.latitude === null || card.longitude === null
			? []
			: [{ name: card.name, latitude: card.latitude, longitude: card.longitude }],
	);
	return { text: textContent, cards, costUsd: cost ?? 0 };
}

/** Asks whatever the canary hasn't had answered yet, saving each answer as it comes, so a retry never pays twice. */
async function askAll(canary: LocationCanary, provider: Provider): Promise<LocationCanary> {
	let current = canary;
	if (current.probePrompt && !current.probeAskedAt) {
		const answer = await ask(current, provider, current.probePrompt);
		[current] = await db
			.update(locationCanaries)
			.set({ probeAnswer: answer.text, probeAskedAt: new Date(), costUsd: addCost(answer.costUsd) })
			.where(eq(locationCanaries.id, current.id))
			.returning();
	}
	if (!current.localAskedAt) {
		const answer = await ask(current, provider, current.localPrompt);
		[current] = await db
			.update(locationCanaries)
			.set({
				localAnswer: answer.text,
				localCards: answer.cards,
				localAskedAt: new Date(),
				costUsd: addCost(answer.costUsd),
			})
			.where(eq(locationCanaries.id, current.id))
			.returning();
	}
	return current;
}

/**
 * Finds on Google the businesses the answer names that the vendor didn't place, near the point,
 * a few per canary. Their coordinates are only used here, never stored.
 */
async function placeNamed(
	canary: LocationCanary,
	places: PlacesProvider,
	named: readonly NamedBusiness[],
	now: Date,
): Promise<{ placed: LatLng[]; costUsd: number }> {
	const result = { placed: [] as LatLng[], costUsd: 0 };
	const left = PLACES_CALLS_PER_DAY - (await placesCallsToday(canary.subjectId, now));
	const bias = { lat: canary.location.latitude, lng: canary.location.longitude, radiusMeters: canary.radiusMeters };
	for (const business of named.slice(0, Math.max(0, Math.min(PLACES_LOOKUPS_PER_CANARY, left)))) {
		const response = await places.searchText(searchQuery(business), bias);
		result.costUsd += PLACES_SKU_COST_USD[response.sku];
		const candidates = await recordPlacesUsage(canary.subjectId, response);
		const match = candidates.find(
			(candidate) =>
				candidate.lat !== null &&
				candidate.lng !== null &&
				sameBusinessName(candidate.name, business.name) &&
				(business.phone === null || candidate.phone === business.phone),
		);
		if (match?.lat != null && match.lng != null) result.placed.push({ lat: match.lat, lng: match.lng });
	}
	return result;
}

async function score(canary: LocationCanary, deps: CanaryDeps, now: Date): Promise<void> {
	const cards = canary.localCards ?? [];
	const answer = canary.localAnswer?.trim() ? canary.localAnswer : null;
	const listed =
		deps.extract && answer ? namedBusinessesFrom((await deps.extract(extractionPrompt(answer))).object) : [];
	const unplaced = listed.filter((business) => !cards.some((card) => sameBusinessName(card.name, business.name)));
	const looked = deps.places && unplaced.length > 0 ? await placeNamed(canary, deps.places, unplaced, now) : null;
	const placed = [...cards.map((card) => ({ lat: card.latitude, lng: card.longitude })), ...(looked?.placed ?? [])];

	const matched = canary.probePrompt ? cityMatch(canary.probeAnswer, canary.location.city) : null;
	const miles = medianMiles({ lat: canary.location.latitude, lng: canary.location.longitude }, placed);
	await db
		.update(locationCanaries)
		.set({
			status: "complete",
			cityMatch: matched,
			businessesNamed: cards.length + unplaced.length,
			businessesPlaced: placed.length,
			medianMiles: miles,
			verdict: canaryVerdict({ cityMatch: matched, medianMiles: miles, radiusMeters: canary.radiusMeters }),
			costUsd: addCost(looked?.costUsd ?? 0),
			lastError: null,
			completedAt: now,
		})
		.where(and(eq(locationCanaries.id, canary.id), eq(locationCanaries.status, "pending")));
}

async function fail(canaryId: string, error: string, now: Date): Promise<void> {
	await db
		.update(locationCanaries)
		.set({ status: "failed", lastError: error.slice(0, 2000), completedAt: now })
		.where(and(eq(locationCanaries.id, canaryId), eq(locationCanaries.status, "pending")));
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Asks the canary's prompts on its route and scores the answers. A failure that a retry could fix is
 * recorded and thrown for the queue to retry; one that can't (a refused location, a stopped vendor,
 * the last attempt) fails the canary, which then counts as neither a pass nor a fail. Runs in the
 * canary's subject scope.
 */
export async function runCanary(canaryId: string, deps: CanaryDeps, now = new Date()): Promise<CanaryOutcome> {
	const [canary] = await db
		.update(locationCanaries)
		.set({ attempts: sql`${locationCanaries.attempts} + 1` })
		.where(and(eq(locationCanaries.id, canaryId), eq(locationCanaries.status, "pending")))
		.returning();
	if (!canary) return "settled";
	if (canary.attempts > MAX_CANARY_ATTEMPTS) {
		await fail(canary.id, `Gave up after ${MAX_CANARY_ATTEMPTS} attempts`, now);
		return "failed";
	}
	try {
		const answered = await askAll(canary, deps.getProvider(canary.provider));
		await score(answered, deps, now);
		return "complete";
	} catch (error) {
		const final =
			error instanceof LocationNotHonouredError ||
			error instanceof VendorStoppedError ||
			canary.attempts >= MAX_CANARY_ATTEMPTS;
		if (final) {
			await fail(canary.id, message(error), now);
			return "failed";
		}
		await db
			.update(locationCanaries)
			.set({ lastError: message(error).slice(0, 2000) })
			.where(eq(locationCanaries.id, canary.id));
		throw error;
	}
}
