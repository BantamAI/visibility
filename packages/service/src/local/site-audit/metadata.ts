import type { CheckResult, CheckStatus, ParsedPage, SiteArtifacts } from "@workspace/site-audit";
import { type CatalogCheck, catalogCheck } from "./catalog";

type Field = [name: string, read: (page: ParsedPage) => string];

const CORE_FIELDS: Field[] = [
	["title", (page) => page.title],
	["meta description", (page) => page.metaDescription],
	["canonical", (page) => page.canonical],
];

const SOCIAL_FIELDS: Field[] = [
	["og:image", (page) => page.ogImage],
	["og:type", (page) => page.ogType],
	["lang", (page) => page.lang],
];

function gaps(pages: ParsedPage[], fields: Field[]) {
	return fields
		.map(([field, read]) => ({ field, urls: pages.filter((page) => !read(page)).map((page) => page.url) }))
		.filter((gap) => gap.urls.length > 0);
}

function pageCount(n: number): string {
	return `${n} ${n === 1 ? "page" : "pages"}`;
}

function toResult(entry: CatalogCheck, status: CheckStatus, evidence: string, pages: string[] = []): CheckResult {
	return {
		id: entry.id,
		group: "understand",
		title: entry.title,
		status,
		evidence,
		...(status !== "pass" && status !== "not_checked" && { fix: entry.fix }),
		...(pages.length > 0 && { pages: [...new Set(pages)] }),
	};
}

/**
 * Upstream's `metadata` check fails a page for missing Open Graph tags, which Google doesn't use,
 * so its result is replaced by a scored check of what Google reads and an optional one for the rest.
 */
export function splitMetadata(site: SiteArtifacts): [core: CheckResult, social: CheckResult] {
	const core = catalogCheck("metadata") as CatalogCheck;
	const social = catalogCheck("metadata-social") as CatalogCheck;
	const pages = site.pages.flatMap((page) => (page.parsed ? [page.parsed] : []));
	if (pages.length === 0) {
		const evidence = "Couldn't check page markup: no page was fetched.";
		return [toResult(core, "not_checked", evidence), toResult(social, "not_checked", evidence)];
	}

	const coreGaps = gaps(pages, CORE_FIELDS);
	const titles = pages.map((page) => page.title).filter(Boolean);
	const duplicated = titles.filter((title, i) => titles.indexOf(title) !== i);
	const coreParts = coreGaps.map((gap) => `${gap.field} missing on ${pageCount(gap.urls.length)}`);
	if (duplicated.length > 0) coreParts.push("duplicate titles");
	const coreResult =
		coreParts.length === 0
			? toResult(core, "pass", `All ${pageCount(pages.length)} have a unique title, a description and a canonical.`)
			: toResult(
					core,
					coreGaps.some((gap) => gap.field !== "canonical") ? "fail" : "warn",
					`${coreParts.join("; ")}.`,
					[
						...coreGaps.flatMap((gap) => gap.urls),
						...pages.filter((page) => duplicated.includes(page.title)).map((page) => page.url),
					],
				);

	const socialGaps = gaps(pages, SOCIAL_FIELDS);
	const socialResult =
		socialGaps.length === 0
			? toResult(social, "pass", `All ${pageCount(pages.length)} have og:image, og:type and lang.`)
			: toResult(
					social,
					"info",
					`${socialGaps.map((gap) => `${gap.field} missing on ${pageCount(gap.urls.length)}`).join("; ")}.`,
					socialGaps.flatMap((gap) => gap.urls),
				);

	return [coreResult, socialResult];
}
