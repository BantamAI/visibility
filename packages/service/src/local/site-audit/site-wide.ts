import type { SiteAuditDuplicateGroup, SiteAuditPageIssue } from "../schema";
import type { AuditResultRun } from "./audits";
import { catalogCheck } from "./catalog";
import { similarity } from "./page-signals";

/** Two pages whose main text shares at least this much (estimated Jaccard of five-word shingles) are near-duplicates. */
export const NEAR_DUPLICATE = 0.9;

/** Pages whose main-area structure is at least this alike are taken to share a template. */
export const SAME_LAYOUT = 0.8;

/** Above this share of the pages a check looks at, a site-wide crawl problem fails rather than warns. */
const FAIL_SHARE = 0.1;

const LISTED = 5;

/** A crawled page as the site-wide checks read it, from what the crawl stored. */
export interface SiteWidePage {
	url: string;
	finalUrl: string | null;
	/** Null when the page wasn't fetched. */
	httpStatus: number | null;
	homepage: boolean;
	/** A sitemap lists the URL. */
	inSitemap: boolean;
	/** The rest are null for a page that didn't answer with HTML, or was stored before they were recorded. */
	canonicalUrl: string | null;
	indexable: boolean | null;
	links: readonly string[] | null;
	textHash: string | null;
	textSignature: readonly number[] | null;
	placeTerms: readonly string[] | null;
	placeSignature: readonly number[] | null;
}

export interface SiteWideInput {
	pages: readonly SiteWidePage[];
	/** The crawl stopped before it reached every URL it found, so a page may be linked only from pages it never saw. */
	cutShort: boolean;
	/** Sitemap URLs the crawl found but didn't fetch. */
	sitemapUnfetched: number;
}

function sameUrl(a: string, b: string): boolean {
	try {
		const left = new URL(a);
		const right = new URL(b);
		left.hash = "";
		right.hash = "";
		return left.toString() === right.toString();
	} catch {
		return false;
	}
}

function pathOf(url: string): string {
	try {
		const parsed = new URL(url);
		return `${parsed.pathname}${parsed.search}`;
	} catch {
		return url;
	}
}

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

function listed(urls: readonly string[]): string {
	const shown = urls.slice(0, LISTED).map(pathOf).join(", ");
	return urls.length > LISTED ? `${shown} and ${urls.length - LISTED} more` : shown;
}

function result(
	checkId: string,
	status: AuditResultRun["status"],
	text: string,
	extra: Omit<AuditResultRun["evidence"], "text"> = {},
): AuditResultRun {
	const problem = status === "fail" || status === "warn";
	return {
		checkId,
		pageUrl: null,
		status,
		evidence: { text, ...extra },
		fix: problem ? (catalogCheck(checkId)?.fix ?? null) : null,
	};
}

const answered = (page: SiteWidePage) => page.httpStatus === 200 && page.indexable !== null;

/** A page Google may index under its own address: it answers 200, isn't noindex, and names no other canonical. */
export function ownCanonical(page: SiteWidePage): boolean {
	if (!answered(page) || page.indexable === false) return false;
	return page.canonicalUrl === null || sameUrl(page.canonicalUrl, page.finalUrl ?? page.url);
}

/** Union-find over indexes, each group named by its lowest index. */
export class Groups {
	private readonly parent: number[];
	constructor(size: number) {
		this.parent = Array.from({ length: size }, (_, index) => index);
	}
	find(index: number): number {
		let root = index;
		while (this.parent[root] !== root) root = this.parent[root] as number;
		this.parent[index] = root;
		return root;
	}
	join(a: number, b: number) {
		const left = this.find(a);
		const right = this.find(b);
		if (left !== right) this.parent[Math.max(left, right)] = Math.min(left, right);
	}
}

/**
 * Groups of pages Google would see as copies of each other: the same main text (exact), or most of
 * it (near). A page that already names another canonical, redirects to one already counted, or is
 * noindex has been dealt with, so only pages that stand as their own canonical are compared.
 */
