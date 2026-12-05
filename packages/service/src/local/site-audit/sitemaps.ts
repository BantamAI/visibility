import { gunzipSync } from "node:zlib";
import { type Fetched, type FetchedResponse, type ParsedRobots, parseSitemap } from "@workspace/site-audit";

const SITEMAP_ACCEPT = "application/xml, text/xml;q=0.9, */*;q=0.1";
// The sitemaps protocol caps a sitemap at 50 MB uncompressed.
const SITEMAP_MAX_XML = 50 * 1024 * 1024;
/** Enough for a site of a few hundred thousand URLs; each sitemap costs a request from the audit's budget. */
export const MAX_SITEMAPS = 200;

export interface SitemapFetcher {
	get(url: string, options?: { accept?: string; maxBytes?: number }): Promise<Fetched>;
}

function resolve(href: string, base: string): string | undefined {
	try {
		return new URL(href, base).toString();
	} catch {
		return undefined;
	}
}

// Many robots.txt files still list an http:// sitemap, but only HTTPS is fetched, so the URL takes the site's scheme.
function onSiteScheme(url: string, origin: string): string | undefined {
	const resolved = resolve(url, origin);
	if (!resolved) return undefined;
	const target = new URL(resolved);
	target.protocol = new URL(origin).protocol;
	return target.toString();
}

function sitemapXml(fetched: FetchedResponse): string | undefined {
	const gzipped = fetched.bytes[0] === 0x1f && fetched.bytes[1] === 0x8b;
	if (!gzipped) return fetched.body;
	try {
		return gunzipSync(fetched.bytes, { maxOutputLength: SITEMAP_MAX_XML }).toString("utf8");
	} catch {
		return undefined;
	}
}

export interface SitemapWalk {
	/** Page URLs in the order the sitemaps list them, without repeats. */
	urls: string[];
	sitemapsRead: number;
}

interface SitemapRead {
	children: string[];
	pages: string[];
}

const NOTHING: SitemapRead = { children: [], pages: [] };

/** A sitemap's child sitemaps and pages, with URLs resolved; "stop" when the fetcher stopped fetching. */
async function readSitemap(fetcher: SitemapFetcher, url: string): Promise<SitemapRead | "stop"> {
	const fetched = await fetcher.get(url, { accept: SITEMAP_ACCEPT, maxBytes: SITEMAP_MAX_XML });
	if (fetched.kind === "skipped") return fetched.reason === "robots" ? NOTHING : "stop";
	if (fetched.kind !== "response" || fetched.status < 200 || fetched.status >= 300) return NOTHING;
	const xml = sitemapXml(fetched);
	if (xml === undefined) return NOTHING;
	const parsed = parseSitemap(xml);
	const locs = parsed.entries.flatMap((entry) => resolve(entry.loc, fetched.url) ?? []);
	if (parsed.kind === "index") return { children: locs, pages: [] };
	return parsed.kind === "urlset" ? { children: [], pages: locs } : NOTHING;
}

/**
 * Every page URL the site's sitemaps list: each sitemap robots.txt declares (or `/sitemap.xml`
 * when it declares none), and every child of every sitemap index, breadth-first. Stops at
 * `maxUrls` URLs or `MAX_SITEMAPS` sitemaps, or when the fetcher stops fetching.
 */
export async function walkSitemaps(
	fetcher: SitemapFetcher,
	robots: ParsedRobots | undefined,
	origin: string,
	maxUrls: number,
): Promise<SitemapWalk> {
	const declared = robots?.sitemaps.flatMap((url) => onSiteScheme(url, origin) ?? []) ?? [];
	const queue = declared.length > 0 ? declared : [`${origin}/sitemap.xml`];
	const queued = new Set(queue);
	const urls = new Set<string>();
	let sitemapsRead = 0;

	while (queue.length > 0 && sitemapsRead < MAX_SITEMAPS && urls.size < maxUrls) {
		const read = await readSitemap(fetcher, queue.shift() as string);
		if (read === "stop") break;
		sitemapsRead++;
		const children = read.children.filter((child) => !queued.has(child));
		for (const child of children) queued.add(child);
		queue.push(...children);
		for (const page of read.pages) {
			if (urls.size >= maxUrls) break;
			urls.add(page);
		}
	}
	return { urls: [...urls], sitemapsRead };
}
