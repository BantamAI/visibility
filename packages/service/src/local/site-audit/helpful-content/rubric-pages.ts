import type { AuditFlow } from "../catalog";
import type { PriorityReason } from "../score";

/** A quick audit judges the homepage and its two top service pages; a full audit its top priority pages. */
const QUICK_RUBRIC_SERVICE_PAGES = 2;
export const FULL_RUBRIC_PAGES = 25;

export interface RubricCandidate {
	url: string;
	priority: readonly PriorityReason[];
	title: string;
	h1: string;
}

export interface SubjectServiceNames {
	name: string;
	jobs: readonly string[];
}

const words = (text: string) =>
	` ${text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim()} `;

function pathOf(url: string): string {
	try {
		return new URL(url).pathname;
	} catch {
		return url;
	}
}

/** Lower ranks are better service pages; undefined is not a service page at all. */
function serviceRank(page: RubricCandidate, services: readonly SubjectServiceNames[]): number | undefined {
	if (page.priority.includes("losing-service")) return 0;
	const path = pathOf(page.url);
	const haystack = words(`${path} ${page.title} ${page.h1}`);
	const phrases = services.flatMap((service) => [service.name, ...service.jobs]).map(words);
	if (phrases.some((phrase) => phrase.trim() && haystack.includes(phrase))) return 1;
	if (/\/services?(\/|$)/i.test(path) && path.replace(/\/+$/, "").split("/").length > 2) return 2;
	return undefined;
}

/**
 * The pages a flow's content rubric judges, in order: for a quick audit the homepage and its top
 * service pages (a page for a service the subject loses on, then one named for a service it offers,
 * then one under /services/); for a full audit the homepage and other priority pages, those with
 * the most reasons first.
 */
export function rubricPages(
	flow: AuditFlow,
	candidates: readonly RubricCandidate[],
	services: readonly SubjectServiceNames[],
): string[] {
	const homepage = candidates.filter((page) => page.priority.includes("homepage"));
	const others = candidates.filter((page) => !page.priority.includes("homepage"));

	if (flow === "full") {
		const priority = others
			.filter((page) => page.priority.length > 0)
			.map((page, index) => ({ page, index }))
			.sort((a, b) => b.page.priority.length - a.page.priority.length || a.index - b.index)
			.map(({ page }) => page);
		return [...homepage, ...priority].slice(0, FULL_RUBRIC_PAGES).map((page) => page.url);
	}

	const servicePages = others
		.flatMap((page, index) => {
			const rank = serviceRank(page, services);
			return rank === undefined ? [] : [{ page, rank, index }];
		})
		.sort((a, b) => a.rank - b.rank || a.index - b.index)
		.slice(0, QUICK_RUBRIC_SERVICE_PAGES)
		.map(({ page }) => page);
	return [...homepage, ...servicePages].map((page) => page.url);
}
