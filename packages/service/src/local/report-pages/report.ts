import { extractDomain } from "@workspace/lib/citations/domain-categories";
import { classifyUrl } from "@workspace/lib/citations/domain-lists";
import { db } from "@workspace/lib/db/db";
import { brands, citations, promptRuns } from "@workspace/lib/db/schema";
import { and, asc, desc, eq, gte, isNotNull, lt } from "drizzle-orm";
import { type ActionLogEntry, actionLog } from "../action-log";
import { areaCitationGaps, type CitationGap, ownedDomains } from "../citation-gaps";
import { type CheckedClaim, type FactAccuracyReport, factAccuracy } from "../fact-accuracy";
import { type HeatMapPoint, type HeatMapScan, listHeatMapScans, loadMetricRuns, scanHeatMap } from "../local-metrics";
import { computeLocalMetrics, type LocalMetrics, type MetricRun } from "../local-metrics/metrics";
import { degradedRoutes, loadRouteWeeks } from "../location-canaries";
import { addWeeks, weekStartOf } from "../location-canaries/weeks";
import { areaCompetitors, type ReportLinkKind, runLocations, subjectServiceAreas } from "../schema";
import { type ReportReadiness, reportReadiness } from "./readiness";
import {
	type AreaCompetition,
	areaCompetition,
	type EngineSummary,
	engineSummaries,
	reportWindow,
	type TopSource,
	topSources,
} from "./summary";

/** Finished weeks of canaries behind each engine's pass rate. */
export const CANARY_REPORT_WEEKS = 4;
const HEAT_MAPS_SHOWN = 6;
const SOURCES_SHOWN = 10;
const GAPS_SHOWN = 10;
const MISMATCHES_SHOWN = 25;

export interface ReportOptions {
	kind: ReportLinkKind;
	lookbackDays: number;
	now?: Date;
}

export type ReportGap = Omit<CitationGap, "promptIds">;

export interface AreaGaps {
	areaId: string;
	areaName: string;
	trackedCompetitors: number;
	runs: number;
	gaps: ReportGap[];
}

export type ReportMismatch = Omit<CheckedClaim, "runId" | "promptId">;

/** What a report shows of a logged action: no staff note, who marked it or what it cost. */
export type ReportAction = Pick<
	ActionLogEntry,
	| "id"
	| "kind"
	| "title"
	| "factKind"
	| "areaName"
	| "doneOn"
	| "recheckDueOn"
	| "recheckStatus"
	| "comparison"
	| "siteFix"
> & { prompts: string[] };

export interface LocalReport {
	kind: ReportLinkKind;
	subject: { name: string; website: string };
	since: Date;
	until: Date;
	generatedAt: Date;
	areas: { id: string; name: string }[];
	/** Null without a service area, when there's nothing local to report. */
	metrics: LocalMetrics | null;
	engines: EngineSummary[];
	/** Finished weeks behind each engine's canary pass rate. */
	canaryWeeks: number;
	heatMaps: { scan: HeatMapScan; points: HeatMapPoint[] }[];
	competition: AreaCompetition[];
	sources: TopSource[];
	gaps: AreaGaps[];
	facts: Pick<FactAccuracyReport, "source" | "answers" | "total"> & { mismatches: ReportMismatch[] };
	/** The site readiness audit, scored apart from everything above; null before the first audit completes. */
	readiness: ReportReadiness | null;
	/** Only a client's report lists what was done; a prospect's is an audit before any work. */
	actions: ReportAction[] | null;
}

type Window = { since: Date; until: Date };

/** The engines and vendors the subject's located answers in the window came through. */
async function routesUsed(subjectId: string, since: Date, until: Date) {
	const rows = await db
		.selectDistinct({ model: promptRuns.model, provider: promptRuns.provider })
		.from(runLocations)
		.innerJoin(promptRuns, eq(promptRuns.id, runLocations.runId))
		.where(
			and(
				eq(runLocations.subjectId, subjectId),
				isNotNull(promptRuns.provider),
				gte(promptRuns.createdAt, since),
				lt(promptRuns.createdAt, until),
			),
		);
	return rows.flatMap(({ model, provider }) => (provider ? [{ model, provider }] : []));
}

async function engineRows(subjectId: string, runs: readonly MetricRun[], window: Window, now: Date) {
	const current = weekStartOf(now);
	const [routes, weeks, health] = await Promise.all([
		routesUsed(subjectId, window.since, window.until),
		loadRouteWeeks(addWeeks(current, -CANARY_REPORT_WEEKS)),
		degradedRoutes(now),
	]);
	return engineSummaries(
		runs,
		routes,
		weeks.filter((week) => week.weekStart < current),
		health,
	);
}

async function heatMaps(subjectId: string, window: Window) {
	const scans = (await listHeatMapScans(subjectId, window)).slice(0, HEAT_MAPS_SHOWN);
	const maps = await Promise.all(scans.map((scan) => scanHeatMap(scan.id)));
	return maps.filter((map) => map !== null);
}

