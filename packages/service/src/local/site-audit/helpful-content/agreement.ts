import { z } from "zod";
import { type EvalSet, groupsFor, type PageLabel } from "./eval-set";
import {
	RUBRIC_GROUP_IDS,
	RUBRIC_GROUPS,
	RUBRIC_LABELS,
	type RubricGroup,
	type RubricGroupId,
	type RubricLabel,
} from "./rubric";

/** Share of labels where the judge and the person agree on pass versus not pass, per scored check. */
export const AGREEMENT_BAR = 0.8;

export const judgeRunSchema = z.object({
	judge: z.object({ model: z.string().min(1), promptVersion: z.string().min(1) }),
	verdicts: z.record(z.string(), z.partialRecord(z.enum(RUBRIC_GROUP_IDS), z.enum(RUBRIC_LABELS))),
});
export type JudgeRun = z.infer<typeof judgeRunSchema>;

/** A check is scored only once every saved run of its judge meets the bar, and there are at least this many. */
export const MIN_EVAL_RUNS = 2;

const savedVerdictSchema = z.object({
	label: z.enum(RUBRIC_LABELS),
	question: z.string().nullable(),
	quotes: z.array(z.string()),
	reason: z.string(),
});

const savedRunSchema = z.object({
	ranAt: z.string(),
	costUsd: z.number(),
	verdicts: judgeRunSchema.shape.verdicts,
	/** The reasons behind each verdict, for reviewing disagreements. */
	details: z.record(z.string(), z.partialRecord(z.enum(RUBRIC_GROUP_IDS), savedVerdictSchema)),
});
export type SavedRun = z.infer<typeof savedRunSchema>;

/** Every run of one judge over the eval set, as `judge:helpful-content` saves them. */
export const judgeEvalSchema = z.object({
	judge: judgeRunSchema.shape.judge,
	runs: z.array(savedRunSchema),
});
export type JudgeEval = z.infer<typeof judgeEvalSchema>;

export interface LabelPair {
	pageId: string;
	group: RubricGroupId;
	human: RubricLabel;
	judge: RubricLabel;
	note: string;
}

export interface CheckAgreement {
	check: RubricGroup["check"];
	pairs: number;
	agreed: number;
	agreement: number;
	/** The judge passed what the person failed. Any one of these misses the bar. */
	passOnFail: LabelPair[];
	meetsBar: boolean;
}

export interface GroupAgreement {
	group: RubricGroupId;
	pairs: number;
	agreed: number;
	agreement: number;
	/** confusion[human][judge] */
	confusion: Record<RubricLabel, Record<RubricLabel, number>>;
}

export interface AgreementReport {
	checks: CheckAgreement[];
	groups: GroupAgreement[];
	/** Labelled page groups the judge gave no verdict for. Any one misses the bar. */
	missing: { pageId: string; group: RubricGroupId }[];
	disagreements: LabelPair[];
	meetsBar: boolean;
}

const passes = (label: RubricLabel) => label === "pass";

export function measureAgreement(set: EvalSet, run: JudgeRun): AgreementReport {
	const pairs: LabelPair[] = [];
	const missing: AgreementReport["missing"] = [];

	for (const page of set.pages) {
		if (!page.label) continue;
		for (const group of RUBRIC_GROUPS) {
			const human = (page.label as PageLabel).groups[group.id];
			if (!human) continue;
			const judge = run.verdicts[page.id]?.[group.id];
			if (!judge) missing.push({ pageId: page.id, group: group.id });
			else pairs.push({ pageId: page.id, group: group.id, human: human.label, judge, note: human.note });
		}
	}

	const checks = [...new Set(RUBRIC_GROUPS.map((group) => group.check))].map((check): CheckAgreement => {
		const ids = new Set(groupsFor(check).map((group) => group.id));
		const own = pairs.filter((pair) => ids.has(pair.group));
		const agreed = own.filter((pair) => passes(pair.human) === passes(pair.judge)).length;
		const agreement = own.length ? agreed / own.length : 0;
		const passOnFail = own.filter((pair) => pair.human === "fail" && pair.judge === "pass");
		return {
			check,
			pairs: own.length,
			agreed,
			agreement,
			passOnFail,
			meetsBar: own.length > 0 && agreement >= AGREEMENT_BAR && passOnFail.length === 0,
		};
	});

	const groups = RUBRIC_GROUPS.map((group): GroupAgreement => {
		const own = pairs.filter((pair) => pair.group === group.id);
		const confusion = Object.fromEntries(
			RUBRIC_LABELS.map((human) => [human, Object.fromEntries(RUBRIC_LABELS.map((judge) => [judge, 0]))]),
		) as GroupAgreement["confusion"];
		for (const pair of own) confusion[pair.human][pair.judge]++;
		const agreed = own.filter((pair) => passes(pair.human) === passes(pair.judge)).length;
		return { group: group.id, pairs: own.length, agreed, agreement: own.length ? agreed / own.length : 0, confusion };
	});

	return {
		checks,
		groups,
		missing,
		disagreements: pairs.filter((pair) => passes(pair.human) !== passes(pair.judge)),
		meetsBar: missing.length === 0 && checks.every((check) => check.meetsBar),
	};
}

