import { db } from "@workspace/lib/db/db";
import { promptRuns, prompts } from "@workspace/lib/db/schema";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { factAccuracy, type LoadApiFacts } from "../fact-accuracy";
import type { FactKind } from "../fact-accuracy/extract";
import {
	type GridScan,
	gridScanRuns,
	gridScans,
	localMentions,
	runLocations,
	type SubjectAction,
	type SubjectActionKind,
	subjectActions,
	subjectServiceAreas,
} from "../schema";
import { type ActionComparison, compareOutcomes, type RunOutcome } from "./compare";
import { baselineScans, recheckDueOn } from "./recheck";
import { type SiteFixComparison, siteFixComparisons } from "./site-fix";

/**
 * `waiting` for its day; `nothing_to_recheck` when its prompts had no scan before it was done. A
 * site fix is `running` until both its pages' audit and its prompts' scans are done, and is never
 * `nothing_to_recheck`, since its pages are always audited again.
 */
export type RecheckStatus = "waiting" | "running" | "complete" | "nothing_to_recheck";

export interface ActionLogEntry {
	id: string;
	kind: SubjectActionKind;
	title: string;
	factKind: FactKind | null;
	areaName: string | null;
	prompts: { id: string; text: string }[];
	note: string | null;
	doneOn: string;
	recheckAfterDays: number;
	recheckDueOn: string;
	recheckStatus: RecheckStatus;
	/** The baseline scans' estimated cost while waiting, then the re-check's own estimate. */
	recheckEstimateUsd: number | null;
	markedBy: string;
	createdAt: string;
	/** Answers to its prompts before and after; empty for a site fix no answer cites. */
	comparison: ActionComparison;
	/** A site fix's check before and after; null for any other kind. */
	siteFix: SiteFixComparison | null;
}

interface ScannedRun {
	runId: string;
	scanId: string;
	model: string;
	mentionsRead: boolean;
	claimsRead: boolean;
	named: boolean;
}

async function answeredRuns(scanIds: readonly string[]): Promise<ScannedRun[]> {
	if (scanIds.length === 0) return [];
	return db
		.select({
			runId: runLocations.runId,
			scanId: gridScanRuns.scanId,
			model: promptRuns.model,
			mentionsRead: sql<boolean>`${runLocations.localMentionsStamp} IS NOT NULL`,
			claimsRead: sql<boolean>`${runLocations.factClaimsVersion} IS NOT NULL`,
			named: sql<boolean>`EXISTS (SELECT 1 FROM ${localMentions} m WHERE m.run_id = ${runLocations.runId} AND m.competitor_name IS NULL AND m.counted)`,
		})
		.from(gridScanRuns)
		.innerJoin(runLocations, eq(runLocations.runId, gridScanRuns.runId))
		.innerJoin(promptRuns, eq(promptRuns.id, gridScanRuns.runId))
		.where(and(inArray(gridScanRuns.scanId, [...scanIds]), eq(gridScanRuns.status, "answered")));
}

/** Runs with a wrong claim, by the kinds they get wrong. */
async function mismatchedRuns(subjectId: string, runIds: readonly string[], loadApiFacts?: LoadApiFacts) {
	const wrong = new Map<string, Set<FactKind>>();
	if (runIds.length === 0) return wrong;
	const report = await factAccuracy(subjectId, { runIds }, loadApiFacts);
	for (const claim of report.claims) {
		if (claim.verdict !== "mismatch") continue;
		const kinds = wrong.get(claim.runId) ?? new Set<FactKind>();
		kinds.add(claim.kind);
		wrong.set(claim.runId, kinds);
	}
	return wrong;
}

function statusOf(action: SubjectAction, recheck: readonly GridScan[], siteFix?: SiteFixComparison): RecheckStatus {
	const scansRunning = recheck.some((scan) => scan.status === "running");
	if (siteFix) {
		if (!siteFix.recheck) return action.recheckStartedAt && scansRunning ? "running" : "waiting";
		const auditing = siteFix.recheck.status !== "complete";
		return auditing || scansRunning || !action.recheckStartedAt ? "running" : "complete";
	}
	if (!action.recheckStartedAt) return "waiting";
	if (recheck.length === 0) return "nothing_to_recheck";
	return scansRunning ? "running" : "complete";
}

