/**
 * Asks each eval business's branded prompts on each route, from the business's city, and keeps the
 * answers in `answers.json`. A rerun asks only what's missing:
 *
 *   pnpm exec tsx --env-file=../../.env scripts/fact-accuracy-eval/collect.ts
 *
 * About $0.004 an AI Mode answer and $0.05 a Claude answer.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { getProvider } from "@workspace/lib/providers";
import { extractRun } from "@workspace/lib/text-extraction";
import { type Answer, BUSINESSES, location, PROMPTS, ROUTES } from "./config";

const HERE = new URL(".", import.meta.url).pathname;
const ANSWERS = `${HERE}answers.json`;

async function main() {
	const answers: Answer[] = existsSync(ANSWERS) ? JSON.parse(readFileSync(ANSWERS, "utf8")) : [];
	const have = new Set(answers.map(({ id }) => id));
	const todo = BUSINESSES.flatMap((business) =>
		PROMPTS.flatMap((prompt) =>
			ROUTES.map((route) => ({ business, prompt, route, id: `${business.id}|${prompt.id}|${route.id}` })),
		),
	).filter(({ id }) => !have.has(id));
	console.log(`${todo.length} answers to collect`);

	let next = 0;
	await Promise.all(
		Array.from({ length: 4 }, async () => {
			while (next < todo.length) {
				const { business, prompt, route, id } = todo[next++];
				const provider = getProvider(route.provider);
				const config = { model: route.engine, provider: route.provider, webSearch: true };
				const tier = provider.locationSupport?.(config)[0]?.tier;
				try {
					const result = await provider.run(route.engine, prompt.text(business), {
						webSearch: true,
						...(tier ? { location: location(business), locationTier: tier } : {}),
					});
					const { textContent, citations } = extractRun(result.rawOutput, route.provider);
					if (!textContent?.trim()) {
						console.warn(`${id}: no answer text`);
						continue;
					}
					answers.push({
						id,
						business: business.id,
						route: route.id,
						engine: route.engine,
						prompt: prompt.text(business),
						text: textContent,
						citations: citations.map(({ url }) => url),
						ranAt: new Date().toISOString(),
					});
					writeFileSync(ANSWERS, `${JSON.stringify(answers, null, "\t")}\n`);
					console.log(`${id}: ${textContent.length} chars`);
				} catch (error) {
					console.error(`${id}:`, error instanceof Error ? error.message : error);
				}
			}
		}),
	);
}

await main();
