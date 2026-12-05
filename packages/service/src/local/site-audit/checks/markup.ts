/// <reference lib="dom" />
import { parseHTML } from "linkedom";

export interface PageImage {
	src: string;
	/** Null when the element has no alt attribute at all. */
	alt: string | null;
}

export interface Subresource {
	url: string;
	/** Browsers block active mixed content outright; passive content they upgrade or show as insecure. */
	active: boolean;
}

export type JsonLdBlock = { ok: true; value: unknown } | { ok: false; empty: boolean; error: string; raw: string };

/** What the per-page Google checks read from a page's HTML that upstream's parsed page doesn't keep. */
export interface PageMarkup {
	viewports: string[];
	/** Images a reader sees: not hidden, not marked decorative, not a tracking pixel. */
	images: PageImage[];
	subresources: Subresource[];
	/** Same-page CSS and JavaScript Googlebot needs to render the page. */
	renderResources: string[];
	canonicals: string[];
	jsonLd: JsonLdBlock[];
	hasMicrodata: boolean;
	/** Numbers in `tel:` links, as written. */
	telephones: string[];
}

function absolute(href: string | null | undefined, base: string): string | undefined {
	const value = href?.trim();
	if (!value) return undefined;
	try {
		return new URL(value, base).toString();
	} catch {
		return undefined;
	}
}

function srcsetUrls(srcset: string | null, base: string): string[] {
	if (!srcset) return [];
	return srcset.split(",").flatMap((candidate) => absolute(candidate.trim().split(/\s+/)[0], base) ?? []);
}

const TRACKING_PIXEL_PX = 2;

function isTrackingPixel(image: Element): boolean {
	const size = (name: string) => Number.parseInt(image.getAttribute(name) ?? "", 10);
	return size("width") <= TRACKING_PIXEL_PX && size("height") <= TRACKING_PIXEL_PX;
}

function isHiddenImage(image: Element): boolean {
	for (let node: Element | null = image; node; node = node.parentElement) {
		if (node.hasAttribute("hidden") || node.getAttribute("aria-hidden") === "true") return true;
		if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(node.getAttribute("style") ?? "")) return true;
	}
	const role = image.getAttribute("role");
	return role === "presentation" || role === "none";
}

function readImages(document: Document, base: string): PageImage[] {
	return [...document.querySelectorAll("img")].flatMap((image) => {
		if (isTrackingPixel(image) || isHiddenImage(image)) return [];
		// Lazy loaders keep the real image in a data attribute and a placeholder in src.
		const src = ["data-src", "data-lazy-src", "src"]
			.map((name) => image.getAttribute(name))
			.find((value) => value && !value.startsWith("data:"));
		return [{ src: absolute(src, base) ?? src ?? "", alt: image.getAttribute("alt") }];
	});
}

const ACTIVE_LINK_RELS = /\b(stylesheet|preload|modulepreload)\b/i;

function readSubresources(document: Document, base: string): Subresource[] {
	const found: Subresource[] = [];
	const add = (url: string | undefined, active: boolean) => {
		if (url) found.push({ url, active });
	};
	for (const script of document.querySelectorAll("script[src]")) add(absolute(script.getAttribute("src"), base), true);
	for (const frame of document.querySelectorAll("iframe[src], embed[src]")) {
		add(absolute(frame.getAttribute("src"), base), true);
	}
	for (const object of document.querySelectorAll("object[data]"))
		add(absolute(object.getAttribute("data"), base), true);
	for (const link of document.querySelectorAll("link[href]")) {
		const rel = link.getAttribute("rel") ?? "";
		if (ACTIVE_LINK_RELS.test(rel)) add(absolute(link.getAttribute("href"), base), true);
		else if (/\bicon\b/i.test(rel)) add(absolute(link.getAttribute("href"), base), false);
	}
	for (const media of document.querySelectorAll("img, source, video, audio, track")) {
		add(absolute(media.getAttribute("src"), base), false);
		for (const url of srcsetUrls(media.getAttribute("srcset"), base)) add(url, false);
	}
	return found;
}

function readRenderResources(document: Document, base: string): string[] {
	const urls = [
		...[...document.querySelectorAll("script[src]")].map((script) => script.getAttribute("src")),
		...[...document.querySelectorAll("link[href]")]
			.filter((link) => /\bstylesheet\b/i.test(link.getAttribute("rel") ?? ""))
			.map((link) => link.getAttribute("href")),
	];
	const origin = new URL(base).origin;
	return [...new Set(urls.flatMap((url) => absolute(url, base) ?? []))].filter((url) => new URL(url).origin === origin);
}

function readJsonLd(document: Document): JsonLdBlock[] {
	return [...document.querySelectorAll("script")]
		.filter((script) => /^\s*application\/ld\+json\s*$/i.test(script.getAttribute("type") ?? ""))
		.map((script) => {
			const raw = script.textContent ?? "";
			try {
				return { ok: true, value: JSON.parse(raw) } as const;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { ok: false, empty: raw.trim() === "", error: message, raw } as const;
			}
		});
}

/** Canonicals Google reads: `rel="canonical"` links in the head and in the HTTP Link header. */
export function readCanonicals(document: Document, base: string, linkHeader: string | undefined): string[] {
	const fromHtml = [...document.querySelectorAll("head link[href]")]
		.filter((link) => /(^|\s)canonical(\s|$)/i.test(link.getAttribute("rel") ?? ""))
		.map((link) => link.getAttribute("href"));
	const fromHeader = [...(linkHeader ?? "").matchAll(/<([^>]*)>([^,<]*)/g)]
		.filter((match) => /rel\s*=\s*"?[^";]*\bcanonical\b/i.test(match[2] ?? ""))
		.map((match) => match[1]);
	return [...fromHtml, ...fromHeader].flatMap((href) => absolute(href, base) ?? []);
}

export function readMarkup(url: string, html: string, headers: Record<string, string> = {}): PageMarkup {
	const { document } = parseHTML(html);
	return {
		viewports: [...document.querySelectorAll('meta[name="viewport" i]')].map(
			(meta) => meta.getAttribute("content") ?? "",
		),
		images: readImages(document, url),
		subresources: readSubresources(document, url),
		renderResources: readRenderResources(document, url),
		canonicals: readCanonicals(document, url, headers.link),
		jsonLd: readJsonLd(document),
		hasMicrodata: document.querySelector("[itemscope][itemtype], [typeof][vocab], [typeof][property]") !== null,
		telephones: [...document.querySelectorAll("a[href]")].flatMap((anchor) => {
			const href = anchor.getAttribute("href")?.trim() ?? "";
			return /^tel:/i.test(href) ? [href.slice(4).replace(/%20/g, " ").split(/[;,]/)[0] ?? ""] : [];
		}),
	};
}

/** The most text quoted from a page into one result. */
export const QUOTE_BUDGET = 200;

const UNSAFE_CHARS = /[\p{Cc}​-‏‪-‮⁦-⁩]/gu;

/**
 * Quotes page text into evidence, never more than `QUOTE_BUDGET` characters in all, as inert
 * text: control and direction-changing characters are dropped and whitespace collapsed.
 */
export class Quoter {
	private remaining = QUOTE_BUDGET;

	quote(value: string, max = 80): string {
		const clean = value.replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
		const room = Math.min(max, this.remaining);
		if (room <= 1) return "“…”";
		const text = clean.length > room ? `${clean.slice(0, room - 1)}…` : clean;
		this.remaining -= text.length;
		return `“${text}”`;
	}
}
