import type { AuditResultRun } from "../audits";
import { type AuditFlow, type CatalogCheck, catalogCheck } from "../catalog";
import { type GroupVerdict, HELPFUL_CONTENT_JUDGE, type JudgeCall, JudgeError, judgePage } from "./judge";
import { readPageText } from "./page-text";
import { RUBRIC_GROUPS, type RubricGroup } from "./rubric";
import { type RubricCandidate, rubricPages, type SubjectServiceNames } from "./rubric-pages";

export interface RubricPage extends RubricCandidate {
	html: string;
}

export interface RubricJudging {
	flow: AuditFlow;
	services: readonly SubjectServiceNames[];
	call: JudgeCall;
	/** Records what judging one page cost, as it's spent. */
	recordSpend: (spend: { model: string; costUsd: number }) => Promise<void>;
	signal: AbortSignal;
	/** A re-check's pages, judged in place of the flow's choice. */
	only?: readonly string[];
}

export const RUBRIC_CHECKS = [...new Set(RUBRIC_GROUPS.map((group) => group.check))];

function statusOf(verdicts: readonly GroupVerdict[]): AuditResultRun["status"] {
	if (verdicts.some((verdict) => verdict.label === "fail")) return "fail";
	return verdicts.some((verdict) => verdict.label === "warn") ? "warn" : "pass";
}

function summary(verdicts: readonly GroupVerdict[], groups: readonly RubricGroup[]): string {
	const short = verdicts.filter((verdict) => verdict.label !== "pass");
	if (short.length === 0) return "The page answers Google's self-assessment questions well.";
	return short
		.map((verdict) => {
			const title = groups.find((group) => group.id === verdict.group)?.title ?? verdict.group;
			const question = verdict.question ? ` Falls short on “${verdict.question}”` : "";
			return `${title}: ${verdict.label}.${question} ${verdict.reason}`;
		})
		.join("\n");
}

function judgedResults(url: string, verdicts: readonly GroupVerdict[], pageCostUsd: number): AuditResultRun[] {
	return RUBRIC_CHECKS.map((checkId) => {
		const groups = RUBRIC_GROUPS.filter((group) => group.check === checkId);
		const own = verdicts.filter((verdict) => groups.some((group) => group.id === verdict.group));
		const status = statusOf(own);
		return {
			checkId,
			pageUrl: url,
			status,
			evidence: {
				text: summary(own, groups),
				pages: [url],
				judge: { ...HELPFUL_CONTENT_JUDGE, pageCostUsd },
				verdicts: own.map((verdict) => ({ ...verdict })),
			},
			fix: status === "pass" ? null : (catalogCheck(checkId) as CatalogCheck).fix,
		};
	});
}

const uncheckedResults = (url: string, reason: string): AuditResultRun[] =>
	RUBRIC_CHECKS.map((checkId) => ({
		checkId,
		pageUrl: url,
		status: "not_checked",
		evidence: { text: reason, pages: [url] },
		fix: null,
	}));

const CONCURRENCY = 4;

async function judgeOne(page: RubricPage, judging: RubricJudging): Promise<AuditResultRun[]> {
	try {
		const judgement = await judgePage(judging.call, page.url, readPageText(page.html));
		await judging.recordSpend({ model: judgement.judge.model, costUsd: judgement.costUsd });
		return judgedResults(page.url, judgement.verdicts, judgement.costUsd);
	} catch (error) {
		if (error instanceof JudgeError) {
			await judging.recordSpend({ model: HELPFUL_CONTENT_JUDGE.model, costUsd: error.costUsd });
			return uncheckedResults(page.url, `The content judge couldn't assess this page: ${error.message}`);
		}
		console.error(`[site-audit] Couldn't judge ${page.url}:`, error);
		return uncheckedResults(page.url, "The content judge couldn't be reached.");
	}
}

/**
 * Judges the flow's rubric pages and returns a `helpful-content` and a `content-organization` result
 * for each, in the order the pages were chosen. The first page goes alone, so the rest read the
 * rubric from the prompt cache. A page the judge couldn't assess is unchecked. Pages not yet started
 * when the audit is cancelled are skipped.
 */
export async function judgeRubricPages(
	pages: readonly RubricPage[],
	judging: RubricJudging,
): Promise<AuditResultRun[]> {
	const urls = judging.only
		? pages.flatMap((page) => (judging.only?.includes(page.url) ? [page.url] : []))
		: rubricPages(judging.flow, pages, judging.services);
	const chosen = urls.map((url) => pages.find((candidate) => candidate.url === url) as RubricPage);
	const results: AuditResultRun[][] = [];
	const [first, ...rest] = chosen;
	if (first && !judging.signal.aborted) results[0] = await judgeOne(first, judging);
	let next = 0;
	await Promise.all(
		Array.from({ length: CONCURRENCY }, async () => {
			for (let index = next++; index < rest.length && !judging.signal.aborted; index = next++) {
				results[index + 1] = await judgeOne(rest[index] as RubricPage, judging);
			}
		}),
	);
	return results.flat();
}
