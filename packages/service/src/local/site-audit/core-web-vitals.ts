import type { CheckStatus } from "@workspace/site-audit";
import type { CruxFormFactor, CruxProvider, CruxQuery, CruxRecord } from "../../providers/crux";
import type { AuditPageRun, AuditResultRun } from "./audits";
import { type AuditFlow, type CatalogCheck, catalogCheck, scopeIn } from "./catalog";

const CHECK_ID = "core-web-vitals";

/** Google's "good" and "poor" boundaries at the 75th percentile. */
export const VITALS = [
	{ key: "lcpMs", name: "LCP", good: 2500, poor: 4000, show: (v: number) => `${(v / 1000).toFixed(1)} s` },
	{ key: "inpMs", name: "INP", good: 200, poor: 500, show: (v: number) => `${Math.round(v)} ms` },
	{ key: "cls", name: "CLS", good: 0.1, poor: 0.25, show: (v: number) => v.toFixed(2) },
] as const;

/** Phone first, as Google indexes mobile-first; every device together when CrUX has too few phone visits. */
const FORM_FACTORS: readonly CruxFormFactor[] = ["PHONE", "ALL"];

type Rating = "good" | "needs improvement" | "poor";

function rate(value: number, vital: (typeof VITALS)[number]): Rating {
	if (value <= vital.good) return "good";
	return value <= vital.poor ? "needs improvement" : "poor";
}

interface Outcome {
	status: CheckStatus;
	text: string;
	record?: CruxRecord;
}

export function assessRecord(record: CruxRecord): Outcome {
	const rated = VITALS.flatMap((vital) => {
		const value = record[vital.key];
		return value === null ? [] : [{ vital, value, rating: rate(value, vital) }];
	});
	const where = record.scope === "origin" ? `the origin ${record.key}` : record.key;
	const devices = record.formFactor === "PHONE" ? "phone visits" : "visits on every device (too few on phones)";
	if (rated.length === 0) {
		return { status: "not_checked", text: `CrUX has a record for ${where} but no LCP, INP or CLS data.`, record };
	}
	const missing = VITALS.filter((vital) => record[vital.key] === null).map((vital) => vital.name);
	const parts = rated.map(({ vital, value, rating }) => `${vital.name} ${vital.show(value)} (${rating})`);
	const status: CheckStatus = rated.some((r) => r.rating === "poor")
		? "fail"
		: rated.some((r) => r.rating === "needs improvement")
			? "warn"
			: "pass";
	const window = record.lastDate ? `, 28 days to ${record.lastDate}` : "";
	const gaps = missing.length > 0 ? ` CrUX has too little data for ${missing.join(" or ")}.` : "";
	return { status, text: `75th percentile of ${devices} to ${where}${window}: ${parts.join(", ")}.${gaps}`, record };
}

export interface VitalsRun {
	flow: AuditFlow;
	origin: string;
	pages: readonly Pick<AuditPageRun, "url" | "priority">[];
	crux: CruxProvider | null;
	signal: AbortSignal;
}

class Lookups {
	queries = 0;
	constructor(
		private readonly crux: CruxProvider,
		private readonly signal: AbortSignal,
	) {}

	/** The first form factor CrUX has a record for; an error is unchecked unless the audit was cancelled. */
	async read(query: CruxQuery): Promise<CruxRecord | null | Error> {
		try {
			for (const formFactor of FORM_FACTORS) {
				this.queries += 1;
				const record = await this.crux.queryRecord(query, formFactor, this.signal);
				if (record) return record;
			}
			return null;
		} catch (error) {
			if (this.signal.aborted) throw error;
			return error instanceof Error ? error : new Error(String(error));
		}
	}
}

function result(pageUrl: string | null, outcome: Outcome): AuditResultRun {
	const entry = catalogCheck(CHECK_ID) as CatalogCheck;
	const failing = outcome.status === "fail" || outcome.status === "warn";
	return {
		checkId: CHECK_ID,
		pageUrl,
		status: outcome.status,
		evidence: {
			text: outcome.text,
			...(pageUrl && { pages: [pageUrl] }),
			...(outcome.record && { fieldData: { ...outcome.record } }),
		},
		fix: failing ? entry.fix : null,
	};
}

const unreachable = (error: Error): Outcome => ({
	status: "not_checked",
	text: `Couldn't read CrUX: ${error.message}`,
});

function outcomeForOrigin(origin: string, record: CruxRecord | null | Error): Outcome {
	if (record instanceof Error) return unreachable(record);
	if (record) return assessRecord(record);
	return {
		status: "not_checked",
		text: `CrUX has no field data for ${origin}. Sites without enough Chrome visits have none, and that isn't a failure.`,
	};
}

function outcomeForPage(record: CruxRecord | null | Error, origin: Outcome): Outcome {
	if (record instanceof Error) return unreachable(record);
	if (record) return assessRecord(record);
	if (!origin.record) return { status: "not_checked", text: "CrUX has no field data for this page or its origin." };
	return { ...origin, text: `CrUX has no data for this page, so the origin's is used. ${origin.text}` };
}

/**
 * Reads real-user Core Web Vitals from CrUX: the origin for every audit, and each priority page too
 * where the flow judges the check per page. A page CrUX has no record for takes the origin's, as
 * PageSpeed Insights does. No record at all is unchecked: small sites often have too little traffic.
 */
export async function coreWebVitalsResults(run: VitalsRun): Promise<{ results: AuditResultRun[]; queries: number }> {
	if (!run.crux) {
		const text = "CRUX_API_KEY isn't set, so Core Web Vitals weren't read.";
		return { results: [result(null, { status: "not_checked", text })], queries: 0 };
	}
	const lookups = new Lookups(run.crux, run.signal);

	const originOutcome = outcomeForOrigin(run.origin, await lookups.read({ origin: run.origin }));
	const results = [result(null, originOutcome)];

	if (scopeIn(catalogCheck(CHECK_ID) as CatalogCheck, run.flow) === "page") {
		for (const page of run.pages.filter((p) => p.priority.length > 0)) {
			results.push(result(page.url, outcomeForPage(await lookups.read({ url: page.url }), originOutcome)));
		}
	}
	return { results, queries: lookups.queries };
}
