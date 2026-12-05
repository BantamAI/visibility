import { describe, expect, it } from "vitest";
import { CRUX_QUERIES_PER_MINUTE, paceAcrossWorkers } from "./pace";

describe("paceAcrossWorkers", () => {
	it("starts concurrent queries one at a time, a fixed gap apart", async () => {
		const starts: number[] = [];
		await Promise.all(
			[1, 2, 3].map(() =>
				paceAcrossWorkers(async () => {
					starts.push(Date.now());
				}),
			),
		);

		const gaps = starts
			.sort((a, b) => a - b)
			.slice(1)
			.map((start, index) => start - (starts[index] as number));
		for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(Math.floor(60_000 / CRUX_QUERIES_PER_MINUTE));
	});

	it("releases the lock when a query throws", async () => {
		await expect(
			paceAcrossWorkers(async () => {
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");
		expect(await paceAcrossWorkers(async () => "next")).toBe("next");
	});
});
