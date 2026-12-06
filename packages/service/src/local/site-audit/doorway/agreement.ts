import { z } from "zod";
import type { ClusterOutcome } from "./audit";
import { type DoorwayEvalSet, labelledOutcome } from "./eval-set";

/** The check is scored only once every saved run's false-positive rate is under this. */
export const FALSE_POSITIVE_BAR = 0.1;

/** And there are at least this many runs. */
export const MIN_EVAL_RUNS = 2;

const OUTCOMES = ["doorway", "partial", "area-specific", "not-area-pages", "not-alike", "not_checked"] as const;

const savedPageSchema = z.object({
	place: z.string().nullable(),
	areaSpecific: z.boolean(),
	reason: z.string(),
	quote: z.string().nullable(),
});

const savedRunSchema = z.object({
	ranAt: z.string(),
	costUsd: z.number(),
	outcomes: z.record(z.string(), z.enum(OUTCOMES)),
	/** The judge's reasons, for reviewing disagreements. */
	details: z.record(
		z.string(),
		z.object({ areaPages: z.boolean(), reason: z.string(), pages: z.array(savedPageSchema) }),
	),
});
export type SavedDoorwayRun = z.infer<typeof savedRunSchema>;

export const doorwayJudgeEvalSchema = z.object({
	judge: z.object({ model: z.string().min(1), promptVersion: z.string().min(1) }),
	runs: z.array(savedRunSchema),
});
export type DoorwayJudgeEval = z.infer<typeof doorwayJudgeEvalSchema>;

/** How bad an outcome is for the site: doorway fails the check, partial warns, the rest pass. */
export function severity(outcome: ClusterOutcome): number {
	if (outcome === "doorway") return 2;
	return outcome === "partial" ? 1 : 0;
}

export interface ClusterPair {
	clusterId: string;
	labelled: ClusterOutcome;
	judged: ClusterOutcome;
}

export interface DoorwayAgreement {
	clusters: number;
	/** Clusters judged at the labelled severity. */
	agreed: number;
	/** Clusters labelled anything but doorway, against which false positives are counted. */
	negatives: number;
	/** Judged worse than labelled: a warning or failure the site doesn't deserve. */
	falsePositives: ClusterPair[];
	falsePositiveRate: number;
	/** Labelled doorway, judged not. */
	missed: ClusterPair[];
	/** Pages in clusters both call area pages, and how many the judge read as the label does. */
	pages: { compared: number; agreed: number };
	/** Labelled clusters the run has no outcome for. Any one misses the bar. */
	missing: string[];
	meetsBar: boolean;
}

export function measureDoorwayAgreement(set: DoorwayEvalSet, run: SavedDoorwayRun): DoorwayAgreement {
	const pairs: ClusterPair[] = [];
	const missing: string[] = [];
	let comparedPages = 0;
	let agreedPages = 0;
	for (const cluster of set.clusters) {
		if (!cluster.label) continue;
		const judged = run.outcomes[cluster.id];
		if (!judged || judged === "not_checked") {
			missing.push(cluster.id);
			continue;
		}
		pairs.push({ clusterId: cluster.id, labelled: labelledOutcome(cluster.label), judged });
		const detail = run.details[cluster.id];
		if (cluster.label.areaPages && detail?.areaPages) {
			cluster.label.pages.forEach((page, index) => {
				comparedPages++;
				if (detail.pages[index]?.areaSpecific === page.areaSpecific) agreedPages++;
			});
		}
	}
	const negatives = pairs.filter((pair) => severity(pair.labelled) < 2);
	const falsePositives = negatives.filter((pair) => severity(pair.judged) > severity(pair.labelled));
	const falsePositiveRate = negatives.length === 0 ? 1 : falsePositives.length / negatives.length;
	return {
		clusters: pairs.length,
		agreed: pairs.filter((pair) => severity(pair.judged) === severity(pair.labelled)).length,
		negatives: negatives.length,
		falsePositives,
		falsePositiveRate,
		missed: pairs.filter((pair) => severity(pair.labelled) === 2 && severity(pair.judged) < 2),
		pages: { compared: comparedPages, agreed: agreedPages },
		missing,
		meetsBar: missing.length === 0 && falsePositiveRate < FALSE_POSITIVE_BAR,
	};
}

/** Whether the saved runs let the check be scored: enough runs, each under the bar. */
export function doorwayEvalMeetsBar(set: DoorwayEvalSet, saved: DoorwayJudgeEval): boolean {
	return saved.runs.length >= MIN_EVAL_RUNS && saved.runs.every((run) => measureDoorwayAgreement(set, run).meetsBar);
}

const percent = (value: number) => `${Math.round(value * 1000) / 10}%`;

export function formatDoorwayEvalReport(set: DoorwayEvalSet, saved: DoorwayJudgeEval): string {
	const lines = [
		`### Doorway judge: ${saved.judge.model}, prompt ${saved.judge.promptVersion}`,
		"",
		`Bar: a false-positive rate under ${percent(FALSE_POSITIVE_BAR)} on every run, over at least ${MIN_EVAL_RUNS} runs. Met: ${doorwayEvalMeetsBar(set, saved) ? "yes" : "no"}.`,
		"",
		"| Run | Clusters | Same severity | False positives | FP rate | Missed doorways | Pages agreed | Cost |",
		"|---|---|---|---|---|---|---|---|",
	];
	const reports = saved.runs.map((run) => ({ run, report: measureDoorwayAgreement(set, run) }));
	for (const { run, report } of reports) {
		lines.push(
			`| ${run.ranAt.slice(0, 16)} | ${report.clusters} | ${report.agreed} | ${report.falsePositives.length} of ${report.negatives} | ${percent(report.falsePositiveRate)} | ${report.missed.length} | ${report.pages.agreed} of ${report.pages.compared} | $${run.costUsd.toFixed(2)} |`,
		);
	}
	const disagreements = reports.flatMap(({ run, report }) =>
		[...report.falsePositives, ...report.missed].map((pair) => ({ run, pair })),
	);
	if (disagreements.length > 0) {
		lines.push("", "False positives and missed doorways:", "");
		for (const { run, pair } of disagreements) {
			lines.push(
				`- ${pair.clusterId} (${run.ranAt.slice(0, 16)}): labelled ${pair.labelled}, judged ${pair.judged}. ${run.details[pair.clusterId]?.reason ?? ""}`,
			);
		}
	}
	const missing = [...new Set(reports.flatMap(({ report }) => report.missing))];
	if (missing.length > 0) lines.push("", `No verdict: ${missing.join(", ")}.`);
	return lines.join("\n");
}
