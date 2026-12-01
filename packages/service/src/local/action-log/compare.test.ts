import { describe, expect, it } from "vitest";
import { compareOutcomes, type RunOutcome } from "./compare";

const runs = (model: string, hits: number, misses: number, unread = 0): RunOutcome[] => [
	...Array.from({ length: hits }, () => ({ model, read: true, hit: true })),
	...Array.from({ length: misses }, () => ({ model, read: true, hit: false })),
	...Array.from({ length: unread }, () => ({ model, read: false, hit: false })),
];

describe("compareOutcomes", () => {
	it("shows a rise only when the intervals don't overlap", () => {
		const clear = compareOutcomes("mention_rate", runs("chatgpt", 1, 19), runs("chatgpt", 15, 5));
		expect(clear.overall.change).toBe("up");
		const noisy = compareOutcomes("mention_rate", runs("chatgpt", 1, 4), runs("chatgpt", 3, 2));
		expect(noisy.overall.change).toBe("unclear");
		expect(noisy.overall.after.low).toBeLessThan(noisy.overall.before.high ?? 0);
	});

	it("shows a fall in wrong facts as down", () => {
		const fixed = compareOutcomes("fact_mismatch_rate", runs("claude", 12, 0), runs("claude", 0, 12));
		expect(fixed.overall.change).toBe("down");
		expect(fixed.overall.after).toMatchObject({ successes: 0, trials: 12, rate: 0 });
	});

	it("leaves unread answers out of the rates and counts them apart", () => {
		const comparison = compareOutcomes("mention_rate", runs("gemini", 2, 2, 3), runs("gemini", 1, 0, 4));
		expect(comparison.overall.before).toMatchObject({ successes: 2, trials: 4 });
		expect(comparison.overall.after).toMatchObject({ successes: 1, trials: 1 });
		expect(comparison.unread).toEqual({ before: 3, after: 4 });
	});

	it("has no change until both sides have answers", () => {
		const waiting = compareOutcomes("mention_rate", runs("chatgpt", 3, 6), []);
		expect(waiting.overall.change).toBeNull();
		expect(waiting.overall.after).toMatchObject({ trials: 0, rate: null, low: null, high: null });
	});

	it("breaks the rates down by engine, most answers first", () => {
		const comparison = compareOutcomes(
			"mention_rate",
			[...runs("claude", 1, 2), ...runs("google-ai-mode", 2, 7)],
			[...runs("claude", 2, 1), ...runs("google-ai-mode", 6, 3)],
		);
		expect(comparison.byModel.map(({ model, before, after }) => [model, before.successes, after.successes])).toEqual([
			["google-ai-mode", 2, 6],
			["claude", 1, 2],
		]);
	});
});