export function duplicateGroups(pages: readonly SiteWidePage[]): SiteAuditDuplicateGroup[] {
	const seen = new Set<string>();
	const compared = pages.filter((page) => {
		if (!ownCanonical(page) || page.textHash === null) return false;
		const key = page.finalUrl ?? page.url;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});

	const groups = new Groups(compared.length);
	const lowest = new Map<number, number>();
	const link = (a: number, b: number, share: number) => {
		const low = Math.min(share, lowest.get(groups.find(a)) ?? 1, lowest.get(groups.find(b)) ?? 1);
		groups.join(a, b);
		lowest.set(groups.find(a), low);
	};

	const byHash = new Map<string, number>();
	compared.forEach((page, index) => {
		const first = byHash.get(page.textHash as string);
		if (first === undefined) byHash.set(page.textHash as string, index);
		else link(first, index, 1);
	});
	const distinct = [...byHash.values()];
	for (let i = 0; i < distinct.length; i++) {
		const a = compared[distinct[i] as number]?.textSignature;
		if (!a) continue;
		for (let j = i + 1; j < distinct.length; j++) {
			const b = compared[distinct[j] as number]?.textSignature;
			if (!b) continue;
			const share = similarity(a, b);
			if (share >= NEAR_DUPLICATE) link(distinct[i] as number, distinct[j] as number, share);
		}
	}

	const members = new Map<number, number[]>();
	compared.forEach((_, index) => {
		const root = groups.find(index);
		members.set(root, [...(members.get(root) ?? []), index]);
	});
	return [...members.entries()]
		.filter(([, indexes]) => indexes.length > 1)
		.map(([root, indexes]) => {
			const hashes = new Set(indexes.map((index) => compared[index]?.textHash));
			const exact = hashes.size === 1;
			return {
				kind: exact ? ("exact" as const) : ("near" as const),
				similarity: exact ? 1 : Math.round((lowest.get(root) ?? NEAR_DUPLICATE) * 100) / 100,
				pages: indexes.map((index) => compared[index]?.url as string).sort(),
			};
		})
		.sort(
			(a, b) =>
				Number(a.kind === "near") - Number(b.kind === "near") ||
				b.pages.length - a.pages.length ||
				(a.pages[0] ?? "").localeCompare(b.pages[0] ?? ""),
		);
}

export function duplicateContent(input: SiteWideInput): AuditResultRun {
	const comparable = input.pages.filter((page) => ownCanonical(page) && page.textHash !== null).length;
	if (comparable < 2) {
		return result("duplicate-content", "not_checked", "Fewer than two crawled pages had enough main text to compare.");
	}
	const groups = duplicateGroups(input.pages);
	if (groups.length === 0) {
		return result(
			"duplicate-content",
			"pass",
			`No two of the ${plural(comparable, "page")} compared share most of their main text.`,
		);
	}
	const exact = groups.filter((group) => group.kind === "exact");
	const pages = groups.flatMap((group) => group.pages);
	const described = groups
		.slice(0, LISTED)
		.map((group) =>
			group.kind === "exact"
				? `${listed(group.pages)} (the same text)`
				: `${listed(group.pages)} (at least ${Math.round(group.similarity * 100)}% the same)`,
		)
		.join("; ");
	const more = groups.length > LISTED ? `; and ${plural(groups.length - LISTED, "more group")}` : "";
	return result(
		"duplicate-content",
		exact.length > 0 ? "fail" : "warn",
		`${plural(pages.length, "page")} of ${comparable} compared fall into ${plural(groups.length, "group")} of copies, each its own canonical: ${described}${more}.`,
		{ pages, duplicates: groups },
	);
}

function keysOf(page: SiteWidePage): string[] {
	return page.finalUrl && page.finalUrl !== page.url ? [page.url, page.finalUrl] : [page.url];
}

/** How many crawled pages link to each URL, not counting a page's links to itself. */
function inboundLinks(live: readonly SiteWidePage[]): (page: SiteWidePage) => number {
	const linkedFrom = new Map<string, number>();
	for (const page of live) {
		const own = new Set(keysOf(page));
		for (const target of page.links ?? []) {
			if (!own.has(target)) linkedFrom.set(target, (linkedFrom.get(target) ?? 0) + 1);
		}
	}
	return (page) => keysOf(page).reduce((sum, key) => sum + (linkedFrom.get(key) ?? 0), 0);
}

interface LinkFindings {
	sitemapPages: number;
	orphans: string[];
	deadEnds: string[];
	homepageDeadEnd: boolean;
	cutShort: boolean;
}

function describeLinks(found: LinkFindings): string {
	const { orphans, deadEnds, homepageDeadEnd } = found;
	const has = (n: number) => (n === 1 ? "has" : "have");
	const parts = [
		homepageDeadEnd &&
			"The homepage has no `<a href>` links to the rest of the site, so Google can't follow its navigation.",
		orphans.length > 0 &&
			`${plural(orphans.length, "sitemap page")} of ${found.sitemapPages} crawled ${has(orphans.length)} no link from any other crawled page: ${listed(orphans)}.`,
		deadEnds.length > (homepageDeadEnd ? 1 : 0) &&
			`${plural(deadEnds.length, "page")} ${has(deadEnds.length)} no \`<a href>\` links on: ${listed(deadEnds)}.`,
		orphans.length > 0 &&
			found.cutShort &&
			"The crawl stopped before it reached every page, so some of these may be linked from pages it didn't fetch.",
	];
	return parts.filter(Boolean).join(" ");
}