export interface CheckEvalStatus {
	check: RubricGroup["check"];
	/** Agreement on each saved run, oldest first. */
	agreements: number[];
	meetsBar: boolean;
}

/**
 * Whether each check's judge has met the bar on every saved run, with a verdict for every label, and
 * been run at least `MIN_EVAL_RUNS` times. A judge's verdicts vary from run to run, so one lucky run
 * isn't enough.
 */
export function evalStatus(set: EvalSet, saved: JudgeEval): CheckEvalStatus[] {
	const reports = saved.runs.map((run) => measureAgreement(set, { judge: saved.judge, verdicts: run.verdicts }));
	return [...new Set(RUBRIC_GROUPS.map((group) => group.check))].map((check) => {
		const ids = new Set(groupsFor(check).map((group) => group.id));
		const own = reports.map((report) => report.checks.find((entry) => entry.check === check) as CheckAgreement);
		const complete = reports.every((report) => !report.missing.some((item) => ids.has(item.group)));
		return {
			check,
			agreements: own.map((entry) => entry.agreement),
			meetsBar: saved.runs.length >= MIN_EVAL_RUNS && complete && own.every((entry) => entry.meetsBar),
		};
	});
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

/** Markdown for the PR that changes the judge's prompt or model: every run's agreement, then the latest run in detail. */
export function formatEvalReport(set: EvalSet, saved: JudgeEval): string {
	const status = evalStatus(set, saved);
	const latest = saved.runs.at(-1);
	const runs = saved.runs.map((_, index) => `Run ${index + 1}`);
	const lines = [
		`### Helpful-content eval: \`${saved.judge.model}\`, prompt \`${saved.judge.promptVersion}\``,
		"",
		`A check is scored once every run meets the bar (${percent(AGREEMENT_BAR)} agreement on pass versus not pass, and no pass where a person said fail) and it has at least ${MIN_EVAL_RUNS} runs.`,
		"",
		`| Check | ${runs.join(" | ")} | Scored |`,
		`|---|${runs.map(() => "---|").join("")}---|`,
		...status.map(
			(entry) =>
				`| \`${entry.check}\` | ${entry.agreements.map(percent).join(" | ")} | ${entry.meetsBar ? "Yes" : "No"} |`,
		),
		"",
		`Cost per run: ${saved.runs.map((run) => `$${run.costUsd.toFixed(2)}`).join(", ")}.`,
	];
	if (latest) {
		const run = { judge: saved.judge, verdicts: latest.verdicts };
		lines.push("", "#### Latest Run", "", formatAgreementReport(measureAgreement(set, run), run));
	}
	return lines.join("\n");
}

/** Markdown for one judge run. */
export function formatAgreementReport(report: AgreementReport, run: JudgeRun): string {
	const lines = [
		`Judge run: ${report.meetsBar ? "meets the bar" : "misses the bar"}.`,
		"",
		`Judge: \`${run.judge.model}\`, prompt \`${run.judge.promptVersion}\`. Bar: ${percent(AGREEMENT_BAR)} agreement on pass versus not pass for each check, and no pass where a person said fail.`,
		"",
		"| Check | Labels | Agreement | Pass on a fail |",
		"|---|---|---|---|",
		...report.checks.map(
			(check) => `| \`${check.check}\` | ${check.pairs} | ${percent(check.agreement)} | ${check.passOnFail.length} |`,
		),
		"",
		"| Group | Agreement | Person pass → judge pass / warn / fail | Person warn → | Person fail → |",
		"|---|---|---|---|---|",
		...report.groups.map((group) => {
			const row = (human: RubricLabel) => RUBRIC_LABELS.map((judge) => group.confusion[human][judge]).join(" / ");
			return `| ${group.group} | ${percent(group.agreement)} | ${row("pass")} | ${row("warn")} | ${row("fail")} |`;
		}),
	];
	if (report.missing.length)
		lines.push(
			"",
			`No verdict for ${report.missing.length} labels: ${report.missing.map((item) => `${item.pageId} ${item.group}`).join(", ")}.`,
		);
	if (report.disagreements.length)
		lines.push(
			"",
			"<details><summary>Disagreements</summary>",
			"",
			"| Page | Group | Person | Judge | Person's note |",
			"|---|---|---|---|---|",
			...report.disagreements.map(
				(pair) =>
					`| ${pair.pageId} | ${pair.group} | ${pair.human} | ${pair.judge} | ${pair.note.replace(/\s+/g, " ").replace(/\|/g, "\\|")} |`,
			),
			"",
			"</details>",
		);
	return lines.join("\n");
}
