/**
 * Checks every eval claim against the business's facts, the way the Fact Accuracy page does, and
 * scores the labelled ones:
 *
 *   pnpm exec tsx scripts/fact-accuracy-eval/run.ts           # scores
 *   pnpm exec tsx scripts/fact-accuracy-eval/run.ts --list    # every claim with its verdict, for labelling
 *
 * A false positive is a claim shown as a mismatch that the business's site doesn't contradict.
 */
import { readFileSync } from "node:fs";
import { checkClaim, describeClaim, type Verdict } from "../../src/local/fact-accuracy/compare";
import type { BusinessFacts } from "../../src/local/fact-accuracy/facts";
import { BUSINESSES, type EvalFacts, type LabelledClaim } from "./config";

const HERE = new URL(".", import.meta.url).pathname;

const claims: LabelledClaim[] = JSON.parse(readFileSync(`${HERE}claims.json`, "utf8"));
const evalFacts: EvalFacts = JSON.parse(readFileSync(`${HERE}facts.json`, "utf8"));

function factsOf(claim: LabelledClaim): BusinessFacts {
	const id = claim.answer.split("|")[0] as keyof EvalFacts;
	const business = BUSINESSES.find((candidate) => candidate.id === id);
	if (!business) throw new Error(`Unknown business ${id}`);
	const { sources: _sources, ...facts } = evalFacts[id];
	return {
		...facts,
		source: "entered",
		areas: [
			{
				name: business.city,
				centerLat: business.center.lat,
				centerLng: business.center.lng,
				radiusMeters: business.radiusMeters,
			},
		],
	};
}

const checked = claims.map((claim) => ({
	claim,
	...checkClaim(claim.claim, factsOf(claim), { cityLocation: claim.cityLocation ?? null }),
}));

if (process.argv.includes("--list")) {
	for (const { claim, verdict, onRecord } of checked) {
		console.log(
			`${claim.id}\t${claim.truth}\t${verdict}\t${describeClaim(claim.claim)}\t${onRecord ?? ""}\t${claim.passage.replace(/\s+/g, " ")}`,
		);
	}
} else {
	const labelled = checked.filter(({ claim }) => claim.truth !== "proposed");
	const count = (verdict: Verdict, truth?: string) =>
		labelled.filter((row) => row.verdict === verdict && (truth === undefined || row.claim.truth === truth)).length;
	const flagged = count("mismatch");
	const falsePositives = flagged - count("mismatch", "wrong");
	const notWrong = labelled.filter(({ claim }) => claim.truth !== "wrong").length;
	const wrong = labelled.filter(({ claim }) => claim.truth === "wrong").length;
	const pct = (n: number, d: number) => (d === 0 ? "–" : `${((100 * n) / d).toFixed(1)}%`);
	console.log(`${labelled.length} labelled claims of ${claims.length} (${wrong} wrong, ${notWrong} right or unknown)`);
	console.log(`Verdicts: ${count("match")} match, ${flagged} mismatch, ${count("unverified")} unverified`);
	console.log(
		`False-positive rate (right or unknown claims flagged): ${falsePositives}/${notWrong} = ${pct(falsePositives, notWrong)}`,
	);
	console.log(`Share of flagged claims that are false: ${falsePositives}/${flagged} = ${pct(falsePositives, flagged)}`);
	console.log(
		`Wrong claims flagged (recall): ${count("mismatch", "wrong")}/${wrong} = ${pct(count("mismatch", "wrong"), wrong)}`,
	);
	console.log(
		`Right claims confirmed: ${count("match", "right")}/${labelled.filter(({ claim }) => claim.truth === "right").length}`,
	);
	for (const { claim, verdict } of labelled) {
		if (verdict === "mismatch" && claim.truth !== "wrong") console.log(`  false positive: ${claim.id} ${claim.note}`);
		if (verdict !== "mismatch" && claim.truth === "wrong")
			console.log(`  missed: ${claim.id} (${verdict}) ${claim.note}`);
	}
}
