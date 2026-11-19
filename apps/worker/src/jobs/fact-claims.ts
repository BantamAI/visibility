import * as Sentry from "@sentry/node";
import { parseScrapeTargets } from "@workspace/config/scrape-targets";
import { runStructuredCompletionPrompt } from "@workspace/lib/onboarding";
import { type ExtractClaims, extractFactClaims, factClaimsSchema } from "@workspace/service/local/fact-accuracy";
import { subjectsWithLocatedRuns } from "@workspace/service/local/local-mentions";
import { withSubject } from "@workspace/service/local/tenancy";

const EXTRACTIONS_PER_TICK = 20;

/** The stub LLM's canned research isn't a list of claims, so with it answers wait for a real one. */
function extractor(): ExtractClaims | null {
	const target = process.env.ONBOARDING_LLM_TARGET?.trim();
	if (target && parseScrapeTargets(target)[0]?.provider === "stub") return null;
	return (prompt) => runStructuredCompletionPrompt(prompt, factClaimsSchema);
}

/**
 * Lists the claims each subject's branded located answers make about it, one subject at a time.
 * Runs with agency access to find the subjects.
 */
export async function extractFactClaimsJob(): Promise<void> {
	const extract = extractor();
	if (!extract) return;
	for (const subjectId of await subjectsWithLocatedRuns()) {
		try {
			const listed = await withSubject(subjectId, () => extractFactClaims(extract, subjectId, EXTRACTIONS_PER_TICK));
			if (listed.extracted > 0)
				console.log(`[fact-accuracy] Listed the claims of ${listed.extracted} answer(s) of ${subjectId}`);
			for (const { runId, error } of listed.failed) {
				console.error(`[fact-accuracy] Couldn't list the claims in run ${runId}:`, error);
			}
		} catch (error) {
			// One subject's failure mustn't hold up the others; its answers are picked up next tick.
			console.error(`[fact-accuracy] Couldn't list the claims of ${subjectId}:`, error);
			Sentry.captureException(error);
		}
	}
}
