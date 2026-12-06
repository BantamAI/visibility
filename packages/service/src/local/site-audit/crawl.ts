import { createHash } from "node:crypto";
import { db } from "@workspace/lib/db/db";
import {
	type Fetched,
	type Fetcher,
	isHtmlResponse,
	isOk,
	isResponse,
	type PageArtifacts,
	type ParsedPage,
	parsePage,
	parseRobots,
} from "@workspace/site-audit";
import { and, asc, eq, sql } from "drizzle-orm";
import { type CrawlSkipReason, siteAuditCrawlUrls, siteAuditPages, siteAudits } from "../schema";
import { type AuditPageRun, type AuditResultRun, lockRunningAudit, storeAuditPages, type Tx } from "./audits";
import { googlePageChecks, type PageCheckSite } from "./checks";
import { crawlUrl, deferReason, isNonHtmlPath, pathKey } from "./crawl-scope";
import { pageSignals } from "./page-signals";
import type { SiteWideInput } from "./site-wide";

/** Pages fetched between saves, so a lost worker costs at most this many fetches again. */
export const CRAWL_BATCH_PAGES = 10;

/** URLs a crawl records for each page it may fetch; ones found past that aren't recorded. */
export const FRONTIER_PER_PAGE = 10;

const TEXT_ACCEPT = "text/plain, text/markdown;q=0.9, */*;q=0.1";
// RFC 9309 asks crawlers to parse at least 500 KiB of robots.txt.
const ROBOTS_BODY = 512 * 1024;

export interface CrawlAudit {
	id: string;
	subjectId: string;
	pagesPlanned: number;
	requestsLimit: number;
}

export interface FoundUrl {
	url: string;
	foundVia: "sample" | "sitemap" | "link";
	depth: number;
	/** A sitemap lists it; true whenever `foundVia` is "sitemap". */
	inSitemap?: boolean;
}

/** The URLs a crawl already knows, so a URL found again isn't recorded twice. */
export class CrawlFrontier {
	private readonly urls: Set<string>;
	private readonly paths: Set<string>;

	constructor(
		readonly audit: CrawlAudit,
		known: Iterable<string> = [],
	) {
		this.urls = new Set(known);
		this.paths = new Set([...this.urls].map(pathKey));
	}

	static async load(audit: CrawlAudit): Promise<CrawlFrontier> {
		const rows = await db
			.select({ url: siteAuditCrawlUrls.url })
			.from(siteAuditCrawlUrls)
			.where(eq(siteAuditCrawlUrls.auditId, audit.id));
		return new CrawlFrontier(
			audit,
			rows.map((row) => row.url),
		);
	}

	get size(): number {
		return this.urls.size;
	}

	/** Records URLs not seen before, up to the crawl's cap, in the order given. */
	async add(tx: Tx, found: readonly FoundUrl[], pageIds: ReadonlyMap<string, string> = new Map()): Promise<void> {
		const cap = this.audit.pagesPlanned * FRONTIER_PER_PAGE;
		const fresh: FoundUrl[] = [];
		for (const entry of found) {
			if (this.urls.has(entry.url) || this.urls.size + fresh.length >= cap) continue;
			if (fresh.some((other) => other.url === entry.url)) continue;
			fresh.push(entry);
		}
		if (fresh.length === 0) return;
		const paths = new Set([...this.paths, ...fresh.map((entry) => pathKey(entry.url))]);
		await tx
			.insert(siteAuditCrawlUrls)
			.values(
				fresh.map((entry) => {
					const pageId = pageIds.get(entry.url);
					const nonHtml = !pageId && isNonHtmlPath(entry.url);
					return {
						subjectId: this.audit.subjectId,
						auditId: this.audit.id,
						url: entry.url,
						foundVia: entry.foundVia,
						depth: entry.depth,
						deferred: deferReason(entry.url, paths) ?? null,
						state: pageId ? ("fetched" as const) : nonHtml ? ("skipped" as const) : ("pending" as const),
						skipReason: nonHtml ? ("non-html" as const) : null,
						pageId: pageId ?? null,
						inSitemap: entry.inSitemap ?? entry.foundVia === "sitemap",
					};
				}),
			)
			.onConflictDoNothing();
		for (const entry of fresh) {
			this.urls.add(entry.url);
			this.paths.add(pathKey(entry.url));
		}
	}
}

