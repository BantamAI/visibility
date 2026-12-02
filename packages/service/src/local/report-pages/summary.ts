import type { CitationCategory } from "@workspace/lib/citations/domain-categories";
import type { FidelityTier } from "@workspace/lib/providers";
import { type Proportion, wilsonInterval } from "../local-metrics/interval";
import { type MetricRun, mentionRate, type ShareOfVoice, shareOfVoice } from "../local-metrics/metrics";
import { passRate, type RouteHealth, type RouteIdentity, type RouteWeek, routeKey } from "../location-canaries/weeks";

const DAY_MS = 86_400_000;

/** `lookbackDays` whole UTC days, the last of them the day of `now`. */
export function reportWindow(now: Date, lookbackDays: number): { since: Date; until: Date } {
	const until = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + DAY_MS;
	return { since: new Date(until - lookbackDays * DAY_MS), until: new Date(until) };
}

/** The tiers whose answers don't come from the point itself: an API's approximate location, or a city named in the prompt. */
export const APPROXIMATION_TIERS: readonly FidelityTier[] = ["T4", "T5"];

export interface EngineCanary {
	checks: number;
	judged: number;
	passed: number;
	/** Null when no canary could be judged. */
	rate: number | null;
	/** One of the engine's routes is paused because its canaries kept failing. */
	degraded: boolean;
}

export interface EngineSummary {
	model: string;
	mentionRate: Proportion;
	tiers: Record<FidelityTier, number>;
	/** Every answer is an API approximation (T4 or T5), so none was asked from the point itself. */
	approximation: boolean;
	/** Canaries of the routes its answers came through; null when none has run. */
	canary: EngineCanary | null;
}

const emptyTiers = (): Record<FidelityTier, number> => ({ T1: 0, T2: 0, T3: 0, T4: 0, T5: 0 });

/**
 * Each engine's mention rate, the tiers its answers were located at, and the canary pass rate of
 * the routes they came through over `canaryWeeks`. Most answers first.
 */
export function engineSummaries(
	runs: readonly MetricRun[],
	routes: readonly RouteIdentity[],
	canaryWeeks: readonly RouteWeek[],
	health: ReadonlyMap<string, RouteHealth>,
): EngineSummary[] {
	const models = [...new Set(runs.map((run) => run.model))];
	return models
		.map((model) => {
			const own = runs.filter((run) => run.model === model);
			const tiers = emptyTiers();
			for (const run of own) tiers[run.tier]++;
			const keys = new Set(routes.filter((route) => route.model === model).map(routeKey));
			const weeks = canaryWeeks.filter((week) => keys.has(routeKey(week)));
			const counts = weeks.reduce(
				(sum, week) => ({
					checks: sum.checks + week.checks,
					judged: sum.judged + week.judged,
					passed: sum.passed + week.passed,
				}),
				{ checks: 0, judged: 0, passed: 0 },
			);
			const degraded = [...keys].some((key) => health.get(key)?.degraded ?? false);
			return {
				model,
				mentionRate: mentionRate(own),
				tiers,
				approximation: own.every((run) => APPROXIMATION_TIERS.includes(run.tier)),
				canary: counts.checks === 0 && !degraded ? null : { ...counts, rate: passRate(counts), degraded },
			};
		})
		.sort((a, b) => b.mentionRate.trials - a.mentionRate.trials || a.model.localeCompare(b.model));
}

export interface TrackedCompetitor {
	areaId: string;
	name: string;
	website: string | null;
}

export interface AreaCompetition {
	areaId: string;
	areaName: string;
	mentionRate: Proportion;
	shareOfVoice: ShareOfVoice;
	/** Every competitor tracked in the area, named in answers or not, most mentions first. */
	competitors: { name: string; website: string | null; mentions: number; rate: Proportion }[];
}

/** Per area: how often its answers name the subject and each tracked competitor, and their share of voice. */
export function areaCompetition(
	areas: readonly { id: string; name: string }[],
	runs: readonly MetricRun[],
	tracked: readonly TrackedCompetitor[],
): AreaCompetition[] {
	return areas.map((area) => {
		const own = runs.filter((run) => run.areaId === area.id);
		const sov = shareOfVoice(own);
		const mentions = new Map(sov.competitors.map(({ name, mentions: count }) => [name, count]));
		const competitors = tracked
			.filter((competitor) => competitor.areaId === area.id)
			.map(({ name, website }) => ({
				name,
				website,
				mentions: mentions.get(name) ?? 0,
				rate: wilsonInterval(mentions.get(name) ?? 0, own.length),
			}))
			.sort((a, b) => b.mentions - a.mentions || a.name.localeCompare(b.name));
		return { areaId: area.id, areaName: area.name, mentionRate: mentionRate(own), shareOfVoice: sov, competitors };
	});
}

export interface CitedSource {
	runId: string;
	model: string;
	domain: string;
	category: CitationCategory;
}

export interface TopSource {
	domain: string;
	category: CitationCategory;
	/** Located answers citing it. */
	runs: number;
	/** Of those, the answers that name the subject. */
	namingSubject: number;
	engines: string[];
}

/** The domains the located answers cite most, with how many of those answers name the subject. */
export function topSources(cited: readonly CitedSource[], namingRuns: ReadonlySet<string>, limit: number): TopSource[] {
	const tallies = new Map<
		string,
		{ runs: Set<string>; engines: Set<string>; categories: Map<CitationCategory, number> }
	>();
	for (const citation of cited) {
		const tally = tallies.get(citation.domain) ?? { runs: new Set(), engines: new Set(), categories: new Map() };
		tallies.set(citation.domain, tally);
		tally.runs.add(citation.runId);
		tally.engines.add(citation.model);
		tally.categories.set(citation.category, (tally.categories.get(citation.category) ?? 0) + 1);
	}
	return [...tallies]
		.map(([domain, tally]) => ({
			domain,
			category: [...tally.categories].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
			runs: tally.runs.size,
			namingSubject: [...tally.runs].filter((runId) => namingRuns.has(runId)).length,
			engines: [...tally.engines].sort(),
		}))
		.sort((a, b) => b.runs - a.runs || a.domain.localeCompare(b.domain))
		.slice(0, limit);
}