const estimateOf = (scans: readonly GridScan[]) =>
	scans.some((scan) => scan.estimatedCostUsd === null)
		? null
		: scans.reduce((sum, scan) => sum + (scan.estimatedCostUsd ?? 0), 0);

/**
 * Every action logged for the subject, newest first, each with its prompts' answers on the
 * baseline scans and on its re-check compared. Runs in the caller's subject scope.
 */
export async function actionLog(subjectId: string, loadApiFacts?: LoadApiFacts): Promise<ActionLogEntry[]> {
	const actions = await db
		.select({ action: subjectActions, areaName: subjectServiceAreas.name })
		.from(subjectActions)
		.leftJoin(subjectServiceAreas, eq(subjectServiceAreas.id, subjectActions.areaId))
		.where(eq(subjectActions.subjectId, subjectId))
		.orderBy(desc(subjectActions.doneOn), desc(subjectActions.createdAt));
	if (actions.length === 0) return [];

	const actionIds = actions.map(({ action }) => action.id);
	const [baselines, rechecks, promptRows, siteFixes] = await Promise.all([
		Promise.all(actions.map(({ action }) => baselineScans(action))),
		db
			.select()
			.from(gridScans)
			.where(and(eq(gridScans.subjectId, subjectId), inArray(gridScans.actionId, actionIds))),
		db
			.select({ id: prompts.id, text: prompts.value })
			.from(prompts)
			.where(
				and(
					eq(prompts.brandId, subjectId),
					inArray(prompts.id, [...new Set(actions.flatMap(({ action }) => action.promptIds))]),
				),
			),
		siteFixComparisons(actions.map(({ action }) => action)),
	]);

	const scanIds = [...new Set([...baselines.flat(), ...rechecks].map((scan) => scan.id))];
	const runs = await answeredRuns(scanIds);
	const factRuns = new Set(
		actions.flatMap(({ action }, i) =>
			action.kind === "fact_mismatch"
				? [...baselines[i], ...rechecks.filter((scan) => scan.actionId === action.id)].map((scan) => scan.id)
				: [],
		),
	);
	const wrong = await mismatchedRuns(
		subjectId,
		runs.filter((run) => factRuns.has(run.scanId)).map((run) => run.runId),
		loadApiFacts,
	);
	const promptText = new Map(promptRows.map((row) => [row.id, row.text]));

	return actions.map(({ action, areaName }, i) => {
		const recheck = rechecks.filter((scan) => scan.actionId === action.id);
		const outcomes = (scans: readonly GridScan[]): RunOutcome[] => {
			const ids = new Set(scans.map((scan) => scan.id));
			return runs
				.filter((run) => ids.has(run.scanId))
				.map((run) =>
					action.factKind
						? { model: run.model, read: run.claimsRead, hit: wrong.get(run.runId)?.has(action.factKind) ?? false }
						: { model: run.model, read: run.mentionsRead, hit: run.named },
				);
		};
		const siteFix = siteFixes.get(action.id);
		const status = statusOf(action, recheck, siteFix);
		return {
			id: action.id,
			kind: action.kind,
			title: action.title,
			factKind: action.factKind,
			areaName,
			prompts: action.promptIds.flatMap((id) => {
				const text = promptText.get(id);
				return text === undefined ? [] : [{ id, text }];
			}),
			note: action.note,
			doneOn: action.doneOn,
			recheckAfterDays: action.recheckAfterDays,
			recheckDueOn: recheckDueOn(action),
			recheckStatus: status,
			recheckEstimateUsd: estimateOf(status === "waiting" ? baselines[i] : recheck),
			markedBy: action.markedBy,
			createdAt: action.createdAt.toISOString(),
			comparison: compareOutcomes(
				action.factKind ? "fact_mismatch_rate" : "mention_rate",
				outcomes(baselines[i]),
				outcomes(recheck),
			),
			siteFix: siteFix ?? null,
		};
	});
}
