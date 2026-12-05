import {
	type CheckStatus,
	type Fetched,
	type FetchedResponse,
	isOk,
	isResponse,
	type PageArtifacts,
	type ParsedPage,
	type ParsedRobots,
	parsePage,
	type SiteArtifacts,
} from "@workspace/site-audit";
import type { AuditResultRun } from "../audits";
import { type CatalogCheck, catalogCheck } from "../catalog";
import { type PageMarkup, Quoter, readMarkup } from "./markup";
import { structuredDataIssues } from "./structured-data";

/** What the page checks read about the site as a whole. */
export type PageCheckSite = Pick<SiteArtifacts, "origin" | "robotsFetch" | "robots">;

const PAGE_CHECK_IDS = [
	"googlebot-robots",
	"http-ok",
	"structured-data-valid",
	"canonical-consistency",
	"https",
	"mobile-viewport",
	"image-alt",
] as const;

type PageCheckId = (typeof PAGE_CHECK_IDS)[number];

export interface CanonicalFetcher {
	get(url: string): Promise<Fetched>;
}

interface Page {
	url: string;
	response?: FetchedResponse;
	fetched: Fetched;
	parsed?: ParsedPage;
	markup?: PageMarkup;
}

interface Outcome {
	status: CheckStatus;
	text: string;
}

const GOOGLEBOT = "Googlebot";
const LISTED = 3;

const SKIPPED: Record<string, string> = {
	budget: "The audit's request budget ran out before this page was fetched.",
	robots: "robots.txt keeps ChatSpyBot off this page, so it wasn't fetched.",
	"crawl-delay": "The site's Crawl-delay is too long to fetch this page within the audit.",
	"host-stopped": "The site stopped answering, so this page wasn't fetched.",
};

function notFetched(page: Page): Outcome {
	const { fetched } = page;
	if (fetched.kind === "skipped") return { status: "not_checked", text: SKIPPED[fetched.reason] ?? "Not fetched." };
	if (fetched.kind === "error") return { status: "not_checked", text: "The page didn't answer." };
	return { status: "not_checked", text: `The page returned HTTP ${fetched.status}, so its markup wasn't checked.` };
}

