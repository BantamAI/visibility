import { describe, expect, it } from "vitest";
import { type ComparedResult, diffResults } from "./compare";

const HOME = "https://plumber.example/";
const DRAINS = "https://plumber.example/drains";
const result = (checkId: string, pageUrl: string | null, status: ComparedResult["status"]): ComparedResult => ({
	checkId,
	pageUrl,
	status,
});

describe("diffResults", () => {
	it("sorts a page's results into fixed, new and still open", () => {
		const diff = diffResults(
			[
				result("mobile-viewport", HOME, "fail"),
				result("mobile-viewport", DRAINS, "fail"),
				result("https", HOME, "pass"),
				result("noindex", null, "warn"),
			],
			[
				result("mobile-viewport", HOME, "pass"),
				result("mobile-viewport", DRAINS, "warn"),
				result("https", HOME, "fail"),
				result("noindex", null, "pass"),
			],
		);
		expect(diff.fixed.map((check) => [check.id, check.changes.map((c) => c.pageUrl)])).toEqual([
			["noindex", [null]],
			["mobile-viewport", [HOME]],
		]);
		expect(diff.new).toEqual([
			expect.objectContaining({ id: "https", changes: [{ pageUrl: HOME, before: "pass", after: "fail" }] }),
		]);
		expect(diff.open).toEqual([
			expect.objectContaining({
				id: "mobile-viewport",
				title: "Mobile-Friendly Layout",
				changes: [{ pageUrl: DRAINS, before: "fail", after: "warn" }],
			}),
		]);
		expect(diff.uncompared).toBe(0);
	});

	it("doesn't call a problem fixed or new when the page or check wasn't checked in both audits", () => {
		const diff = diffResults(
			[result("mobile-viewport", DRAINS, "fail"), result("core-web-vitals", null, "fail")],
			[result("mobile-viewport", HOME, "fail"), result("core-web-vitals", null, "not_checked")],
		);
		expect(diff).toMatchObject({ fixed: [], new: [], open: [], uncompared: 3 });
	});

	it("leaves out checks the catalog no longer has", () => {
		const diff = diffResults([result("retired-check", HOME, "fail")], [result("retired-check", HOME, "pass")]);
		expect(diff.fixed).toEqual([]);
	});
});
