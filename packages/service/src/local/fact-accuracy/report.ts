import { db } from "@workspace/lib/db/db";
import { citations, promptRuns, prompts } from "@workspace/lib/db/schema";
import type { FidelityTier } from "@workspace/lib/providers";
import { and, asc, eq, gte, inArray, isNotNull, lt, type SQL, sql } from "drizzle-orm";
import { answerFactClaims, refUsPlaces, runLocations } from "../schema";
import { distanceMeters, type LatLng } from "../service-areas/geo";
import { type CheckContext, checkClaim, describeClaim, type Verdict } from "./compare";
import { brandedPrompt } from "./derive";
import type { FactClaim, FactKind } from "./extract";
import type { BusinessFacts, FactsSource } from "./facts";
import { type LoadApiFacts, loadBusinessFacts } from "./record";

/** Sources shown for a claim whose passage carries no link of its own. */
const CITED_PER_ANSWER = 3;

export interface FactAccuracyScope {
	since?: Date;
	until?: Date;
	/** Only these runs; every run when left out. */
	runIds?: readonly string[];
	model?: string;
	/** Only answers to these prompts; every prompt when left out. */
	promptIds?: readonly string[];
}

export interface CheckedClaim {
	runId: string;
	promptId: string;
	model: string;
	tier: FidelityTier;
	askedAt: string;
	question: string;
	kind: FactKind;
	passage: string;
	claimed: string;
	onRecord: string | null;
	verdict: Verdict;
	/** The link the passage carries, or else the first sources its answer cites. */
	sources: { url: string; title: string | null; inPassage: boolean }[];
}

export interface FactTally {
	claims: number;
	match: number;
	mismatch: number;
	unverified: number;
}

export interface FactAccuracyReport {
	source: FactsSource;
	/** Branded answers in scope whose claims have been listed, whether they make any or not. */
	answers: number;
	total: FactTally;
	byModel: (FactTally & { model: string })[];
	byKind: (FactTally & { kind: FactKind })[];
	/** Mismatches first, then claims nothing on record covers, then matches; newest first within each. */
	claims: CheckedClaim[];
}

const emptyTally = (): FactTally => ({ claims: 0, match: 0, mismatch: 0, unverified: 0 });

function tally<K extends string>(claims: readonly CheckedClaim[], keyOf: (claim: CheckedClaim) => K) {
	const tallies = new Map<K, FactTally>();
	for (const claim of claims) {
		const key = keyOf(claim);
		const counts = tallies.get(key) ?? emptyTally();
		counts.claims++;
		counts[claim.verdict]++;
		tallies.set(key, counts);
	}
	return tallies;
}

const VERDICT_ORDER: Record<Verdict, number> = { mismatch: 0, unverified: 1, match: 2 };

const cityKey = (city: string, state: string | null) => `${city.trim().toLowerCase()}|${state ?? ""}`;

/** Where each city the claims name is: the place of that name (and state) nearest the subject's areas. */
async function placeCities(claims: readonly FactClaim[], facts: BusinessFacts): Promise<Map<string, LatLng>> {
	const named = claims.filter((claim) => claim.kind === "service_area");
	const located = new Map<string, LatLng>();
	if (named.length === 0 || facts.areas.length === 0) return located;
	const names = [...new Set(named.map(({ city }) => city.trim().toLowerCase()))];
	const places = await db
		.select({ name: refUsPlaces.name, state: refUsPlaces.state, lat: refUsPlaces.lat, lng: refUsPlaces.lng })
		.from(refUsPlaces)
		.where(inArray(sql`lower(${refUsPlaces.name})`, names));
	const fromAreas = (point: LatLng) =>
		Math.min(...facts.areas.map((area) => distanceMeters({ lat: area.centerLat, lng: area.centerLng }, point)));
	for (const { city, state } of named) {
		const candidates = places
			.filter((place) => place.name.toLowerCase() === city.trim().toLowerCase())
			.filter((place) => !state || place.state === state)
			.sort((a, b) => fromAreas(a) - fromAreas(b));
		if (candidates[0]) located.set(cityKey(city, state), candidates[0]);
	}
	return located;
}

function contextOf(claim: FactClaim, cities: Map<string, LatLng>): CheckContext {
	if (claim.kind !== "service_area") return {};
	return { cityLocation: cities.get(cityKey(claim.city, claim.state)) ?? null };
}