function plural(n: number, word: string): string {
	return `${n} ${word}${n === 1 ? "" : "s"}`;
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

function hostOf(url: string): string {
	return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
}

function sameOrigin(url: string, origin: string): boolean {
	try {
		return new URL(url).origin === origin;
	} catch {
		return false;
	}
}

type GoogleRobots =
	| { state: "rules"; robots?: ParsedRobots }
	| { state: "unavailable"; text: string }
	| { state: "unknown" };

/** robots.txt as Google reads it: a missing file allows everything, and a server error stops crawling while it lasts. */
function googleRobots(site: PageCheckSite): GoogleRobots {
	const fetched = site.robotsFetch;
	if (fetched.kind === "skipped") return { state: "unknown" };
	if (fetched.kind === "error") {
		return {
			state: "unavailable",
			text: "robots.txt couldn't be fetched. While it can't be, Google stops crawling the site.",
		};
	}
	if (fetched.status === 429 || fetched.status >= 500) {
		return {
			state: "unavailable",
			text: `robots.txt returned HTTP ${fetched.status}. While it does, Google stops crawling the site.`,
		};
	}
	return { state: "rules", robots: fetched.status >= 200 && fetched.status < 300 ? site.robots : undefined };
}

function googlebotAllowed(robots: GoogleRobots, url: string, origin: string): boolean | undefined {
	if (robots.state !== "rules") return undefined;
	if (!robots.robots) return true;
	return sameOrigin(url, origin) ? robots.robots.isAllowed(url, GOOGLEBOT) !== false : undefined;
}

function googlebotCheck(page: Page, site: PageCheckSite, robots: GoogleRobots): Outcome {
	if (robots.state === "unknown") return { status: "not_checked", text: "robots.txt wasn't fetched." };
	if (robots.state === "unavailable") return { status: "warn", text: robots.text };
	// Google reads the robots.txt of the URL a redirect ends at.
	const url = page.response && sameOrigin(page.response.url, site.origin) ? page.response.url : page.url;
	if (googlebotAllowed(robots, url, site.origin) === false) {
		return { status: "fail", text: "robots.txt blocks Googlebot from this page, so Google can't crawl it." };
	}
	const blocked = (page.markup?.renderResources ?? []).filter(
		(resource) => googlebotAllowed(robots, resource, site.origin) === false,
	);
	if (blocked.length > 0) {
		const quoter = new Quoter();
		const listed = blocked.slice(0, LISTED).map((resource) => quoter.quote(new URL(resource).pathname, 60));
		return {
			status: "warn",
			text: `robots.txt blocks Googlebot from ${plural(blocked.length, "script or stylesheet")} this page needs to render: ${listed.join(", ")}.`,
		};
	}
	const scope = page.markup ? " and the scripts and stylesheets it needs" : "";
	return { status: "pass", text: `robots.txt lets Googlebot crawl this page${scope}.` };
}

const SOFT_404 =
	/\b(404|page not found|not found|page (can['’]?t|cannot) be found|(doesn['’]?t|does not|no longer) exists?)\b/i;

function httpOkCheck(page: Page): Outcome {
	const { fetched } = page;
	if (fetched.kind === "skipped") return notFetched(page);
	if (fetched.kind === "error") return { status: "fail", text: "The page didn't answer." };
	const { status } = fetched;
	if (status === 429) return { status: "not_checked", text: "The site rate-limited the audit (HTTP 429)." };
	if (status === 403) {
		return {
			status: "warn",
			text: "The page refused the audit (HTTP 403). If bot protection did that, check in Search Console's URL Inspection that Googlebot gets through.",
		};
	}
	if (status >= 300 && status < 400)
		return { status: "fail", text: `The page redirects too many times (last HTTP ${status}).` };
	if (status < 200 || status >= 400) return { status: "fail", text: `The page returned HTTP ${status}.` };
	const heading = page.parsed?.headings.find((h) => h.level === 1)?.text ?? "";
	if (page.parsed && (SOFT_404.test(page.parsed.title) || SOFT_404.test(heading))) {
		return {
			status: "warn",
			text: `The page returns HTTP ${status} but reads like an error page, which Google treats as a soft 404.`,
		};
	}
	return { status: "pass", text: `The page returns HTTP ${status}.` };
}

function httpsCheck(page: Page): Outcome {
	if (!page.response || !page.markup) return notFetched(page);
	if (new URL(page.response.url).protocol !== "https:") {
		return { status: "fail", text: "The page is served over plain HTTP." };
	}
	const insecure = page.markup.subresources.filter((resource) => resource.url.startsWith("http:"));
	if (insecure.length === 0) return { status: "pass", text: "The page and everything it loads use HTTPS." };
	const active = insecure.filter((resource) => resource.active);
	const quoter = new Quoter();
	const listed = [...active, ...insecure.filter((resource) => !resource.active)]
		.slice(0, LISTED)
		.map((resource) => quoter.quote(resource.url, 60));
	const blocked =
		active.length > 0 ? ` Browsers block ${plural(active.length, "script, stylesheet or frame")} of them.` : "";
	return {
		status: "warn",
		text: `The page loads ${plural(insecure.length, "resource")} over plain HTTP: ${listed.join(", ")}.${blocked}`,
	};
}

function viewportCheck(page: Page): Outcome {
	if (!page.markup) return notFetched(page);
	const [viewport] = page.markup.viewports;
	if (viewport === undefined)
		return { status: "fail", text: "The page has no viewport meta tag, so phones show it as a shrunken desktop page." };
	if (!/width\s*=\s*device-width/i.test(viewport)) {
		return {
			status: "warn",
			text: `The viewport doesn't set \`width=device-width\`: ${new Quoter().quote(viewport, 80)}.`,
		};
	}
	return { status: "pass", text: "The page sets a responsive viewport." };
}

const FILENAME_ALT = /^[\w-]+\.(jpe?g|png|gif|webp|avif|svg)$|^(img|image|dsc|photo|pic)[\s_-]?\d+$/i;

function imageAltCheck(page: Page): Outcome {
	if (!page.markup) return notFetched(page);
	const { images } = page.markup;
	if (images.length === 0) return { status: "pass", text: "The page has no content images." };
	const lacking = images.filter((image) => image.alt === null || FILENAME_ALT.test(image.alt.trim()));
	if (lacking.length === 0) return { status: "pass", text: `All ${plural(images.length, "image")} have alt text.` };
	const quoter = new Quoter();
	const listed = lacking.slice(0, LISTED).map((image) => quoter.quote(image.src.split("/").pop() || image.src, 60));
	return {
		status: lacking.length * 2 > images.length ? "fail" : "warn",
		text: `${lacking.length} of ${plural(images.length, "image")} have no alt text, or only a file name: ${listed.join(", ")}.`,
	};
}

function structuredDataCheck(page: Page, site: PageCheckSite): Outcome {
	if (!page.markup || !page.parsed) return notFetched(page);
	const { jsonLd, hasMicrodata } = page.markup;
	if (jsonLd.length === 0) {
		return hasMicrodata
			? { status: "not_checked", text: "The page uses microdata or RDFa, which this check doesn't read yet." }
			: { status: "pass", text: "The page has no JSON-LD to validate." };
	}
	const issues = structuredDataIssues(
		jsonLd,
		{ url: page.response?.url ?? page.url, siteHost: hostOf(site.origin), visibleText: page.parsed.text },
		new Quoter(),
	);
	if (issues.length === 0) return { status: "pass", text: `${plural(jsonLd.length, "JSON-LD block")} valid.` };
	const ranked = [...issues].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1));
	const shown = ranked.slice(0, 5).map((issue) => issue.message);
	const more = issues.length > shown.length ? ` And ${issues.length - shown.length} more.` : "";
	return {
		status: issues.some((issue) => issue.severity === "error") ? "fail" : "warn",
		text: `${shown.join(" ")}${more}`,
	};
}

