/// <reference lib="dom" />
import { createHash } from "node:crypto";
import { isHtmlResponse, isOk, type PageArtifacts } from "@workspace/site-audit";
import { parseHTML } from "linkedom";
import { readCanonicals } from "./checks/markup";
import { crawlUrl } from "./crawl-scope";

export const TEXT_SIGNATURE_SIZE = 64;
export const LAYOUT_SIGNATURE_SIZE = 32;

/** Below this, a page's main text is too thin to say whether it copies another page. */
export const MIN_COMPARED_WORDS = 40;

/** Same-site links kept per page; more than any real page's navigation and content together. */
export const MAX_PAGE_LINKS = 1000;

const SHINGLE_WORDS = 5;

/** More than any real page's address, title and H1 name between them. */
export const MAX_PLACE_TERMS = 24;

const MASK = "·";

// Masking a word that every page's title shares changes nothing; masking one only some titles share makes them look less alike, so function words are left alone.
const FUNCTION_WORDS = new Set(
	"a an and are as at be by for from has have how in is it its me near of on or our the their this to us we what when where who why with you your".split(
		" ",
	),
);
const MIN_LAYOUT_TOKENS = 5;

const DROPPED = "script, style, noscript, template, svg, canvas, iframe, object, embed";
const CHROME =
	'header, nav, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"], [role="complementary"]';

/** What the site-wide checks read about a page after the crawl, without keeping the page itself. */
export interface PageSignals {
	/** The first canonical the page declares, in HTML or the Link header. */
	canonicalUrl: string | null;
	/** Neither the robots meta tag nor X-Robots-Tag says noindex. */
	indexable: boolean;
	/** Same-site pages it links to with `<a href>`, as the crawl records URLs. */
	links: string[];
	/** SHA-256 of the main text's words; null when the page has too little text to compare. */
	textHash: string | null;
	/** MinHash of the main text's five-word shingles, to estimate how much text two pages share. */
	textSignature: number[] | null;
	/** MinHash of the main area's element structure, to tell which pages share a template. */
	layoutSignature: number[] | null;
	/** The words the page names itself by, in its address, title and H1: on a city page, the city among them. */
	placeTerms: string[];
	/** As `textSignature`, with the page's `placeTerms` masked, so pages that differ only by the place they name match. */
	placeSignature: number[] | null;
}

// FNV-1a, then a murmur3 finalizer per seed: one cheap hash family standing in for independent permutations.
function fnv1a(value: string): number {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index++) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

function fmix32(value: number): number {
	let hash = value;
	hash ^= hash >>> 16;
	hash = Math.imul(hash, 0x85ebca6b);
	hash ^= hash >>> 13;
	hash = Math.imul(hash, 0xc2b2ae35);
	hash ^= hash >>> 16;
	return hash >>> 0;
}

const SEEDS = Array.from({ length: Math.max(TEXT_SIGNATURE_SIZE, LAYOUT_SIGNATURE_SIZE) }, (_, index) =>
	fmix32(Math.imul(index + 1, 0x9e3779b9)),
);

/** A MinHash signature of a set of tokens, as signed 32-bit integers so Postgres stores it as `integer[]`. */
export function minHash(tokens: Iterable<string>, size: number): number[] | null {
	const signature = new Array<number>(size).fill(0xffffffff);
	let any = false;
	for (const token of tokens) {
		any = true;
		const base = fnv1a(token);
		for (let index = 0; index < size; index++) {
			const value = fmix32(base ^ (SEEDS[index] as number));
			if (value < (signature[index] as number)) signature[index] = value;
		}
	}
	return any ? signature.map((value) => value | 0) : null;
}

/** The share of slots two signatures agree on: an estimate of the Jaccard similarity of their token sets. */
export function similarity(a: readonly number[], b: readonly number[]): number {
	const size = Math.min(a.length, b.length);
	if (size === 0) return 0;
	let same = 0;
	for (let index = 0; index < size; index++) if (a[index] === b[index]) same++;
	return same / size;
}

export function shingles(words: readonly string[]): Set<string> {
	const out = new Set<string>();
	if (words.length < SHINGLE_WORDS) {
		if (words.length > 0) out.add(words.join(" "));
		return out;
	}
	for (let index = 0; index + SHINGLE_WORDS <= words.length; index++) {
		out.add(words.slice(index, index + SHINGLE_WORDS).join(" "));
	}
	return out;
}

