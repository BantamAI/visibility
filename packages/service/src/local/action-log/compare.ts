import { type Proportion, wilsonInterval } from "../local-metrics/interval";

/**
 * `mention_rate`: the share of answers naming the subject. `fact_mismatch_rate`: the share of answers
 * with a wrong claim of the corrected fact's kind, where lower is better.
 */
export type ActionMetric = "mention_rate" | "fact_mismatch_rate";

/** One answered run of a scan before the action or of its re-check. */
export interface RunOutcome {
	model: string;
	/** Whether its mentions (or claims) have been read; an unread run doesn't count either way. */
	read: boolean;
	/** Whether it names the subject, or makes a wrong claim of the fact's kind. */
	hit: boolean;
}

/**
 * `up` or `down` only when the two 95% intervals don't overlap. That's stricter than a test of the
 * difference, so a real change can still show as `unclear`.
 */
export type Change = "up" | "down" | "unclear";

export interface RateChange {
	before: Proportion;
	after: Proportion;
	/** Null until both sides have answers. */
	change: Change | null;
}

export interface ActionComparison {
	metric: ActionMetric;
	overall: RateChange;
	/** Engines with answers on either side, most answers first. */
	byModel: (RateChange & { model: string })[];
	/** Answered runs still waiting to be read, left out of the rates. */
	unread: { before: number; after: number };
}

export function changeOf(before: Proportion, after: Proportion): Change | null {
	if (before.trials === 0 || after.trials === 0) return null;
	if ((after.low ?? 0) > (before.high ?? 1)) return "up";
	if ((after.high ?? 1) < (before.low ?? 0)) return "down";
	return "unclear";
}

function rate(outcomes: readonly RunOutcome[]): Proportion {
	const read = outcomes.filter((outcome) => outcome.read);
	return wilsonInterval(read.filter((outcome) => outcome.hit).length, read.length);
}

function rateChange(before: readonly RunOutcome[], after: readonly RunOutcome[]): RateChange {
	const b = rate(before);
	const a = rate(after);
	return { before: b, after: a, change: changeOf(b, a) };
}

export function compareOutcomes(
	metric: ActionMetric,
	before: readonly RunOutcome[],
	after: readonly RunOutcome[],
): ActionComparison {
	const models = [...new Set([...before, ...after].map(({ model }) => model))];
	const ofModel = (outcomes: readonly RunOutcome[], model: string) => outcomes.filter((o) => o.model === model);
	const byModel = models
		.map((model) => ({ model, ...rateChange(ofModel(before, model), ofModel(after, model)) }))
		.sort(
			(x, y) => y.before.trials + y.after.trials - (x.before.trials + x.after.trials) || x.model.localeCompare(y.model),
		);
	return {
		metric,
		overall: rateChange(before, after),
		byModel,
		unread: {
			before: before.filter((outcome) => !outcome.read).length,
			after: after.filter((outcome) => !outcome.read).length,
		},
	};
}
