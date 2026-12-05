import { describe, expect, it } from "vitest";
import { judgeRubricPages, type RubricJudging, type RubricPage } from "./audit";
import type { JudgeCall, JudgeOutput } from "./judge";
import { RUBRIC_GROUP_IDS, type RubricGroupId, type RubricLabel } from "./rubric";

const usage = { inputTokens: 5000, outputTokens: 1000, cacheWriteTokens: 0, cacheReadTokens: 0 };

const page = (path: string, homepage = false): RubricPage => ({
	url: `https://plumber.example${path}`,
	priority: homepage ? ["homepage"] : [],
	title: path,
	h1: "",
	html: `<html><body><h1>Drain cleaning</h1><p>We clear drains in Raleigh.</p></body></html>`,
});

function output(labels: Partial<Record<RubricGroupId, RubricLabel>>): JudgeOutput {
	return Object.fromEntries(
		RUBRIC_GROUP_IDS.map((id) => {
			const label = labels[id] ?? "pass";
			return [id, { reason: `${id} reason.`, label, question: label === "pass" ? null : 1, quotes: [] }];
		}),
	) as unknown as JudgeOutput;
}

function judging(call: JudgeCall, signal = new AbortController().signal) {
	const spend: { model: string; costUsd: number }[] = [];
	const options: RubricJudging = {
		flow: "quick",
		services: [{ name: "Drain Cleaning", jobs: [] }],
		call,
		signal,
		recordSpend: async (entry) => {
			spend.push(entry);
		},
	};
	return { options, spend };
}

describe("judgeRubricPages", () => {
	it("gives each rubric page a helpful-content and a content-organization result, recording what each cost", async () => {
		const call: JudgeCall = async () => ({
			output: output({ expertise: "warn", "people-first": "fail" }),
			usage,
			stopReason: "end_turn",
		});
		const { options, spend } = judging(call);

		const results = await judgeRubricPages([page("/", true), page("/about"), page("/drain-cleaning")], options);

		expect(results.map((result) => [new URL(result.pageUrl ?? "").pathname, result.checkId, result.status])).toEqual([
			["/", "helpful-content", "fail"],
			["/", "content-organization", "pass"],
			["/drain-cleaning", "helpful-content", "fail"],
			["/drain-cleaning", "content-organization", "pass"],
		]);
		const [helpful, organization] = results;
		expect(helpful?.fix).toBeTruthy();
		expect(organization?.fix).toBeNull();
		expect(helpful?.evidence.verdicts?.map((verdict) => verdict.group)).toEqual([
			"content-quality",
			"expertise",
			"people-first",
			"who-how-why",
		]);
		expect(helpful?.evidence.text).toContain("Expertise: warn.");
		expect(helpful?.evidence.judge).toMatchObject({ model: "claude-sonnet-5-5", pageCostUsd: 0.02 });
		expect(spend).toEqual([
			{ model: "claude-sonnet-5-5", costUsd: 0.02 },
			{ model: "claude-sonnet-5-5", costUsd: 0.02 },
		]);
	});

	it("leaves a page unchecked when the judge fails, still recording what a refused call cost", async () => {
		let calls = 0;
		const call: JudgeCall = async () => {
			calls++;
			if (calls === 1) return { output: null, usage, stopReason: "refusal" };
			throw new Error("overloaded");
		};
		const { options, spend } = judging(call);

		const results = await judgeRubricPages([page("/", true), page("/drain-cleaning")], options);

		expect(results.map((result) => result.status)).toEqual(Array(4).fill("not_checked"));
		expect(results[0]?.evidence.text).toContain("declined");
		expect(spend).toEqual([{ model: "claude-sonnet-5-5", costUsd: 0.02 }]);
	});

	it("stops judging when the audit is cancelled", async () => {
		const controller = new AbortController();
		const call: JudgeCall = async () => {
			controller.abort();
			return { output: output({}), usage, stopReason: "end_turn" };
		};
		const { options } = judging(call, controller.signal);

		const results = await judgeRubricPages([page("/", true), page("/drain-cleaning")], options);

		expect(new Set(results.map((result) => result.pageUrl))).toEqual(new Set(["https://plumber.example/"]));
	});
});