async function sources(
	subjectId: string,
	window: Window,
	namingRuns: ReadonlySet<string>,
	websites: (string | null)[],
) {
	const [cited, owned] = await Promise.all([
		db
			.select({
				runId: citations.promptRunId,
				model: promptRuns.model,
				domain: citations.domain,
				url: citations.url,
				title: citations.title,
			})
			.from(citations)
			.innerJoin(runLocations, eq(runLocations.runId, citations.promptRunId))
			.innerJoin(promptRuns, eq(promptRuns.id, citations.promptRunId))
			.where(
				and(
					eq(citations.brandId, subjectId),
					gte(promptRuns.createdAt, window.since),
					lt(promptRuns.createdAt, window.until),
				),
			),
		ownedDomains(subjectId, websites),
	]);
	return topSources(
		cited.map((citation) => {
			const domain = extractDomain(citation.domain) || citation.domain;
			return {
				runId: citation.runId,
				model: citation.model,
				domain,
				category: classifyUrl(domain, citation.url, citation.title, owned.brandDomains, owned.competitorDomains),
			};
		}),
		namingRuns,
		SOURCES_SHOWN,
	);
}

async function areaGaps(subjectId: string, areas: { id: string; name: string }[], window: Window): Promise<AreaGaps[]> {
	return Promise.all(
		areas.map(async (area) => {
			const result = await areaCitationGaps(subjectId, { areaId: area.id, ...window });
			return {
				areaId: area.id,
				areaName: area.name,
				trackedCompetitors: result.trackedCompetitors,
				runs: result.runs,
				gaps: result.gaps.slice(0, GAPS_SHOWN).map(({ promptIds: _, ...gap }) => gap),
			};
		}),
	);
}

async function facts(subjectId: string, window: Window): Promise<LocalReport["facts"]> {
	const report = await factAccuracy(subjectId, window);
	return {
		source: report.source,
		answers: report.answers,
		total: report.total,
		mismatches: report.claims
			.filter((claim) => claim.verdict === "mismatch")
			.slice(0, MISMATCHES_SHOWN)
			.map(({ runId: _run, promptId: _prompt, ...claim }) => claim),
	};
}

async function actions(subjectId: string): Promise<ReportAction[]> {
	return (await actionLog(subjectId)).map((entry) => ({
		id: entry.id,
		kind: entry.kind,
		title: entry.title,
		factKind: entry.factKind,
		areaName: entry.areaName,
		prompts: entry.prompts.map(({ text }) => text),
		doneOn: entry.doneOn,
		recheckDueOn: entry.recheckDueOn,
		recheckStatus: entry.recheckStatus,
		comparison: entry.comparison,
		siteFix: entry.siteFix,
	}));
}

/**
 * The subject's local report over the last `lookbackDays` days, as a shared link shows it: each
 * figure on its own with its interval (ADR-32). Runs in the subject's scope.
 */
export async function localReport(subjectId: string, options: ReportOptions): Promise<LocalReport | null> {
	const now = options.now ?? new Date();
	const window = reportWindow(now, options.lookbackDays);
	const [[subject], areas, tracked] = await Promise.all([
		db.select({ name: brands.name, website: brands.website }).from(brands).where(eq(brands.id, subjectId)),
		db
			.select({ id: subjectServiceAreas.id, name: subjectServiceAreas.name })
			.from(subjectServiceAreas)
			.where(eq(subjectServiceAreas.subjectId, subjectId))
			.orderBy(desc(subjectServiceAreas.isPrimary), asc(subjectServiceAreas.createdAt)),
		db
			.select({ areaId: areaCompetitors.areaId, name: areaCompetitors.name, website: areaCompetitors.website })
			.from(areaCompetitors)
			.where(and(eq(areaCompetitors.subjectId, subjectId), eq(areaCompetitors.tracked, true))),
	]);
	if (!subject) return null;

	const runs = areas.length === 0 ? [] : await loadMetricRuns(subjectId, window);
	const namingRuns = new Set(runs.filter((run) => run.subject).map((run) => run.runId));
	const [engines, maps, cited, gaps, claims, done, site] = await Promise.all([
		engineRows(subjectId, runs, window, now),
		heatMaps(subjectId, window),
		sources(
			subjectId,
			window,
			namingRuns,
			tracked.map(({ website }) => website),
		),
		areaGaps(subjectId, areas, window),
		facts(subjectId, window),
		options.kind === "client" ? actions(subjectId) : null,
		reportReadiness(subjectId, options.kind, window),
	]);

	return {
		kind: options.kind,
		subject,
		...window,
		generatedAt: now,
		areas,
		metrics: areas.length === 0 ? null : computeLocalMetrics(runs, window.since, window.until),
		engines,
		canaryWeeks: CANARY_REPORT_WEEKS,
		heatMaps: maps,
		competition: areaCompetition(areas, runs, tracked),
		sources: cited,
		gaps,
		facts: claims,
		readiness: site,
		actions: done,
	};
}
