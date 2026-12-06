import { placeTerms, words } from "../page-signals";
import { distinguishingTerms } from "./clusters";

/** A page of a cluster as the judge reads it: `text` as `readPageText` gives it. */
export interface ClusterPage {
	url: string;
	title: string;
	text: string;
}

/** About 2,000 tokens each, so six pages and the shared text stay a cheap call. */
export const MAX_SHARED_TEXT = 8_000;
export const MAX_OWN_TEXT = 8_000;

export const PLACE_MARK = "[PLACE]";

export interface ClusterReading {
	/** Lines on at least two of the pages, once each, with every page's own words shown as [PLACE]. */
	shared: string[];
	pages: {
		url: string;
		title: string;
		h1: string;
		/** The words that tell this page apart from the others: its place, on a city page. */
		ownTerms: string[];
		/** Lines no other page has, as the page has them. */
		own: string[];
	}[];
	/** Shares of each page's lines found on other pages, from 0 to 1; the median across pages. */
	sharedShare: number;
}

const h1Of = (text: string) => /^# (.+)$/m.exec(text)?.[1]?.trim() ?? "";

function lastWordAt(parts: readonly string[]): number {
	let at = parts.length - 1;
	while (at >= 0 && (parts[at] as string).trim() === "") at--;
	return at;
}

function masker(terms: ReadonlySet<string>): (line: string) => string {
	return (line) => {
		const out: string[] = [];
		for (const token of line.split(/([\p{L}\p{N}]+)/u)) {
			if (!terms.has(token.toLowerCase())) {
				out.push(token);
				continue;
			}
			// A place of several words ("San Ramon", "St Louis") becomes one mark.
			const last = lastWordAt(out);
			if (out[last] === PLACE_MARK) out.length = last + 1;
			else out.push(PLACE_MARK);
		}
		return out.join("");
	};
}

const key = (line: string) => words(line).join(" ");

function capped(lines: readonly string[], max: number): string[] {
	const kept: string[] = [];
	let size = 0;
	for (const line of lines) {
		if (size + line.length > max) {
			kept.push("[…cut here for length]");
			break;
		}
		kept.push(line);
		size += line.length + 1;
	}
	return kept;
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	if (sorted.length === 0) return 0;
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2
		? (sorted[middle] as number)
		: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/**
 * Splits a cluster's pages into the text they share and what each says alone. Lines are compared
 * with every page's own words masked, so a sentence that differs only by the city it names counts
 * as shared, and a list of every area served reads the same on each page.
 */
export function readCluster(pages: readonly ClusterPage[]): ClusterReading {
	const terms = distinguishingTerms(
		new Map(pages.map((page) => [page.url, placeTerms(page.url, page.title, h1Of(page.text))])),
	);
	const mask = masker(new Set(Object.values(terms).flat()));
	const lines = pages.map((page) =>
		page.text
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => words(line).length > 0),
	);
	const keys = lines.map((list) => list.map((line) => key(mask(line))));
	const onPages = new Map<string, number>();
	for (const list of keys) for (const entry of new Set(list)) onPages.set(entry, (onPages.get(entry) ?? 0) + 1);

	const shared: string[] = [];
	const sharedSeen = new Set<string>();
	const shares: number[] = [];
	const read = pages.map((page, index) => {
		const own: string[] = [];
		const list = lines[index] as string[];
		let sharedWords = 0;
		let allWords = 0;
		list.forEach((line, at) => {
			const entry = (keys[index] as string[])[at] as string;
			const count = words(line).length;
			allWords += count;
			if ((onPages.get(entry) ?? 0) >= 2) {
				sharedWords += count;
				if (!sharedSeen.has(entry)) {
					sharedSeen.add(entry);
					shared.push(mask(line));
				}
			} else own.push(line);
		});
		shares.push(allWords === 0 ? 0 : sharedWords / allWords);
		return {
			url: page.url,
			title: page.title,
			h1: h1Of(page.text),
			ownTerms: terms[page.url] ?? [],
			own: capped(own, MAX_OWN_TEXT),
		};
	});
	return { shared: capped(shared, MAX_SHARED_TEXT), pages: read, sharedShare: Math.round(median(shares) * 100) / 100 };
}