/** Links on a fetched page that stay on the site, one level deeper than the page. */
export function linksOn(parsed: ParsedPage | undefined, origin: string, depth: number): FoundUrl[] {
	return (parsed?.links ?? []).flatMap((link) => {
		const url = crawlUrl(link.href, origin);
		return url ? [{ url, foundVia: "link" as const, depth: depth + 1 }] : [];
	});
}

function looksLikeHtml(body: string): boolean {
	return /^\s*(<!doctype html|<html|<head|<body)/i.test(body);
}

/** robots.txt as the crawl obeys it, read again at the start of each job so a change to it applies. */
export async function crawlRobots(fetcher: Fetcher, origin: string): Promise<PageCheckSite> {
	const robotsFetch = await fetcher.get(`${origin}/robots.txt`, {
		accept: TEXT_ACCEPT,
		ignoreRobots: true,
		maxBytes: ROBOTS_BODY,
	});
	const robots =
		isOk(robotsFetch) && !looksLikeHtml(robotsFetch.body)
			? parseRobots(`${origin}/robots.txt`, robotsFetch.body)
			: undefined;
	// RFC 9309 treats a robots.txt that fails with a 5xx as disallowing everything; a 429 is treated the same way, as Google does.
	const unavailable = isResponse(robotsFetch) && (robotsFetch.status === 429 || robotsFetch.status >= 500);
	const rules = unavailable ? parseRobots(`${origin}/robots.txt`, "User-agent: *\nDisallow: /") : robots;
	if (rules) fetcher.setRobots(origin, rules);
	return { origin, robotsFetch, robots };
}

/** The site a crawl audits: the origin of the homepage its first job audited. */
export async function crawlOrigin(auditId: string): Promise<string | null> {
	const [home] = await db
		.select({ url: siteAuditCrawlUrls.url })
		.from(siteAuditCrawlUrls)
		.where(and(eq(siteAuditCrawlUrls.auditId, auditId), eq(siteAuditCrawlUrls.depth, 0)))
		.orderBy(asc(siteAuditCrawlUrls.seq))
		.limit(1);
	return home ? new URL(home.url).origin : null;
}

export function auditedPage(page: PageArtifacts, fetchedAt: Date): AuditPageRun {
	const html = isResponse(page.html) ? page.html : undefined;
	return {
		url: page.url,
		finalUrl: html?.url ?? null,
		httpStatus: html?.status ?? null,
		priority: [],
		contentHash: html ? createHash("sha256").update(html.bytes).digest("hex") : null,
		fetchedAt: html ? fetchedAt : null,
		signals: pageSignals(page),
	};
}

interface PendingUrl {
	id: string;
	url: string;
	depth: number;
}

/**
 * The next URLs to fetch, breadth-first. Deferred pages wait until nothing else is pending, so a
 * batch never mixes the two: a page fetched in this batch may link to more that come first.
 */
async function nextUrls(auditId: string, limit: number): Promise<PendingUrl[]> {
	const rows = await db
		.select({
			id: siteAuditCrawlUrls.id,
			url: siteAuditCrawlUrls.url,
			depth: siteAuditCrawlUrls.depth,
			deferred: siteAuditCrawlUrls.deferred,
		})
		.from(siteAuditCrawlUrls)
		.where(and(eq(siteAuditCrawlUrls.auditId, auditId), eq(siteAuditCrawlUrls.state, "pending")))
		.orderBy(
			sql`${siteAuditCrawlUrls.deferred} IS NOT NULL`,
			asc(siteAuditCrawlUrls.depth),
			asc(siteAuditCrawlUrls.seq),
		)
		.limit(limit);
	const deferred = rows[0]?.deferred ?? null;
	return rows.filter((row) => (row.deferred === null) === (deferred === null));
}

async function storedPages(auditId: string): Promise<number> {
	const [row] = await db
		.select({ pages: sql<number>`count(*)::int` })
		.from(siteAuditPages)
		.where(eq(siteAuditPages.auditId, auditId));
	return row?.pages ?? 0;
}

/** Counts the audit's pages that answered, and its requests so far, on the audit. */
export async function updateCrawlProgress(tx: Tx, auditId: string, requestsUsed: number): Promise<void> {
	await tx
		.update(siteAudits)
		.set({
			requestsUsed: sql`LEAST(${requestsUsed}, ${siteAudits.requestsLimit})`,
			pagesAudited: sql`(SELECT count(*)::int FROM ${siteAuditPages} WHERE ${siteAuditPages.auditId} = ${auditId} AND ${siteAuditPages.httpStatus} IS NOT NULL)`,
			heartbeatAt: new Date(),
		})
		.where(eq(siteAudits.id, auditId));
}

