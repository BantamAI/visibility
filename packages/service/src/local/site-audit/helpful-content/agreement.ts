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

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

/** Markdown for the PR that changes the judge's prompt or model. */
export function formatAgreementReport(report: AgreementReport, run: JudgeRun): string {
	const lines = [
		`### Helpful-content eval: ${report.meetsBar ? "meets the bar" : "misses the bar"}`,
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