function noindexed(response: FetchedResponse, parsed: ParsedPage | undefined): boolean {
	const directives = `${parsed?.robotsMeta ?? ""}, ${(response.headers["x-robots-tag"] ?? "").toLowerCase()}`;
	return /(^|[\s,:])(noindex|none)\b/.test(directives);
}

interface CanonicalTarget {
	response?: FetchedResponse;
	fetched: Fetched;
	parsed?: ParsedPage;
	markup?: PageMarkup;
}

function toTarget(fetched: Fetched, page?: Page): CanonicalTarget {
	if (page) return { fetched, response: page.response, parsed: page.parsed, markup: page.markup };
	if (!isOk(fetched)) return { fetched, response: isResponse(fetched) ? fetched : undefined };
	return {
		fetched,
		response: fetched,
		parsed: parsePage(fetched.url, fetched.body),
		markup: readMarkup(fetched.url, fetched.body, fetched.headers),
	};
}

function targetProblems(
	target: CanonicalTarget & { response: FetchedResponse },
	canonical: string,
	pageUrl: string,
	site: PageCheckSite,
	robots: GoogleRobots,
): { failures: string[]; warnings: string[] } {
	const { response } = target;
	const failures: string[] = [];
	const warnings: string[] = [];
	if (response.status < 200 || response.status >= 300) failures.push(`returns HTTP ${response.status}`);
	if (target.parsed && noindexed(response, target.parsed)) failures.push("is marked noindex");
	if (googlebotAllowed(robots, response.url, site.origin) === false) {
		failures.push("is blocked from Googlebot by robots.txt");
	}
	if (response.hops.length > 0) warnings.push("redirects");
	const onward = target.markup?.canonicals[0];
	if (onward && !sameUrl(onward, response.url)) warnings.push("names another canonical");
	if (new URL(canonical).protocol === "http:" && new URL(pageUrl).protocol === "https:") {
		warnings.push("is the plain-HTTP address");
	}
	return { failures, warnings };
}