interface CrawlBatch {
	fetched: { row: PendingUrl; page: PageArtifacts; fetchedAt: Date }[];
	skipped: { row: PendingUrl; reason: CrawlSkipReason }[];
	results: AuditResultRun[];
	found: FoundUrl[];
	requestsUsed: number;
}

/** Saves a batch in one transaction; false when the audit stopped running meanwhile. */
async function saveBatch(frontier: CrawlFrontier, batch: CrawlBatch): Promise<boolean> {
	return db.transaction(async (tx) => {
		const audit = await lockRunningAudit(tx, frontier.audit.id);
		if (!audit) return false;
		const pageIds = await storeAuditPages(tx, audit, {
			pages: batch.fetched.map(({ page, fetchedAt }) => auditedPage(page, fetchedAt)),
			results: batch.results,
		});
		for (const { row, page } of batch.fetched) {
			await tx
				.update(siteAuditCrawlUrls)
				.set({ state: "fetched", pageId: pageIds.get(page.url) ?? null })
				.where(eq(siteAuditCrawlUrls.id, row.id));
		}
		for (const { row, reason } of batch.skipped) {
			await tx
				.update(siteAuditCrawlUrls)
				.set({ state: "skipped", skipReason: reason })
				.where(eq(siteAuditCrawlUrls.id, row.id));
		}
		await frontier.add(tx, batch.found);
		await updateCrawlProgress(tx, audit.id, batch.requestsUsed);
		return true;
	});
}

/**
 * Ends a crawl, marking every URL it didn't reach as skipped and why. Legal, careers and
 * translated pages left over when the page limit runs out keep their own reason.
 */
async function finishCrawl(auditId: string, reason: CrawlSkipReason): Promise<void> {
	await db
		.update(siteAuditCrawlUrls)
		.set({
			state: "skipped",
			skipReason:
				reason === "page-limit" ? sql`COALESCE(${siteAuditCrawlUrls.deferred}, 'page-limit')` : sql`${reason}`,
		})
		.where(and(eq(siteAuditCrawlUrls.auditId, auditId), eq(siteAuditCrawlUrls.state, "pending")));
}

const FETCH_STOPS: Record<string, CrawlSkipReason> = {
	budget: "budget",
	"crawl-delay": "crawl-delay",
	"host-stopped": "host-stopped",
};

type FetchVerdict = { stop: CrawlSkipReason | "paused" } | { skip: CrawlSkipReason } | { page: true };

function verdict(fetched: Fetched, fetcher: Fetcher): FetchVerdict {
	if (fetched.kind === "skipped") {
		if (fetched.reason === "robots") return { skip: "robots" };
		const paused = fetched.reason === "budget" && fetcher.used < fetcher.limit;
		return { stop: paused ? "paused" : (FETCH_STOPS[fetched.reason] ?? "budget") };
	}
	return isOk(fetched) && !isHtmlResponse(fetched) ? { skip: "non-html" } : { page: true };
}

/** Fetches a batch of URLs in order, until one says the crawl must stop or pause. */
async function fetchBatch(
	pending: readonly PendingUrl[],
	fetcher: Fetcher,
	origin: string,
): Promise<{ batch: CrawlBatch; stop?: CrawlSkipReason | "paused" }> {
	const batch: CrawlBatch = { fetched: [], skipped: [], results: [], found: [], requestsUsed: 0 };
	for (const row of pending) {
		const html = await fetcher.get(row.url);
		const outcome = verdict(html, fetcher);
		if ("stop" in outcome) return { batch, stop: outcome.stop };
		if ("skip" in outcome) {
			batch.skipped.push({ row, reason: outcome.skip });
			continue;
		}
		const parsed = isOk(html) ? parsePage(html.url, html.body) : undefined;
		batch.fetched.push({ row, page: { url: row.url, html, parsed }, fetchedAt: new Date() });
		batch.found.push(...linksOn(parsed, origin, row.depth));
	}
	return { batch };
}

export type CrawlOutcome = "done" | "paused" | "stopped";

/**
 * Crawls a full audit's pending URLs breadth-first, saving every batch: until the page limit,
 * the request budget or the URLs run out ("done"), the fetcher's time runs out ("paused", to be
 * taken up by the next job), or the audit stops running ("stopped"). Each page gets the
 * per-page Google checks; links on it that stay on the site join the frontier.
 */
