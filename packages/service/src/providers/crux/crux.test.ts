import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CruxApiError, cruxApiProvider } from "./crux";

const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

type Sent = { url: string; body: Record<string, unknown> };

function fakeFetch(status: number, body: string) {
	const sent: Sent[] = [];
	const impl = (async (url: string | URL, init?: RequestInit) => {
		sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
		return new Response(body, { status, headers: { "Content-Type": "application/json" } });
	}) as typeof fetch;
	return { impl, sent };
}

describe("queryRecord", () => {
	it("reads p75 LCP, INP and CLS for an origin on phones", async () => {
		const { impl, sent } = fakeFetch(200, fixture("origin-phone.json"));
		const record = await cruxApiProvider("key", { fetchImpl: impl }).queryRecord(
			{ origin: "https://www.oakcityplumbing.example" },
			"PHONE",
		);

		expect(record).toEqual({
			scope: "origin",
			key: "https://www.oakcityplumbing.example",
			formFactor: "PHONE",
			lcpMs: 2187,
			inpMs: 231,
			cls: 0.04,
			firstDate: "2026-11-03",
			lastDate: "2026-11-30",
		});
		expect(new URL(sent[0]?.url ?? "").searchParams.get("key")).toBe("key");
		expect(sent[0]?.body).toMatchObject({ origin: "https://www.oakcityplumbing.example", formFactor: "PHONE" });
	});

	it("asks for every device by leaving the form factor out, and keeps CrUX's normalized URL", async () => {
		const { impl, sent } = fakeFetch(200, fixture("url-all-no-inp.json"));
		const record = await cruxApiProvider("key", { fetchImpl: impl }).queryRecord(
			{ url: "https://www.oakcityplumbing.example/drain-cleaning?utm_source=gbp" },
			"ALL",
		);

		expect(sent[0]?.body).not.toHaveProperty("formFactor");
		expect(record).toMatchObject({
			scope: "url",
			key: "https://www.oakcityplumbing.example/drain-cleaning",
			formFactor: "ALL",
			lcpMs: 3012,
			inpMs: null,
			cls: 0.31,
		});
	});

	it("returns null when CrUX has no record", async () => {
		const { impl } = fakeFetch(404, fixture("not-found.json"));
		expect(
			await cruxApiProvider("key", { fetchImpl: impl }).queryRecord({ origin: "https://tiny.example" }, "PHONE"),
		).toBeNull();
	});

	it("throws on a quota or key error", async () => {
		const { impl } = fakeFetch(429, fixture("quota-exceeded.json"));
		const query = cruxApiProvider("key", { fetchImpl: impl }).queryRecord({ origin: "https://a.example" }, "PHONE");
		await expect(query).rejects.toBeInstanceOf(CruxApiError);
		await expect(query).rejects.toThrow(/429: Quota exceeded/);
	});

	it("sends every query through the pacer", async () => {
		const { impl } = fakeFetch(404, fixture("not-found.json"));
		let paced = 0;
		const provider = cruxApiProvider("key", {
			fetchImpl: impl,
			pace: (query) => {
				paced += 1;
				return query();
			},
		});
		await provider.queryRecord({ origin: "https://a.example" }, "PHONE");
		await provider.queryRecord({ origin: "https://a.example" }, "ALL");
		expect(paced).toBe(2);
	});
});
