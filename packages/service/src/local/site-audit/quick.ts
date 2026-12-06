import { db } from "@workspace/lib/db/db";
import { brands, citations } from "@workspace/lib/db/schema";
import { isResponse, type SiteArtifacts } from "@workspace/site-audit";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

/** The quick flow's pages: the homepage and upstream's sample of up to 9, plus up to 5 pages engines cite. */
export const QUICK_SAMPLED_PAGES = 10;
export const QUICK_CITED_PAGES = 5;
/** A full audit fetches every cited page it can before crawling, as the content rubric judges them first. */
export const FULL_CITED_PAGES = 24;

/** More than enough distinct URLs to fill the cited slots once tracking parameters and slashes are folded together. */
const CITED_URL_ROWS = 50;

export interface CitedUrl {
	url: string;
	citations: number;
}

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, "");

function domainOf(website: string): string | undefined {
	try {
		return bareHost(new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(website) ? website : `https://${website}`).hostname);
	} catch {
		return undefined;
	}
}

/** The domains citations name the subject's own site by: its website's and any additional ones. */
export async function siteDomains(subjectId: string, website: string): Promise<string[]> {
	const [brand] = await db
		.select({ additionalDomains: brands.additionalDomains })
		.from(brands)
		.where(eq(brands.id, subjectId))
		.limit(1);
	return [...new Set([website, ...(brand?.additionalDomains ?? [])].flatMap((entry) => domainOf(entry) ?? []))];
}

/** The subject's own pages that tracked answers cite, most cited first. */
export async function loadCitedUrls(subjectId: string, website: string): Promise<CitedUrl[]> {
	const domains = await siteDomains(subjectId, website);
	if (domains.length === 0) return [];
	const count = sql<number>`count(*)::int`;
	return db
		.select({ url: citations.url, citations: count })
		.from(citations)
		.where(and(eq(citations.brandId, subjectId), inArray(citations.domain, domains)))
		.groupBy(citations.url)
		.orderBy(desc(count), citations.url)
		.limit(CITED_URL_ROWS);
}

function onOrigin(cited: string, origin: string, siteHosts: ReadonlySet<string>): URL | undefined {
	let url: URL;
	try {
		url = new URL(cited, origin);
	} catch {
		return undefined;
	}
	if (!/^https?:$/.test(url.protocol) || !siteHosts.has(bareHost(url.hostname))) return undefined;
	const page = new URL(`${url.pathname}${url.search}`, origin);
	for (const key of [...page.searchParams.keys()]) {
		if (/^utm_/i.test(key) || key === "srsltid") page.searchParams.delete(key);
	}
	return page;
}

/**
 * One page however it's written: with or without www or a trailing slash, tracking parameters or a
 * fragment. Undefined for a URL that isn't one.
 */
export function pageKey(url: string): string | undefined {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return undefined;
	}
	if (!/^https?:$/.test(parsed.protocol)) return undefined;
	for (const key of [...parsed.searchParams.keys()]) {
		if (/^utm_/i.test(key) || key === "srsltid") parsed.searchParams.delete(key);
	}
	return `${bareHost(parsed.hostname)}${parsed.pathname.replace(/\/+$/, "") || "/"}${parsed.search}`;
}

/**
 * The cited pages to audit, as URLs on the audited origin: a cited URL on any of the site's hosts
 * moves to the origin the audit settled on, without tracking parameters or a fragment. URLs that
 * differ only by those or a trailing slash count as one page.
 */
export function citedPages(
	cited: readonly CitedUrl[],
	origin: string,
	hosts: readonly string[],
	limit = QUICK_CITED_PAGES,
): string[] {
	const siteHosts = new Set([new URL(origin).hostname, ...hosts].map(bareHost));
	const pages = new Map<string, { url: string; citations: number }>();
	for (const entry of cited) {
		const page = onOrigin(entry.url, origin, siteHosts);
		if (!page || (page.pathname === "/" && page.search === "")) continue;
		const key = `${page.pathname.replace(/\/+$/, "")}${page.search}`;
		const seen = pages.get(key);
		if (seen) seen.citations += entry.citations;
		else pages.set(key, { url: page.toString(), citations: entry.citations });
	}
	return [...pages.values()]
		.sort((a, b) => b.citations - a.citations)
		.slice(0, limit)
		.map((page) => page.url);
}

function wwwTwin(origin: string): string {
	const url = new URL(origin);
	url.hostname = url.hostname.startsWith("www.") ? url.hostname.slice(4) : `www.${url.hostname}`;
	return url.origin;
}

/**
 * The cited pages as priority pages for the sampler, on the origin and on its www twin, since the
 * audit moves to the twin when that's where the sitemap's pages live. The sampler keeps only those
 * on the origin it audits, so `count` is how many pages that adds.
 */
export function citedPriorityPages(
	cited: readonly CitedUrl[],
	origin: string,
	hosts: readonly string[],
	limit = QUICK_CITED_PAGES,
): { urls: string[]; count: number } {
	const pages = citedPages(cited, origin, hosts, limit);
	const twin = wwwTwin(origin);
	const twinPages = pages.map((page) => `${twin}${page.slice(origin.length)}`);
	return { urls: [...pages, ...twinPages], count: pages.length };
}

/**
 * Why the site kept the audit out, or null when it didn't. A blocked audit counts what it couldn't
 * check as failures (ADR-34), so staff need to see what did the blocking.
 */
export function blockedReason(site: SiteArtifacts, hostStopped: boolean, robotsToken: string): string | null {
	const robots = site.robotsFetch;
	if (isResponse(robots) && (robots.status === 429 || robots.status >= 500)) {
		return `robots.txt answered HTTP ${robots.status}, which crawlers treat as a block on the whole site.`;
	}
	if (site.robots?.isAllowed(`${site.origin}/`, robotsToken) === false) {
		return `robots.txt doesn't let ${robotsToken} fetch the homepage.`;
	}
	const home = site.pages[0]?.html;
	if (home?.kind === "skipped" && home.reason === "crawl-delay") {
		return "robots.txt asks crawlers to wait more than 10 seconds between requests.";
	}
	// A firewall can refuse every page yet serve robots.txt, whose answers keep the host from being stopped.
	if (isResponse(home) && (home.status === 401 || home.status === 403)) {
		return `The site refused the audit's requests (HTTP ${home.status}), as a firewall or bot protection does.`;
	}
	if (isResponse(home) && home.status === 429) {
		return "The site rate-limited the audit (HTTP 429) on its homepage.";
	}
	if (!hostStopped) return null;
	return "The site stopped answering the audit part-way through, after repeated refusals or errors.";
}
