/**
 * Which URLs a full crawl follows, and which it leaves for last. The page tests follow upstream's
 * sampler (`packages/site-audit/src/sample.ts`), which keeps them private; an upstream sync that
 * changes them should change these too.
 */

const NON_PAGE =
	/\.(pdf|png|jpe?g|gif|webp|avif|svg|ico|zip|gz|rar|xml|json|txt|csv|ics|mp4|mov|webm|mp3|wav|css|js|docx?|xlsx?|pptx?|woff2?|ttf)$/i;

const BOILERPLATE =
	/(^|-)(careers?|jobs?|legal|privacy|terms|tos|cookies?|polic(y|ies)|agreements?|disclosures?|dpa|compliance)(-|$)/;

const NON_ENGLISH_LOCALE =
	/^(ar|bg|bn|br|ca|cs|da|de|el|es|et|fa|fi|fr|he|hi|hr|hu|id|it|ja|ko|lt|lv|ms|nb|nl|no|pl|pt|ro|ru|sk|sl|sr|sv|th|tr|uk|vi|zh|zhs|zht)([-_][a-z]{2,4})?$/i;

const LOCALE_SHAPED = /^[a-z]{2,3}([-_][a-z]{2,4})?$/i;

const TRACKING_PARAM = /^(utm_.+|srsltid|gclid|fbclid|msclkid)$/i;

export type DeferReason = "translation" | "boilerplate";

/** The URL as the crawl records it, or undefined when it's off the site or not a web address. */
export function crawlUrl(href: string, origin: string): string | undefined {
	let url: URL;
	try {
		url = new URL(href, origin);
	} catch {
		return undefined;
	}
	if (url.origin !== origin) return undefined;
	url.hash = "";
	for (const key of [...url.searchParams.keys()]) {
		if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
	}
	return url.toString();
}

/** A file the address says isn't a web page, so it's never fetched. */
export function isNonHtmlPath(url: string): boolean {
	return NON_PAGE.test(new URL(url).pathname);
}

function segments(url: string): string[] {
	return new URL(url).pathname.toLowerCase().replace(/\/+$/, "").split("/").filter(Boolean);
}

/** The key `deferReason` looks pages up by: the path without a trailing slash, lowercased. */
export function pathKey(url: string): string {
	return segments(url).join("/");
}

/**
 * Why a page waits until everything else is crawled: a legal or careers page, or a translation of
 * another page. A locale-shaped segment marks a translation when it's a known non-English locale,
 * or when dropping it gives a page the crawl already knows.
 */
export function deferReason(url: string, knownPaths: ReadonlySet<string>): DeferReason | undefined {
	const parts = segments(url);
	if (parts.some((part) => BOILERPLATE.test(part))) return "boilerplate";
	const translated = parts.slice(0, 2).some((part, index) => {
		if (!LOCALE_SHAPED.test(part)) return false;
		const untranslated = parts.filter((_, other) => other !== index).join("/");
		return NON_ENGLISH_LOCALE.test(part) || (untranslated !== "" && knownPaths.has(untranslated));
	});
	return translated ? "translation" : undefined;
}