function canonicalCheck(
	page: Page,
	target: CanonicalTarget | undefined,
	site: PageCheckSite,
	robots: GoogleRobots,
): Outcome {
	if (!page.markup || !page.response) return notFetched(page);
	const distinct = page.markup.canonicals.filter((url, i, all) => all.findIndex((other) => sameUrl(other, url)) === i);
	const [canonical] = distinct;
	if (!canonical) return { status: "pass", text: "The page declares no canonical, so Google chooses one." };
	const quoter = new Quoter();
	if (distinct.length > 1) {
		const listed = distinct.slice(0, LISTED).map((url) => quoter.quote(url, 60));
		return {
			status: "fail",
			text: `The page declares ${distinct.length} different canonicals, so Google may ignore them all: ${listed.join(", ")}.`,
		};
	}
	if (sameUrl(canonical, page.response.url)) return { status: "pass", text: "The page's canonical points at itself." };
	const named = quoter.quote(canonical, 80);
	if (!target || target.fetched.kind === "skipped") {
		return { status: "not_checked", text: `The canonical ${named} wasn't fetched.` };
	}
	if (!target.response) return { status: "not_checked", text: `The canonical ${named} didn't answer.` };

	const { failures, warnings } = targetProblems(
		{ ...target, response: target.response },
		canonical,
		page.response.url,
		site,
		robots,
	);
	const problems = [...failures, ...warnings];
	if (problems.length === 0) return { status: "pass", text: `The canonical ${named} loads and can be indexed.` };
	return {
		status: failures.length > 0 ? "fail" : "warn",
		text: `The canonical ${named} ${problems.join(", and ")}.`,
	};
}

function toPage(artifacts: PageArtifacts): Page {
	const response = isResponse(artifacts.html) ? artifacts.html : undefined;
	const markup = artifacts.parsed && response ? readMarkup(response.url, response.body, response.headers) : undefined;
	return { url: artifacts.url, fetched: artifacts.html, response, parsed: artifacts.parsed, markup };
}

function toResult(entry: CatalogCheck, pageUrl: string, outcome: Outcome): AuditResultRun {
	return {
		checkId: entry.id,
		pageUrl,
		status: outcome.status,
		evidence: { text: outcome.text, pages: [pageUrl] },
		fix: outcome.status === "warn" || outcome.status === "fail" ? entry.fix : null,
	};
}

async function fetchCanonicalTargets(pages: Page[], fetcher: CanonicalFetcher): Promise<Map<string, CanonicalTarget>> {
	const targets = new Map<string, CanonicalTarget>();
	const audited = (url: string) =>
		pages.find((page) => sameUrl(page.url, url) || (page.response && sameUrl(page.response.url, url)));
	for (const page of pages) {
		const canonical = page.markup?.canonicals[0];
		if (!canonical || !page.response || sameUrl(canonical, page.response.url) || targets.has(canonical)) continue;
		const known = audited(canonical);
		if (known?.response) {
			// A page the audit reached through a redirect sits at its final URL without one.
			const direct = sameUrl(known.url, canonical) ? known : { ...known, response: { ...known.response, hops: [] } };
			targets.set(canonical, toTarget(known.fetched, direct));
			continue;
		}
		if (!/^https?:$/.test(new URL(canonical).protocol)) continue;
		targets.set(canonical, toTarget(await fetcher.get(canonical)));
	}
	return targets;
}

/**
 * Google's per-page requirements and recommendations, one result per check per audited page.
 * Page content is only ever read and quoted, never acted on. Canonical URLs not already audited are
 * fetched with the audit's fetcher, so they count against its request budget.
 */
export async function googlePageChecks(
	site: PageCheckSite,
	pages: PageArtifacts[],
	fetcher: CanonicalFetcher,
): Promise<AuditResultRun[]> {
	const read = pages.map(toPage);
	const robots = googleRobots(site);
	const targets = await fetchCanonicalTargets(read, fetcher);
	const entries = Object.fromEntries(PAGE_CHECK_IDS.map((id) => [id, catalogCheck(id) as CatalogCheck])) as Record<
		PageCheckId,
		CatalogCheck
	>;

	return read.flatMap((page) => {
		const canonical = page.markup?.canonicals[0];
		const outcomes: Record<PageCheckId, Outcome> = {
			"googlebot-robots": googlebotCheck(page, site, robots),
			"http-ok": httpOkCheck(page),
			"structured-data-valid": structuredDataCheck(page, site),
			"canonical-consistency": canonicalCheck(page, canonical ? targets.get(canonical) : undefined, site, robots),
			https: httpsCheck(page),
			"mobile-viewport": viewportCheck(page),
			"image-alt": imageAltCheck(page),
		};
		return PAGE_CHECK_IDS.map((id) => toResult(entries[id], page.url, outcomes[id]));
	});
}
