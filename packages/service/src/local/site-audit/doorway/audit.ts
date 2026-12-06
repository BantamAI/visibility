import type { SiteAuditDoorwayCluster } from "../../schema";
import type { AuditResultRun } from "../audits";
import { type CatalogCheck, catalogCheck } from "../catalog";
import type { SiteWideInput } from "../site-wide";
import { doorwayClusters, JUDGED_CLUSTERS, MIN_CLUSTER_PAGES, samplePages } from "./clusters";
import { DOORWAY_JUDGE, type DoorwayJudgeCall, DoorwayJudgeError, judgeCluster } from "./judge";
import { type ClusterPage, readCluster } from "./reader";

export const DOORWAY_CHECK = "doorway-risk";

/**
 * Below this median share of each page's text found on the group's other pages, the pages read as
 * their own pages rather than one page with a word swapped, and aren't judged.
 */
export const MIN_SHARED_SHARE = 0.5;

export interface DoorwayAudit {
	input: SiteWideInput;
	/** Fetches a page and reads its text; null when it didn't answer with HTML. */
	fetchPage: (url: string) => Promise<ClusterPage | null>;
	call: DoorwayJudgeCall | null;
	recordSpend: (spend: { model: string; costUsd: number }) => Promise<void>;
	signal: AbortSignal;
}

export type ClusterOutcome = SiteAuditDoorwayCluster["outcome"];

/** Doorway when most pages read add nothing for their place, partial when some don't. */
export function clusterOutcome(judgement: {
	areaPages: boolean;
	pages: readonly { areaSpecific: boolean }[];
}): ClusterOutcome {
	if (!judgement.areaPages) return "not-area-pages";
	const thin = judgement.pages.filter((page) => !page.areaSpecific).length;
	if (thin * 2 > judgement.pages.length) return "doorway";
	return thin > 0 ? "partial" : "area-specific";
}

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

function pathOf(url: string): string {
	try {
		const parsed = new URL(url);
		return `${parsed.pathname}${parsed.search}`;
	} catch {
		return url;
	}
}

function result(
	status: AuditResultRun["status"],
	text: string,
	clusters: SiteAuditDoorwayCluster[] = [],
): AuditResultRun {
	const problem = status === "fail" || status === "warn";
	return {
		checkId: DOORWAY_CHECK,
		pageUrl: null,
		status,
		evidence: {
			text,
			...(clusters.length > 0 && { pages: clusters.flatMap((cluster) => cluster.pages), doorways: clusters }),
		},
		fix: problem ? (catalogCheck(DOORWAY_CHECK) as CatalogCheck).fix : null,
	};
}

function describe(cluster: SiteAuditDoorwayCluster): string {
	const share = `${Math.round((cluster.sharedShare ?? 0) * 100)}%`;
	const [a, b] = cluster.examplePair ?? [];
	const pair = a && b ? ` For example, ${pathOf(a)} and ${pathOf(b)}.` : "";
	const thin = cluster.sampled.filter((page) => !page.areaSpecific).length;
	const lead = `${plural(cluster.pages.length, "page")} share about ${share} of their text`;
	switch (cluster.outcome) {
		case "doorway":
			return `${lead}, and ${thin} of the ${cluster.sampled.length} read say nothing specific to their area.${pair}`;
		case "partial":
			return `${lead}; ${thin} of the ${cluster.sampled.length} read say nothing specific to their area.${pair}`;
		case "area-specific":
			return `${lead}, but each of the ${cluster.sampled.length} read says something specific to its area.${pair}`;
		case "not-area-pages":
			return `${lead}, but they aren't pages for different places: ${cluster.reason}`;
		case "not-alike":
			return `${plural(cluster.pages.length, "page")} looked alike, but on reading only ${share} of each page's text is shared, so they weren't judged.`;
		case "not_checked":
			return `${plural(cluster.pages.length, "page")} that look alike couldn't be judged: ${cluster.reason}`;
	}
}

