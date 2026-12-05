import { describe, expect, it } from "vitest";
import {
	evalStatus,
	formatAgreementReport,
	type JudgeEval,
	type JudgeRun,
	MIN_EVAL_RUNS,
	measureAgreement,
} from "./agreement";
import type { EvalPage, EvalSet } from "./eval-set";
import { RUBRIC_GROUP_IDS, type RubricGroupId, type RubricLabel } from "./rubric";

type Labels = Record<RubricGroupId, RubricLabel>;

const all = (label: RubricLabel): Labels =>
	Object.fromEntries(RUBRIC_GROUP_IDS.map((group) => [group, label])) as Labels;

function page(id: string, labels: Labels): EvalPage {
	return {
		id,
		kind: "service",
		trade: "plumbing",
		capturedAt: "2026-12-03",
		label: {
			labeller: "tester",
			labelledAt: "2026-12-04",
			note: "Checked.",
			groups: Object.fromEntries(
				Object.entries(labels).map(([group, label]) => [group, { label, note: `${label} because reasons` }]),
			),
		},
	};
}

function run(verdicts: JudgeRun["verdicts"]): JudgeRun {
	return { judge: { model: "test-model", promptVersion: "1" }, verdicts };
}

const pages = (count: number, labels: Labels) => Array.from({ length: count }, (_, i) => page(`page-${i}`, labels));

describe("measureAgreement", () => {
	it("meets the bar when the judge matches every label", () => {
		const set: EvalSet = { pages: [...pages(5, all("pass")), page("bad", all("fail"))] };
		const verdicts = Object.fromEntries(set.pages.map((p) => [p.id, all(p.id === "bad" ? "fail" : "pass")]));

		const report = measureAgreement(set, run(verdicts));

		expect(report.meetsBar).toBe(true);
		expect(report.checks.map((check) => check.agreement)).toEqual([1, 1]);
	});

	it("counts warn and fail as the same side of pass versus not pass", () => {
		const set: EvalSet = { pages: [page("a", all("warn")), page("b", all("fail"))] };

		const report = measureAgreement(set, run({ a: all("fail"), b: all("warn") }));

		expect(report.meetsBar).toBe(true);
		expect(report.disagreements).toEqual([]);
		expect(report.groups[0]?.confusion.warn.fail).toBe(1);
	});

	it("misses the bar below 80% agreement on a check", () => {
		const set: EvalSet = { pages: pages(10, all("pass")) };
		const verdicts = Object.fromEntries(
			set.pages.map((p, i): [string, Labels] => [p.id, { ...all("pass"), organization: i < 3 ? "warn" : "pass" }]),
		);

		const report = measureAgreement(set, run(verdicts));

		const organization = report.checks.find((check) => check.check === "content-organization");
		const helpful = report.checks.find((check) => check.check === "helpful-content");
		expect(organization?.agreement).toBeCloseTo(0.7);
		expect(organization?.meetsBar).toBe(false);
		expect(helpful?.meetsBar).toBe(true);
		expect(report.meetsBar).toBe(false);
	});

	it("misses the bar on a single pass where the person said fail, even at high agreement", () => {
		const set: EvalSet = { pages: [...pages(19, all("pass")), page("thin", all("fail"))] };
		const verdicts = Object.fromEntries(set.pages.map((p) => [p.id, all(p.id === "thin" ? "fail" : "pass")]));
		verdicts.thin = { ...all("fail"), expertise: "pass" };

		const report = measureAgreement(set, run(verdicts));

		const helpful = report.checks.find((check) => check.check === "helpful-content");
		expect(helpful?.agreement).toBeGreaterThan(0.98);
		expect(helpful?.passOnFail).toMatchObject([{ pageId: "thin", group: "expertise" }]);
		expect(report.meetsBar).toBe(false);
	});

	it("misses the bar when the judge skips a labelled page", () => {
		const set: EvalSet = { pages: pages(3, all("pass")) };

		const report = measureAgreement(set, run({ "page-0": all("pass"), "page-1": all("pass") }));

		expect(report.missing).toHaveLength(RUBRIC_GROUP_IDS.length);
		expect(report.meetsBar).toBe(false);
	});

	it("ignores pages nobody has labelled yet", () => {
		const unlabelled: EvalPage = { ...page("new", all("pass")), label: null };
		const set: EvalSet = { pages: [page("a", all("pass")), unlabelled] };

		const report = measureAgreement(set, run({ a: all("pass") }));

		expect(report.meetsBar).toBe(true);
		expect(report.missing).toEqual([]);
	});
});

describe("formatAgreementReport", () => {
	it("names the judge and lists each disagreement with the person's note", () => {
		const set: EvalSet = { pages: [page("thin-city", all("fail"))] };
		const judgeRun = run({ "thin-city": all("pass") });

		const markdown = formatAgreementReport(measureAgreement(set, judgeRun), judgeRun);

		expect(markdown).toContain("misses the bar");
		expect(markdown).toContain("`test-model`");
		expect(markdown).toContain("| thin-city | expertise | fail | pass | fail because reasons |");
	});
});

describe("evalStatus", () => {
	const set: EvalSet = { pages: [...pages(9, all("pass")), page("bad", all("fail"))] };
	const exact = Object.fromEntries(set.pages.map((p) => [p.id, all(p.id === "bad" ? "fail" : "pass")]));
	const saved = (...verdicts: JudgeRun["verdicts"][]): JudgeEval => ({
		judge: { model: "test-model", promptVersion: "1" },
		runs: verdicts.map((v) => ({ ranAt: "2026-12-04T00:00:00Z", costUsd: 0.7, verdicts: v, details: {} })),
	});
	const scored = (status: ReturnType<typeof evalStatus>) => status.filter((s) => s.meetsBar).map((s) => s.check);

	it(`scores a check once every one of at least ${MIN_EVAL_RUNS} runs meets the bar`, () => {
		expect(scored(evalStatus(set, saved(exact)))).toEqual([]);
		expect(scored(evalStatus(set, saved(exact, exact)))).toEqual(["helpful-content", "content-organization"]);
	});

	it("holds back only the check whose judge missed the bar on one run", () => {
		const unlucky = Object.fromEntries(
			Object.entries(exact).map(([id, labels], i): [string, Labels] => [
				id,
				{ ...labels, organization: i < 3 ? "warn" : labels.organization },
			]),
		);

		const status = evalStatus(set, saved(exact, unlucky));

		expect(scored(status)).toEqual(["helpful-content"]);
		expect(status.find((s) => s.check === "content-organization")?.agreements).toEqual([1, 0.7]);
	});

	it("holds back a check when a run has no verdict for one of its labels", () => {
		const { bad: _, ...partial } = exact;

		expect(scored(evalStatus(set, saved(exact, partial)))).toEqual([]);
	});
});