export function internalLinks(input: SiteWideInput): AuditResultRun {
	const live = input.pages.filter((page) => answered(page) && page.links !== null);
	if (live.length === 0) {
		return result("internal-links", "not_checked", "No crawled page answered with HTML, so no links were read.");
	}

	const inbound = inboundLinks(live);
	const inSitemap = live.filter((page) => page.inSitemap && page.indexable && !page.homepage);
	const found: LinkFindings = {
		sitemapPages: inSitemap.length,
		orphans: inSitemap.filter((page) => inbound(page) === 0).map((page) => page.url),
		deadEnds: live.filter((page) => page.links?.length === 0).map((page) => page.url),
		homepageDeadEnd: live.some((page) => page.homepage && page.links?.length === 0),
		cutShort: input.cutShort,
	};
	const issues: SiteAuditPageIssue[] = [
		...found.orphans.map((page) => ({ page, issue: "Listed in the sitemap, but no crawled page links to it" })),
		...found.deadEnds.map((page) => ({ page, issue: "Has no `<a href>` links to other pages on the site" })),
	];
	if (issues.length === 0) {
		return result(
			"internal-links",
			"pass",
			`All ${plural(live.length, "crawled page")} link to other pages with \`<a href>\`, and each sitemap page among them has a link from another page.`,
		);
	}

	const orphanShare = inSitemap.length === 0 ? 0 : found.orphans.length / inSitemap.length;
	const fails = found.homepageDeadEnd || (!input.cutShort && orphanShare > FAIL_SHARE);
	return result("internal-links", fails ? "fail" : "warn", describeLinks(found), {
		pages: [...new Set(issues.map((issue) => issue.page))],
		issues,
	});
}

function sitemapIssue(page: SiteWidePage): string | undefined {
	const status = page.httpStatus as number;
	if (page.finalUrl && !sameUrl(page.finalUrl, page.url)) return `Redirects to ${page.finalUrl}`;
	if (status !== 200) return `Returns HTTP ${status}`;
	if (page.indexable === false) return "Is marked noindex";
	if (page.canonicalUrl && !sameUrl(page.canonicalUrl, page.url)) return `Names ${page.canonicalUrl} as its canonical`;
	return undefined;
}

export function sitemapCoverage(input: SiteWideInput): AuditResultRun {
	const listedPages = input.pages.filter((page) => page.inSitemap && page.httpStatus !== null);
	if (listedPages.length === 0) {
		return result(
			"sitemap-coverage",
			"not_checked",
			"The crawl fetched no URL the sitemaps list, or the site has no sitemap.",
		);
	}
	const issues = listedPages.flatMap((page) => {
		const issue = sitemapIssue(page);
		return issue ? [{ page: page.url, issue }] : [];
	});
	const unfetched =
		input.sitemapUnfetched > 0
			? ` ${plural(input.sitemapUnfetched, "other sitemap URL")} ${input.sitemapUnfetched === 1 ? "wasn't" : "weren't"} fetched before the crawl stopped.`
			: "";
	if (issues.length === 0) {
		return result(
			"sitemap-coverage",
			"pass",
			`All ${plural(listedPages.length, "sitemap URL")} checked return 200, can be indexed and are their own canonical.${unfetched}`,
		);
	}
	const share = issues.length / listedPages.length;
	const described = issues
		.slice(0, LISTED)
		.map((entry) => `${pathOf(entry.page)}: ${entry.issue.charAt(0).toLowerCase()}${entry.issue.slice(1)}`)
		.join("; ");
	const more = issues.length > LISTED ? `; and ${issues.length - LISTED} more` : "";
	return result(
		"sitemap-coverage",
		share > FAIL_SHARE ? "fail" : "warn",
		`${issues.length} of ${plural(listedPages.length, "sitemap URL")} checked shouldn't be listed: ${described}${more}.${unfetched}`,
		{ pages: issues.map((entry) => entry.page), issues },
	);
}

/** The site-wide checks a full audit runs once its crawl is done. */
export function siteWideResults(input: SiteWideInput): AuditResultRun[] {
	return [duplicateContent(input), internalLinks(input), sitemapCoverage(input)];
}

/**
 * Which pages share a template, from how alike their main areas are built: each page joins the
 * first template whose first page it matches, taking pages with the shortest paths first so a
 * template is named after its hub page. Pages that match no other are left out.
 */
export function assignTemplates(
	pages: readonly { id: string; url: string; layoutSignature: readonly number[] | null }[],
): Map<string, string> {
	const ordered = pages
		.filter((page) => page.layoutSignature !== null)
		.sort((a, b) => pathOf(a.url).length - pathOf(b.url).length || a.url.localeCompare(b.url));
	const templates: { url: string; signature: readonly number[]; members: string[] }[] = [];
	for (const page of ordered) {
		const signature = page.layoutSignature as readonly number[];
		const template = templates.find((entry) => similarity(entry.signature, signature) >= SAME_LAYOUT);
		if (template) template.members.push(page.id);
		else templates.push({ url: page.url, signature, members: [page.id] });
	}
	const assigned = new Map<string, string>();
	for (const template of templates) {
		if (template.members.length < 2) continue;
		for (const id of template.members) assigned.set(id, template.url);
	}
	return assigned;
}