/** The pages the evidence names as an example: two that add nothing for their place when there are such, else the first two read. */
function examplePair(sampled: SiteAuditDoorwayCluster["sampled"]): [string, string] | null {
	const thin = sampled.filter((page) => !page.areaSpecific);
	const pair = thin.length >= 2 ? thin : sampled;
	return pair.length >= 2 ? [pair[0]?.url as string, pair[1]?.url as string] : null;
}

async function judgeOne(pages: readonly string[], audit: DoorwayAudit): Promise<SiteAuditDoorwayCluster> {
	const base = { pages: [...pages], sharedShare: null, examplePair: null, sampled: [], judge: null };
	const fetched: ClusterPage[] = [];
	for (const url of samplePages(pages)) {
		if (audit.signal.aborted) break;
		const page = await audit.fetchPage(url);
		if (page) fetched.push(page);
	}
	if (fetched.length < MIN_CLUSTER_PAGES)
		return { ...base, outcome: "not_checked", reason: "Too few of its pages could be fetched again to read." };

	const reading = readCluster(fetched);
	if (reading.sharedShare < MIN_SHARED_SHARE)
		return { ...base, sharedShare: reading.sharedShare, outcome: "not-alike", reason: "" };
	if (!audit.call)
		return {
			...base,
			sharedShare: reading.sharedShare,
			outcome: "not_checked",
			reason: "No content judge is configured.",
		};

	try {
		const judgement = await judgeCluster(audit.call, reading);
		await audit.recordSpend({ model: judgement.judge.model, costUsd: judgement.costUsd });
		const sampled = judgement.pages.map((page) => ({ ...page }));
		return {
			pages: [...pages],
			sharedShare: reading.sharedShare,
			examplePair: examplePair(sampled),
			outcome: clusterOutcome(judgement),
			reason: judgement.reason,
			sampled,
			judge: { ...judgement.judge, costUsd: judgement.costUsd },
		};
	} catch (error) {
		if (error instanceof DoorwayJudgeError) {
			await audit.recordSpend({ model: DOORWAY_JUDGE.model, costUsd: error.costUsd });
			return { ...base, sharedShare: reading.sharedShare, outcome: "not_checked", reason: error.message };
		}
		console.error("[site-audit] Couldn't judge a doorway cluster:", error);
		return {
			...base,
			sharedShare: reading.sharedShare,
			outcome: "not_checked",
			reason: "The judge couldn't be reached.",
		};
	}
}

/**
 * `doorway-risk`: groups of pages that read as one page with a place swapped, each judged on
 * whether its pages say anything of their own about their place. Fails when most pages read in
 * any group add nothing, warns when some don't.
 */
export async function doorwayRisk(audit: DoorwayAudit): Promise<AuditResultRun> {
	const compared = audit.input.pages.filter((page) => page.placeSignature !== null).length;
	if (compared < MIN_CLUSTER_PAGES)
		return result("not_checked", `Fewer than ${MIN_CLUSTER_PAGES} crawled pages had enough main text to compare.`);
	const found = doorwayClusters(audit.input.pages);
	if (found.length === 0)
		return result(
			"pass",
			`No group of ${MIN_CLUSTER_PAGES} or more of the ${plural(compared, "page")} compared reads as one page with a place swapped.`,
		);

	const clusters: SiteAuditDoorwayCluster[] = [];
	for (const cluster of found.slice(0, JUDGED_CLUSTERS)) {
		if (audit.signal.aborted) break;
		clusters.push(await judgeOne(cluster.pages, audit));
	}
	const has = (outcome: ClusterOutcome) => clusters.some((cluster) => cluster.outcome === outcome);
	const status = has("doorway")
		? "fail"
		: has("partial")
			? "warn"
			: has("not_checked") || clusters.length === 0
				? "not_checked"
				: "pass";
	const skipped =
		found.length > clusters.length ? ` ${plural(found.length - clusters.length, "smaller group")} weren't read.` : "";
	return result(status, `${clusters.map(describe).join("\n")}${skipped}`, clusters);
}