export async function crawlPages(run: {
	frontier: CrawlFrontier;
	site: PageCheckSite;
	fetcher: Fetcher;
	/** Requests the audit made before this fetcher's. */
	requestsBefore: number;
}): Promise<CrawlOutcome> {
	const { frontier, site, fetcher } = run;
	const { audit } = frontier;
	for (;;) {
		const room = audit.pagesPlanned - (await storedPages(audit.id));
		if (room <= 0) {
			await finishCrawl(audit.id, "page-limit");
			return "done";
		}
		const pending = await nextUrls(audit.id, Math.min(CRAWL_BATCH_PAGES, room));
		if (pending.length === 0) return "done";

		const { batch, stop } = await fetchBatch(pending, fetcher, site.origin);
		batch.results = await googlePageChecks(
			site,
			batch.fetched.map(({ page }) => page),
			fetcher,
		);
		batch.requestsUsed = run.requestsBefore + fetcher.used;
		if (!(await saveBatch(frontier, batch))) return "stopped";
		if (stop === "paused") return "paused";
		if (stop) {
			await finishCrawl(audit.id, stop);
			return "done";
		}
	}
}

const CUT_SHORT = new Set<CrawlSkipReason>(["page-limit", "budget", "crawl-delay", "host-stopped"]);
const NEVER_FETCHED = new Set<CrawlSkipReason>(["non-html", "robots"]);

/** What a full audit's crawl stored, as the site-wide checks read it once the crawl is done. */
export async function siteWideInput(auditId: string): Promise<SiteWideInput> {
	const [pages, urls] = await Promise.all([
		db
			.select({
				id: siteAuditPages.id,
				url: siteAuditPages.url,
				finalUrl: siteAuditPages.finalUrl,
				httpStatus: siteAuditPages.httpStatus,
				priority: siteAuditPages.priority,
				canonicalUrl: siteAuditPages.canonicalUrl,
				indexable: siteAuditPages.indexable,
				links: siteAuditPages.links,
				textHash: siteAuditPages.textHash,
				textSignature: siteAuditPages.textSignature,
				placeTerms: siteAuditPages.placeTerms,
				placeSignature: siteAuditPages.placeSignature,
			})
			.from(siteAuditPages)
			.where(eq(siteAuditPages.auditId, auditId)),
		db
			.select({
				state: siteAuditCrawlUrls.state,
				skipReason: siteAuditCrawlUrls.skipReason,
				inSitemap: siteAuditCrawlUrls.inSitemap,
				pageId: siteAuditCrawlUrls.pageId,
			})
			.from(siteAuditCrawlUrls)
			.where(eq(siteAuditCrawlUrls.auditId, auditId)),
	]);
	const listed = new Set(urls.flatMap((row) => (row.inSitemap && row.pageId ? [row.pageId] : [])));
	return {
		pages: pages.map(({ id, priority, ...page }) => ({
			...page,
			homepage: priority.includes("homepage"),
			inSitemap: listed.has(id),
		})),
		cutShort: urls.some((row) => row.state === "pending" || (row.skipReason !== null && CUT_SHORT.has(row.skipReason))),
		sitemapUnfetched: urls.filter(
			(row) => row.inSitemap && row.state !== "fetched" && !(row.skipReason && NEVER_FETCHED.has(row.skipReason)),
		).length,
	};
}

export interface CrawlSummary {
	found: number;
	fetched: number;
	pending: number;
	skipped: Partial<Record<CrawlSkipReason, number>>;
}

/** What a full audit's crawl found and what became of it; null for an audit that hasn't crawled. */
export async function crawlSummary(auditId: string): Promise<CrawlSummary | null> {
	const rows = await db
		.select({
			state: siteAuditCrawlUrls.state,
			reason: siteAuditCrawlUrls.skipReason,
			urls: sql<number>`count(*)::int`,
		})
		.from(siteAuditCrawlUrls)
		.where(eq(siteAuditCrawlUrls.auditId, auditId))
		.groupBy(siteAuditCrawlUrls.state, siteAuditCrawlUrls.skipReason);
	if (rows.length === 0) return null;
	const summary: CrawlSummary = { found: 0, fetched: 0, pending: 0, skipped: {} };
	for (const row of rows) {
		summary.found += row.urls;
		if (row.state === "fetched") summary.fetched += row.urls;
		else if (row.state === "pending") summary.pending += row.urls;
		else if (row.reason) summary.skipped[row.reason] = row.urls;
	}
	return summary;
}
