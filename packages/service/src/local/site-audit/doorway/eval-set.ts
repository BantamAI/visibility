import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { type DoorwayJudgeEval, doorwayJudgeEvalSchema } from "./agreement";
import { type ClusterOutcome, clusterOutcome } from "./audit";
import type { ClusterPage } from "./reader";

export const DOORWAY_EVAL_DIR = fileURLToPath(new URL("../../../../../../evals/site-audit/doorway/", import.meta.url));

export const MIN_LABELLED_CLUSTERS = 30;
/** Below this many clusters labelled anything but doorway, a false-positive rate under 10% means one mistake or none. */
export const MIN_NEGATIVE_CLUSTERS = 10;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const pageLabelSchema = z.object({ areaSpecific: z.boolean(), note: z.string() });

const clusterLabelSchema = z.object({
	labeller: z.string().min(1),
	labelledAt: day,
	/** The pages are each for a different place. */
	areaPages: z.boolean(),
	note: z.string().min(1),
	/** By the page's index in its cluster file, from 0. */
	pages: z.array(pageLabelSchema),
});

const evalClusterSchema = z.object({
	id: z.string().regex(/^[a-z0-9-]+$/),
	trade: z.string().min(1),
	capturedAt: day,
	/** Pages on the site that the crawl's detector put in this group; the file holds the ones read. */
	clusterSize: z.number().int().positive(),
	label: clusterLabelSchema.nullable(),
});

export const doorwayEvalSetSchema = z.object({ clusters: z.array(evalClusterSchema) });
export type DoorwayEvalSet = z.infer<typeof doorwayEvalSetSchema>;
export type EvalCluster = z.infer<typeof evalClusterSchema>;
export type ClusterLabel = z.infer<typeof clusterLabelSchema>;

const clusterPageSchema = z.object({ url: z.string().url(), title: z.string(), text: z.string() });

export const clusterPath = (id: string, dir = DOORWAY_EVAL_DIR) => join(dir, "clusters", `${id}.json`);

export function readDoorwayEvalSet(dir = DOORWAY_EVAL_DIR): DoorwayEvalSet {
	return doorwayEvalSetSchema.parse(JSON.parse(readFileSync(join(dir, "set.json"), "utf8")));
}

export function writeDoorwayEvalSet(set: DoorwayEvalSet, dir = DOORWAY_EVAL_DIR): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "set.json"), `${JSON.stringify(doorwayEvalSetSchema.parse(set), null, "\t")}\n`);
}

export function readClusterPages(id: string, dir = DOORWAY_EVAL_DIR): ClusterPage[] {
	return z.array(clusterPageSchema).parse(JSON.parse(readFileSync(clusterPath(id, dir), "utf8")));
}

export function writeClusterPages(id: string, pages: readonly ClusterPage[], dir = DOORWAY_EVAL_DIR): void {
	const path = clusterPath(id, dir);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(z.array(clusterPageSchema).parse(pages), null, "\t")}\n`);
}

/** What the check would make of a cluster labelled this way. */
export const labelledOutcome = (label: ClusterLabel): ClusterOutcome => clusterOutcome(label);

function clusterErrors(cluster: EvalCluster, dir: string): string[] {
	if (!existsSync(clusterPath(cluster.id, dir))) return [`${cluster.id} has no cluster file`];
	const { label } = cluster;
	if (!label) return [];
	const pages = readClusterPages(cluster.id, dir).length;
	const errors =
		label.pages.length === pages ? [] : [`${cluster.id} has ${pages} pages but ${label.pages.length} page labels`];
	label.pages.forEach((page, index) => {
		if (label.areaPages && !page.note.trim()) errors.push(`${cluster.id} page ${index} has no note`);
		if (!label.areaPages && page.areaSpecific)
			errors.push(`${cluster.id} page ${index} is area-specific in a group that isn't area pages`);
	});
	return errors;
}

function coverageErrors(set: DoorwayEvalSet): string[] {
	const labelled = set.clusters.flatMap((cluster) => (cluster.label ? [cluster.label] : []));
	const negatives = labelled.filter((label) => labelledOutcome(label) !== "doorway").length;
	return [
		...(labelled.length < MIN_LABELLED_CLUSTERS
			? [`Labelled clusters: ${labelled.length}; the set needs at least ${MIN_LABELLED_CLUSTERS}`]
			: []),
		...(negatives < MIN_NEGATIVE_CLUSTERS
			? [`Clusters labelled anything but doorway: ${negatives}; the set needs at least ${MIN_NEGATIVE_CLUSTERS}`]
			: []),
	];
}

/** Problems that make the eval's numbers meaningless; the runner refuses to report while any remain. */
export function reviewDoorwayEvalSet(set: DoorwayEvalSet, dir = DOORWAY_EVAL_DIR): string[] {
	const ids = set.clusters.map((cluster) => cluster.id);
	const repeated = ids.filter((id, index) => ids.indexOf(id) !== index).map((id) => `${id} appears more than once`);
	return [...repeated, ...set.clusters.flatMap((cluster) => clusterErrors(cluster, dir)), ...coverageErrors(set)];
}

const runsPath = (judge: { model: string; promptVersion: string }, dir: string) =>
	join(dir, "runs", `${judge.model}--${judge.promptVersion}.json`);

/** The saved runs of this judge over the eval set; none when it has never been run. */
export function readDoorwayJudgeEval(
	judge: { model: string; promptVersion: string },
	dir = DOORWAY_EVAL_DIR,
): DoorwayJudgeEval {
	const path = runsPath(judge, dir);
	return existsSync(path)
		? doorwayJudgeEvalSchema.parse(JSON.parse(readFileSync(path, "utf8")))
		: { judge: { model: judge.model, promptVersion: judge.promptVersion }, runs: [] };
}

export function writeDoorwayJudgeEval(saved: DoorwayJudgeEval, dir = DOORWAY_EVAL_DIR): void {
	const path = runsPath(saved.judge, dir);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(doorwayJudgeEvalSchema.parse(saved), null, "\t")}\n`);
}
