import type { CheckStatus, SitemapEntry } from "@workspace/site-audit";
import type { SubjectServiceNames } from "../helpful-content/rubric-pages";
import type { LocalPage } from "./site";

export interface ServiceCoverage {
	status: CheckStatus;
	text: string;
	services: { service: string; pages: string[] }[];
}

const STOPWORDS = new Set([
	"a",
	"an",
	"and",
	"company",
	"for",
	"in",
	"me",
	"near",
	"of",
	"or",
	"our",
	"service",
	"services",
	"the",
	"your",
]);

/** Posts and archives can mention a service without being the page for it. */
const NOT_SERVICE_PAGES = /\/(blog|news|articles?|posts?|tags?|category|categories|author|reviews?)(\/|$)/i;
const LISTED = 3;

/** "Plumbing" and "plumber", "heaters" and "heating", reduce to one stem, so a page named either way counts. */
function stem(word: string): string {
	for (const suffix of ["ing", "ers", "er", "es", "s"]) {
		if (word.length - suffix.length >= 3 && word.endsWith(suffix)) return word.slice(0, -suffix.length);
	}
	return word;
}

function stems(text: string): Set<string> {
	return new Set(
		text
			.normalize("NFKD")
			.toLowerCase()
			.replace(/&/g, " and ")
			.split(/[^\p{L}\p{N}]+/u)
			.filter((word) => word && !STOPWORDS.has(word))
			.map(stem),
	);
}

const covers = (candidate: Set<string>, wanted: Set<string>) =>
	wanted.size > 0 && [...wanted].every((word) => candidate.has(word));

function pathOf(url: string, origin: string): string | null {
	try {
		const parsed = new URL(url);
		return parsed.origin === origin ? decodeURIComponent(parsed.pathname) : null;
	} catch {
		return null;
	}
}

interface Candidate {
	url: string;
	words: Set<string>;
}

/** Same-site pages that could be a service's own page: audited pages by URL, title and H1; links and sitemap URLs by URL and link text. */
function candidates(pages: readonly LocalPage[], sitemap: readonly SitemapEntry[], origin: string): Candidate[] {
	const found = new Map<string, Set<string>>();
	const add = (url: string, text: string) => {
		const path = pathOf(url, origin);
		if (!path || path === "/" || NOT_SERVICE_PAGES.test(path)) return;
		const key = url.replace(/[?#].*$/, "");
		const words = found.get(key) ?? new Set();
		for (const word of stems(`${path} ${text}`)) words.add(word);
		found.set(key, words);
	};
	for (const page of pages) {
		if (!page.home)
			add(page.url, `${page.parsed.title} ${page.parsed.headings.find((h) => h.level === 1)?.text ?? ""}`);
		for (const link of page.parsed.links) add(link.href, link.text);
	}
	for (const entry of sitemap) add(entry.loc, "");
	return [...found].map(([url, words]) => ({ url, words }));
}

/**
 * Whether each of the subject's services has a crawlable page of its own: an audited page, a link on
 * one, or a sitemap URL named for the service or one of its jobs. The homepage and blog posts don't count.
 */
export function serviceCoverage(
	services: readonly SubjectServiceNames[],
	pages: readonly LocalPage[],
	sitemap: readonly SitemapEntry[],
	origin: string,
): ServiceCoverage {
	if (services.length === 0) {
		return { status: "not_checked", text: "The subject has no services on record to look for.", services: [] };
	}
	const pool = candidates(pages, sitemap, origin);
	const coverage = services.map(({ name, jobs }) => {
		const wanted = [name, ...jobs].map(stems).filter((words) => words.size > 0);
		const urls = pool.filter((c) => wanted.some((words) => covers(c.words, words))).map((c) => c.url);
		return { service: name, pages: urls.slice(0, LISTED) };
	});
	const missing = coverage.filter((entry) => entry.pages.length === 0).map((entry) => entry.service);
	const status: CheckStatus = missing.length === 0 ? "pass" : missing.length === coverage.length ? "fail" : "warn";
	const text =
		missing.length === 0
			? `Every service on record has a page: ${coverage.length} of ${coverage.length}.`
			: `No page found for ${missing.length} of ${coverage.length} services on record: ${missing.join(", ")}.`;
	return { status, text, services: coverage };
}
