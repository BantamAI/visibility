/**
 * Lists each eval answer's claims with the extraction LLM, the way the `extract-fact-claims` job
 * does, and places each service area city with the Census places table. Kept in `claims.json` with
 * their labels, so a rerun lists only answers not yet listed and keeps every label:
 *
 *   pnpm exec tsx --env-file=../../.env scripts/fact-accuracy-eval/extract.ts
 *
 * It needs a real LLM: prefix it with `ONBOARDING_LLM_TARGET=claude:anthropic-api` when `.env` names
 * the stub. Delete `claims.json` after changing extraction, then label again.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { runStructuredCompletionPrompt } from "@workspace/lib/onboarding";
import pg from "pg";
import { claimsFrom, claimsPrompt, factClaimsSchema } from "../../src/local/fact-accuracy/extract";
import { distanceMeters } from "../../src/local/service-areas/geo";
import { type Answer, BUSINESSES, type LabelledClaim } from "./config";

const HERE = new URL(".", import.meta.url).pathname;
const CLAIMS = `${HERE}claims.json`;

async function main() {
	const answers: Answer[] = JSON.parse(readFileSync(`${HERE}answers.json`, "utf8"));
	const claims: LabelledClaim[] = existsSync(CLAIMS) ? JSON.parse(readFileSync(CLAIMS, "utf8")) : [];
	const listed = new Set(claims.map(({ answer }) => answer));
	const todo = answers.filter(({ id }) => !listed.has(id));
	console.log(`${todo.length} answers to list`);

	const client = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL });
	await client.connect();
	try {
		for (const answer of todo) {
			const business = BUSINESSES.find(({ id }) => id === answer.business);
			if (!business) throw new Error(`Unknown business ${answer.business}`);
			const subject = { business: business.name, aliases: [], place: `${business.city}, ${business.region}` };
			const { object } = await runStructuredCompletionPrompt(
				claimsPrompt(subject, answer.prompt, answer.text),
				factClaimsSchema,
			);
			for (const claim of claimsFrom(object, answer.text, answer.citations)) {
				let cityLocation: LabelledClaim["cityLocation"];
				if (claim.claim.kind === "service_area") {
					const { city, state } = claim.claim;
					const { rows } = await client.query<{ lat: number; lng: number }>(
						"SELECT lat, lng FROM ref_us_places WHERE lower(name) = lower($1) AND ($2::text IS NULL OR state = $2)",
						[city, state],
					);
					cityLocation =
						rows.sort((a, b) => distanceMeters(business.center, a) - distanceMeters(business.center, b))[0] ?? null;
				}
				claims.push({
					...claim,
					id: `${answer.id}#${claim.position}`,
					answer: answer.id,
					...(cityLocation === undefined ? {} : { cityLocation }),
					truth: "proposed",
					note: "",
				});
			}
			writeFileSync(CLAIMS, `${JSON.stringify(claims, null, "\t")}\n`);
			console.log(`${answer.id}: ${claims.filter((claim) => claim.answer === answer.id).length} claims`);
		}
	} finally {
		await client.end();
	}
}

await main();
