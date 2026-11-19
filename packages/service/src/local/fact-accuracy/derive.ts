import { db } from "@workspace/lib/db/db";
import { brands, citations, promptRuns, prompts, runExtractions, usageEvents } from "@workspace/lib/db/schema";
import type { StructuredResearchResult } from "@workspace/lib/providers";
import { and, desc, eq, gte, inArray, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import { answerFactClaims, businessContacts, runLocations } from "../schema";
import {
	type ClaimSubject,
	claimsFrom,
	claimsPrompt,
	type ExtractedClaim,
	type ExtractedClaims,
	FACT_CLAIMS_VERSION,
} from "./extract";

export const CLAIMS_USAGE_EVENT = "fact_claims_extraction";

/** Branded prompts are a few per subject, so a day's answers are far fewer than this. */
export const CLAIM_EXTRACTIONS_PER_DAY = 500;

const CONCURRENCY = 4;

export type ExtractClaims = (prompt: string) => Promise<StructuredResearchResult<ExtractedClaims>>;

const BAD_OUTPUT = new Set([
	"AI_NoObjectGeneratedError",
	"AI_TypeValidationError",
	"AI_JSONParseError",
	"ZodError",
	"SyntaxError",
]);

/** Elmo's effective branded status, where a user tag overrides the system's. */
export const brandedPrompt: SQL = sql`CASE
	WHEN 'branded' = ANY(${prompts.tags}) AND NOT 'unbranded' = ANY(${prompts.tags}) THEN true
	WHEN 'unbranded' = ANY(${prompts.tags}) AND NOT 'branded' = ANY(${prompts.tags}) THEN false
	ELSE 'branded' = ANY(${prompts.systemTags})
END`;

export interface ExtractedClaimRuns {
	extracted: number;
	failed: { runId: string; error: unknown }[];
}

async function extractionsToday(subjectId: string, now: Date): Promise<number> {
	const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
	const [row] = await db
		.select({ calls: sql<number>`count(*)`.mapWith(Number) })
		.from(usageEvents)
		.where(
			and(
				eq(usageEvents.brandId, subjectId),
				eq(usageEvents.eventType, CLAIMS_USAGE_EVENT),
				gte(usageEvents.createdAt, dayStart),
			),
		);
	return row?.calls ?? 0;
}

async function recordExtraction(subjectId: string, organizationId: string, model: string | undefined) {
	try {
		await db.insert(usageEvents).values({
			organizationId,
			brandId: subjectId,
			eventType: CLAIMS_USAGE_EVENT,
			model: model ?? null,
			units: 1,
		});
	} catch (error) {
		console.error("[fact-accuracy] Couldn't record an extraction's usage:", error);
	}
}

async function claimSubject(subjectId: string) {
	const [brand] = await db
		.select({ name: brands.name, aliases: brands.aliases, organizationId: brands.organizationId })
		.from(brands)
		.where(eq(brands.id, subjectId))
		.limit(1);
	if (!brand) return null;
	const [contact] = await db
		.select({ address: businessContacts.address })
		.from(businessContacts)
		.where(and(eq(businessContacts.subjectId, subjectId), isNull(businessContacts.competitorName)))
		.limit(1);
	const subject: ClaimSubject = { business: brand.name, aliases: brand.aliases, place: contact?.address ?? null };
	return { subject, organizationId: brand.organizationId };
}

/**
 * Lists the claims the subject's branded located answers make about it, for answers never listed or
 * listed by an older extraction, newest first. Stops at the first call that fails for another reason
 * than the model's output, leaving the rest for the next tick. Runs in the caller's subject scope.
 */
export async function extractFactClaims(
	extract: ExtractClaims,
	subjectId: string,
	limit: number,
	now = new Date(),
): Promise<ExtractedClaimRuns> {
	const result: ExtractedClaimRuns = { extracted: 0, failed: [] };
	const found = await claimSubject(subjectId);
	if (!found) return result;
	const allowance = Math.min(limit, CLAIM_EXTRACTIONS_PER_DAY - (await extractionsToday(subjectId, now)));
	if (allowance <= 0) return result;
	const runs = await db
		.select({ runId: runLocations.runId, text: runExtractions.textContent, question: prompts.value })
		.from(runLocations)
		.innerJoin(runExtractions, eq(runExtractions.runId, runLocations.runId))
		.innerJoin(promptRuns, eq(promptRuns.id, runLocations.runId))
		.innerJoin(prompts, eq(prompts.id, promptRuns.promptId))
		.where(
			and(
				eq(runLocations.subjectId, subjectId),
				brandedPrompt,
				or(isNull(runLocations.factClaimsVersion), lt(runLocations.factClaimsVersion, FACT_CLAIMS_VERSION)),
			),
		)
		.orderBy(desc(runLocations.createdAt))
		.limit(allowance);
	if (runs.length === 0) return result;

	const cited = await db
		.select({ runId: citations.promptRunId, url: citations.url })
		.from(citations)
		.where(
			inArray(
				citations.promptRunId,
				runs.map(({ runId }) => runId),
			),
		);
	const urlsOf = (runId: string) => cited.filter((row) => row.runId === runId).map(({ url }) => url);

	const list = async (runId: string, question: string, text: string): Promise<ExtractedClaim[] | null> => {
		try {
			const listed = await extract(claimsPrompt(found.subject, question, text));
			await recordExtraction(subjectId, found.organizationId, listed.modelVersion);
			return claimsFrom(listed.object, text, urlsOf(runId));
		} catch (error) {
			if (!(error instanceof Error && BAD_OUTPUT.has(error.name))) throw error;
			await recordExtraction(subjectId, found.organizationId, undefined);
			result.failed.push({ runId, error });
			return null;
		}
	};

	let stopped: unknown = null;
	let next = 0;
	const work = async () => {
		while (next < runs.length && stopped === null) {
			const { runId, question, text } = runs[next++];
			try {
				const claims = text?.trim() ? await list(runId, question, text) : [];
				await storeClaims(subjectId, runId, claims ?? []);
				result.extracted++;
			} catch (error) {
				stopped = error;
			}
		}
	};
	await Promise.all(Array.from({ length: CONCURRENCY }, work));
	if (stopped !== null) throw stopped;
	return result;
}

async function storeClaims(subjectId: string, runId: string, claims: ExtractedClaim[]): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(answerFactClaims).where(eq(answerFactClaims.runId, runId));
		if (claims.length > 0) {
			await tx.insert(answerFactClaims).values(claims.map((claim) => ({ runId, subjectId, ...claim })));
		}
		await tx.update(runLocations).set({ factClaimsVersion: FACT_CLAIMS_VERSION }).where(eq(runLocations.runId, runId));
	});
}
