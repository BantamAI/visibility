import { describe, expect, it } from "vitest";
import {
	CruxApiError,
	type CruxFormFactor,
	type CruxProvider,
	type CruxQuery,
	type CruxRecord,
} from "../../providers/crux";
import { assessRecord, coreWebVitalsResults } from "./core-web-vitals";

const ORIGIN = "https://oakcity.example";

const record = (overrides: Partial<CruxRecord> = {}): CruxRecord => ({
	scope: "origin",
	key: ORIGIN,
	formFactor: "PHONE",
	lcpMs: 2100,
	inpMs: 150,
	cls: 0.05,
	firstDate: "2026-11-03",
	lastDate: "2026-11-30",
	...overrides,
});

type Answer = CruxRecord | null | Error;

/** Answers by "origin" or URL, then form factor; anything not listed has no record. */
function fakeCrux(answers: Record<string, Partial<Record<CruxFormFactor, Answer>>>) {
	const asked: string[] = [];
	const crux: CruxProvider = {
		async queryRecord(query: CruxQuery, formFactor: CruxFormFactor) {
			const key = "origin" in query ? "origin" : query.url;
			asked.push(`${key} ${formFactor}`);
			const answer = answers[key]?.[formFactor] ?? null;
			if (answer instanceof Error) throw answer;
			return answer;
		},
	};
	return { crux, asked };
}

const run = (
	crux: CruxProvider | null,
	flow: "quick" | "full" = "quick",
	pages: { url: string; priority: ("homepage" | "cited")[] }[] = [],
) => coreWebVitalsResults({ flow, origin: ORIGIN, pages, crux, signal: new AbortController().signal });

describe("assessRecord", () => {
	it("passes when every p75 is good", () => {
		expect(assessRecord(record())).toMatchObject({ status: "pass" });
	});

	it("warns when one needs improvement and fails when one is poor", () => {
		expect(assessRecord(record({ inpMs: 201 })).status).toBe("warn");
		expect(assessRecord(record({ lcpMs: 4001 })).status).toBe("fail");
		expect(assessRecord(record({ cls: 0.26, inpMs: 300 })).status).toBe("fail");
	});

	it("treats a value on the boundary as good", () => {
		expect(assessRecord(record({ lcpMs: 2500, inpMs: 200, cls: 0.1 })).status).toBe("pass");
	});

	it("judges on the metrics CrUX has and says which it lacks", () => {
		const outcome = assessRecord(record({ inpMs: null }));
		expect(outcome.status).toBe("pass");
		expect(outcome.text).toContain("too little data for INP");
	});

	it("is unchecked when the record has none of the three", () => {
		expect(assessRecord(record({ lcpMs: null, inpMs: null, cls: null })).status).toBe("not_checked");
	});

	it("names the values, ratings, devices and window", () => {
		expect(assessRecord(record({ inpMs: 231 })).text).toBe(
			"75th percentile of phone visits to the origin https://oakcity.example, 28 days to 2026-11-30: LCP 2.1 s (good), INP 231 ms (needs improvement), CLS 0.05 (good).",
		);
	});
});

describe("coreWebVitalsResults", () => {
	it("stores one site result from the origin's phone record in a quick audit", async () => {
		const { crux, asked } = fakeCrux({ origin: { PHONE: record({ lcpMs: 3000 }) } });
		const { results, queries } = await run(crux, "quick", [{ url: `${ORIGIN}/`, priority: ["homepage"] }]);

		expect(asked).toEqual(["origin PHONE"]);
		expect(queries).toBe(1);
		expect(results).toHaveLength(1);
		expect(results[0]).toMatchObject({ checkId: "core-web-vitals", pageUrl: null, status: "warn" });
		expect(results[0]?.fix).toMatch(/LCP to 2.5 s or less/);
		expect(results[0]?.evidence.fieldData).toMatchObject({ scope: "origin", lcpMs: 3000 });
	});

	it("falls back to every device when CrUX has no phone record", async () => {
		const { crux, asked } = fakeCrux({ origin: { ALL: record({ formFactor: "ALL" }) } });
		const { results } = await run(crux);

		expect(asked).toEqual(["origin PHONE", "origin ALL"]);
		expect(results[0]).toMatchObject({ status: "pass", fix: null });
		expect(results[0]?.evidence.text).toContain("every device");
	});

	it("leaves a site with no record unchecked, not failed", async () => {
		const { crux } = fakeCrux({});
		const { results, queries } = await run(crux);

		expect(queries).toBe(2);
		expect(results).toEqual([
			expect.objectContaining({
				status: "not_checked",
				fix: null,
				evidence: expect.not.objectContaining({ fieldData: expect.anything() }),
			}),
		]);
	});

	it("leaves the check unchecked when CrUX errors or isn't configured", async () => {
		const { crux } = fakeCrux({ origin: { PHONE: new CruxApiError(429, "CrUX returned 429: Quota exceeded") } });
		const errored = await run(crux);
		expect(errored.results[0]).toMatchObject({ status: "not_checked" });
		expect(errored.results[0]?.evidence.text).toContain("Quota exceeded");

		const unconfigured = await run(null);
		expect(unconfigured).toEqual({
			results: [expect.objectContaining({ status: "not_checked" })],
			queries: 0,
		});
		expect(unconfigured.results[0]?.evidence.text).toContain("CRUX_API_KEY");
	});

	it("rethrows when the audit is cancelled mid-query", async () => {
		const controller = new AbortController();
		const crux: CruxProvider = {
			async queryRecord() {
				controller.abort();
				throw new DOMException("aborted", "AbortError");
			},
		};
		await expect(
			coreWebVitalsResults({ flow: "quick", origin: ORIGIN, pages: [], crux, signal: controller.signal }),
		).rejects.toThrow("aborted");
	});

	describe("in a full audit", () => {
		const home = `${ORIGIN}/`;
		const drains = `${ORIGIN}/drain-cleaning`;
		const pages = [
			{ url: home, priority: ["homepage" as const] },
			{ url: drains, priority: ["cited" as const] },
			{ url: `${ORIGIN}/about`, priority: [] },
		];

		it("reads each priority page and gives a page without a record the origin's", async () => {
			const { crux, asked } = fakeCrux({
				origin: { PHONE: record() },
				[drains]: { PHONE: record({ scope: "url", key: drains, cls: 0.3 }) },
			});
			const { results, queries } = await run(crux, "full", pages);

			expect(asked).not.toContain(`${ORIGIN}/about PHONE`);
			expect(queries).toBe(1 + 2 + 1);
			expect(results.map((r) => [r.pageUrl, r.status, r.evidence.fieldData?.scope])).toEqual([
				[null, "pass", "origin"],
				[home, "pass", "origin"],
				[drains, "fail", "url"],
			]);
			expect(results[1]?.evidence.text).toMatch(/^CrUX has no data for this page, so the origin's is used\./);
		});

		it("leaves pages unchecked when neither they nor the origin have a record", async () => {
			const { crux } = fakeCrux({});
			const { results } = await run(crux, "full", pages);
			expect(results.map((r) => r.status)).toEqual(["not_checked", "not_checked", "not_checked"]);
		});
	});
});
