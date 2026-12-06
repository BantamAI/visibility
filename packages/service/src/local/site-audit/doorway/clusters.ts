import { similarity } from "../page-signals";
import { ownCanonical, type SiteWidePage } from "../site-wide";

/**
 * Pages whose main text, with the words each names itself by masked, is at least this alike (an
 * estimated Jaccard of five-word shingles) may be one text with a word swapped. Low enough to keep
 * templates with a sentence or two rewritten per page; the judge's reading decides the rest.
 */
export const SWAPPED_TEXT = 0.6;

/** Google's doorway policy is about multiple pages; two alike pages are a duplicate-content finding. */
export const MIN_CLUSTER_PAGES = 3;

/** Pages of a cluster the judge reads, spread across it. */
export const SAMPLED_PAGES = 6;

/** Clusters judged per audit, largest first. */
export const JUDGED_CLUSTERS = 5;

export interface DoorwayCluster {
	/** Every page in the cluster, in URL order. */
	pages: string[];
	/** The words that tell each page apart: terms from its address, title and H1 that fewer than half the cluster use. */
	ownTerms: Record<string, string[]>;
}

/** Terms used by fewer than half the pages, per page: the city or area on a city page. */
export function distinguishingTerms(terms: ReadonlyMap<string, readonly string[]>): Record<string, string[]> {
	const counts = new Map<string, number>();
	for (const list of terms.values()) for (const term of new Set(list)) counts.set(term, (counts.get(term) ?? 0) + 1);
	const half = terms.size / 2;
	return Object.fromEntries(
		[...terms.entries()].map(([url, list]) => [
			url,
			[...new Set(list)].filter((term) => (counts.get(term) ?? 0) < half),
		]),
	);
}

/**
 * Groups of at least three pages that read as one text with the words they're named by swapped, such
 * as a city page template. Only pages that stand as their own canonical are compared, and a group counts
 * only when most of its pages name something the others don't, so copies with nothing swapped are
 * left to `duplicate-content`.
 */
export function doorwayClusters(pages: readonly SiteWidePage[]): DoorwayCluster[] {
	const seen = new Set<string>();
	const compared = pages.filter((page) => {
		if (!ownCanonical(page) || !page.placeSignature || !page.placeTerms) return false;
		const key = page.finalUrl ?? page.url;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});

	const neighbours = compared.map(() => new Set<number>());
	for (let i = 0; i < compared.length; i++) {
		const a = compared[i]?.placeSignature as readonly number[];
		for (let j = i + 1; j < compared.length; j++) {
			if (similarity(a, compared[j]?.placeSignature as readonly number[]) >= SWAPPED_TEXT) {
				neighbours[i]?.add(j);
				neighbours[j]?.add(i);
			}
		}
	}

	// Each group is a page and the pages alike to it, taking the page with the most first. A chain of
	// pages each alike to the next, ending far from where it began, never becomes one group.
	const taken = new Set<number>();
	const groups: SiteWidePage[][] = [];
	for (;;) {
		let center = -1;
		let size = 0;
		neighbours.forEach((set, index) => {
			if (taken.has(index)) return;
			const free = [...set].filter((other) => !taken.has(other)).length;
			if (free > size) {
				center = index;
				size = free;
			}
		});
		if (center < 0 || size + 1 < MIN_CLUSTER_PAGES) break;
		const members = [center, ...[...(neighbours[center] ?? [])].filter((other) => !taken.has(other))];
		for (const index of members) taken.add(index);
		groups.push(members.map((index) => compared[index] as SiteWidePage));
	}

	return groups
		.flatMap((group) => {
			const sorted = [...group].sort((a, b) => a.url.localeCompare(b.url));
			const ownTerms = distinguishingTerms(new Map(sorted.map((page) => [page.url, page.placeTerms ?? []])));
			const named = sorted.filter((page) => (ownTerms[page.url]?.length ?? 0) > 0).length;
			return named * 2 > sorted.length ? [{ pages: sorted.map((page) => page.url), ownTerms }] : [];
		})
		.sort((a, b) => b.pages.length - a.pages.length || (a.pages[0] ?? "").localeCompare(b.pages[0] ?? ""));
}

/** Up to `count` pages spread evenly across the cluster, first and last included. */
export function samplePages(pages: readonly string[], count = SAMPLED_PAGES): string[] {
	if (pages.length <= count) return [...pages];
	return Array.from(
		{ length: count },
		(_, index) => pages[Math.round((index * (pages.length - 1)) / (count - 1))] as string,
	);
}