/**
 * The claims the subject's branded located answers in scope make about it, each checked against
 * what's on record now. Runs in the caller's subject scope.
 */
export async function factAccuracy(
	subjectId: string,
	scope: FactAccuracyScope,
	loadApiFacts?: LoadApiFacts,
): Promise<FactAccuracyReport> {
	const inScope: SQL[] = [];
	if (scope.since) inScope.push(gte(promptRuns.createdAt, scope.since));
	if (scope.until) inScope.push(lt(promptRuns.createdAt, scope.until));
	if (scope.runIds) inScope.push(scope.runIds.length > 0 ? inArray(promptRuns.id, [...scope.runIds]) : sql`false`);
	if (scope.model) inScope.push(eq(promptRuns.model, scope.model));
	if (scope.promptIds)
		inScope.push(scope.promptIds.length > 0 ? inArray(promptRuns.promptId, [...scope.promptIds]) : sql`false`);
	const [facts, [answered], rows] = await Promise.all([
		loadBusinessFacts(subjectId, loadApiFacts),
		db
			.select({ runs: sql<number>`count(*)`.mapWith(Number) })
			.from(runLocations)
			.innerJoin(promptRuns, eq(promptRuns.id, runLocations.runId))
			.innerJoin(prompts, eq(prompts.id, promptRuns.promptId))
			.where(
				and(
					eq(runLocations.subjectId, subjectId),
					isNotNull(runLocations.factClaimsVersion),
					brandedPrompt,
					...inScope,
				),
			),
		db
			.select({
				runId: answerFactClaims.runId,
				promptId: promptRuns.promptId,
				kind: answerFactClaims.kind,
				passage: answerFactClaims.passage,
				sourceUrl: answerFactClaims.sourceUrl,
				claim: answerFactClaims.claim,
				model: promptRuns.model,
				askedAt: promptRuns.createdAt,
				question: prompts.value,
				tier: runLocations.fidelityTier,
			})
			.from(answerFactClaims)
			.innerJoin(promptRuns, eq(promptRuns.id, answerFactClaims.runId))
			.innerJoin(prompts, eq(prompts.id, promptRuns.promptId))
			.innerJoin(runLocations, eq(runLocations.runId, answerFactClaims.runId))
			.where(and(eq(answerFactClaims.subjectId, subjectId), ...inScope))
			.orderBy(asc(answerFactClaims.runId), asc(answerFactClaims.position)),
	]);

	const runIds = [...new Set(rows.map(({ runId }) => runId))];
	const [cities, cited] = await Promise.all([
		placeCities(
			rows.map(({ claim }) => claim),
			facts,
		),
		runIds.length === 0
			? []
			: db
					.select({ runId: citations.promptRunId, url: citations.url, title: citations.title })
					.from(citations)
					.where(inArray(citations.promptRunId, runIds))
					.orderBy(asc(citations.citationIndex)),
	]);

	const claims: CheckedClaim[] = rows.map((row) => {
		const { verdict, onRecord } = checkClaim(row.claim, facts, contextOf(row.claim, cities));
		const answerSources = cited.filter(({ runId }) => runId === row.runId);
		const sources = row.sourceUrl
			? [
					{
						url: row.sourceUrl,
						title: answerSources.find(({ url }) => url === row.sourceUrl)?.title ?? null,
						inPassage: true,
					},
				]
			: answerSources.slice(0, CITED_PER_ANSWER).map(({ url, title }) => ({ url, title, inPassage: false }));
		return {
			runId: row.runId,
			promptId: row.promptId,
			model: row.model,
			tier: row.tier,
			askedAt: row.askedAt.toISOString(),
			question: row.question,
			kind: row.kind,
			passage: row.passage,
			claimed: describeClaim(row.claim),
			onRecord,
			verdict,
			sources,
		};
	});
	claims.sort((a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || b.askedAt.localeCompare(a.askedAt));

	const total = emptyTally();
	for (const claim of claims) {
		total.claims++;
		total[claim.verdict]++;
	}
	return {
		source: facts.source,
		answers: answered?.runs ?? 0,
		total,
		byModel: [...tally(claims, ({ model }) => model)].map(([model, counts]) => ({ model, ...counts })),
		byKind: [...tally(claims, ({ kind }) => kind)].map(([kind, counts]) => ({ kind, ...counts })),
		claims,
	};
}