export function words(text: string): string[] {
	return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

// Builders give each element a numbered class (`elementor-element-3f2a`, `post-1234`), which differs page to page within one template.
function layoutClass(name: string): string | undefined {
	const stripped = name.replace(/[0-9a-f]*\d[0-9a-f]*/gi, "").replace(/[-_]+$/, "");
	return stripped.length > 0 && stripped.length <= 40 ? stripped : undefined;
}

function layoutTokens(root: Element): Set<string> {
	const tokens = new Set<string>();
	for (const element of root.querySelectorAll("*")) {
		const classes = [...new Set([...element.classList].flatMap((name) => layoutClass(name) ?? []))].sort();
		const parent = element.parentElement?.tagName.toLowerCase() ?? "";
		tokens.add(`${parent}>${element.tagName.toLowerCase()}${classes.map((name) => `.${name}`).join("")}`);
	}
	return tokens;
}

function isNoindex(header: string, robotsMeta: string): boolean {
	// As upstream's noindex check: a header may scope a directive to a bot ("googlebot: noindex"), and `none` means noindex, nofollow.
	const directives = `${header},${robotsMeta}`.split(",").map((directive) =>
		directive
			.trim()
			.toLowerCase()
			.replace(/^[\w-]+:\s*(?=noindex|none)/, ""),
	);
	return directives.includes("noindex") || directives.includes("none");
}

function sameSiteLinks(page: PageArtifacts, finalUrl: string): string[] {
	const origin = new URL(finalUrl).origin;
	const self = new Set([crawlUrl(page.url, origin), crawlUrl(finalUrl, origin)]);
	const links = new Set((page.parsed?.links ?? []).flatMap((link) => crawlUrl(link.href, origin) ?? []));
	return [...links].filter((url) => !self.has(url)).slice(0, MAX_PAGE_LINKS);
}

/** The page's main area with scripts and site chrome removed: `<main>`, or else the body. */
function mainArea(document: Document): Element | null {
	for (const node of document.querySelectorAll(DROPPED)) node.remove();
	const root = document.querySelector('main, [role="main"]') ?? (document.documentElement ? document.body : null);
	for (const node of root?.querySelectorAll(CHROME) ?? []) node.remove();
	return root;
}

function mainWords(root: Element): string[] {
	// textContent runs adjacent elements together ("Drain CleaningWe serve"), so the same words in different markup would read differently.
	for (const element of root.querySelectorAll("*")) element.append(" ");
	return words(root.textContent ?? "");
}

/** The words of a page's address, title and H1, less function words: what the page says it's about, such as a service and a city. */
export function placeTerms(url: string, title: string, h1: string): string[] {
	let path = "";
	try {
		path = decodeURIComponent(new URL(url).pathname);
	} catch {
		path = url;
	}
	const terms = new Set([...words(path), ...words(title), ...words(h1)].filter((word) => !FUNCTION_WORDS.has(word)));
	return [...terms].slice(0, MAX_PLACE_TERMS);
}

/** The signals of a page that answered with HTML; null for any other page. */
export function pageSignals(page: PageArtifacts): PageSignals | null {
	const response = page.html;
	if (!isOk(response) || !isHtmlResponse(response)) return null;
	const { document } = parseHTML(response.body);
	const canonicalUrl = readCanonicals(document, response.url, response.headers.link)[0] ?? null;
	const root = mainArea(document);
	const layout = root ? layoutTokens(root) : new Set<string>();
	const text = root ? mainWords(root) : [];
	const enough = text.length >= MIN_COMPARED_WORDS;
	const h1 = page.parsed?.headings.find((heading) => heading.level === 1)?.text ?? "";
	const terms = placeTerms(response.url, page.parsed?.title ?? "", h1);
	const masked = new Set(terms);

	return {
		canonicalUrl,
		indexable: !isNoindex(response.headers["x-robots-tag"] ?? "", page.parsed?.robotsMeta ?? ""),
		links: sameSiteLinks(page, response.url),
		textHash: enough ? createHash("sha256").update(text.join(" ")).digest("hex") : null,
		textSignature: enough ? minHash(shingles(text), TEXT_SIGNATURE_SIZE) : null,
		layoutSignature: layout.size >= MIN_LAYOUT_TOKENS ? minHash(layout, LAYOUT_SIGNATURE_SIZE) : null,
		placeTerms: terms,
		placeSignature: enough
			? minHash(shingles(text.map((word) => (masked.has(word) ? MASK : word))), TEXT_SIGNATURE_SIZE)
			: null,
	};
}
