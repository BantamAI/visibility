/// <reference lib="dom" />
import { parseHTML } from "linkedom";

/** About 15,000 tokens: longer than nearly every home-services page, short enough to keep a page's judging cheap. */
export const MAX_PAGE_TEXT = 60_000;

/**
 * Navigation and footers are folded to one line each, as the labelling page folds them into small
 * boxes. Footers keep more, since they often carry the address and licence numbers.
 */
const MAX_CHROME_TEXT = { NAV: 300, FOOTER: 1500 } as const;

const DROPPED = "script, style, noscript, template, svg, canvas, iframe, object, embed, head, [hidden]";
const HIDDEN_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden/i;
const BLOCKS = new Set([
	"ADDRESS",
	"ARTICLE",
	"ASIDE",
	"BLOCKQUOTE",
	"DD",
	"DETAILS",
	"DIV",
	"DL",
	"DT",
	"FIELDSET",
	"FIGCAPTION",
	"FIGURE",
	"FORM",
	"HEADER",
	"HR",
	"MAIN",
	"OL",
	"P",
	"PRE",
	"SECTION",
	"SUMMARY",
	"TABLE",
	"UL",
]);
const UNSAFE_CHARS = /[\p{Cc}​-‏‪-‮⁦-⁩]/gu;

const clean = (text: string) => text.replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();

class Lines {
	private lines: string[] = [];
	private current = "";

	text(value: string) {
		this.current += value;
	}

	/** Ends the current line, starting the next with `prefix`. */
	break(prefix = "") {
		const line = clean(this.current);
		if (line) this.lines.push(line);
		this.current = prefix;
	}

	toString() {
		this.break();
		return this.lines.join("\n");
	}
}

const SPACED = new Set(["TD", "TH", "A", "SPAN", "BUTTON"]);

/** What starts the element's own line, or undefined when it runs on in the current one. */
function linePrefix(tag: string): string | undefined {
	const heading = /^H([1-6])$/.exec(tag)?.[1];
	if (heading) return `${"#".repeat(Number(heading))} `;
	if (tag === "LI") return "- ";
	if (tag === "TR") return "| ";
	return BLOCKS.has(tag) ? "" : undefined;
}

function foldChrome(element: Element, out: Lines) {
	const tag = element.tagName as keyof typeof MAX_CHROME_TEXT;
	const inner = new Lines();
	for (const child of element.childNodes) walk(child, inner);
	const text = clean(
		inner
			.toString()
			.split("\n")
			.map((line) => line.replace(/^(#+|-|\|) /, ""))
			.join(" · "),
	);
	if (!text) return;
	const max = MAX_CHROME_TEXT[tag];
	const folded = text.length > max ? `${text.slice(0, max - 1)}…` : text;
	out.break(`[${tag === "NAV" ? "Navigation" : "Footer"}: ${folded}]`);
	out.break();
}

function walkElement(element: Element, out: Lines) {
	const tag = element.tagName;
	if (tag === "NAV" || tag === "FOOTER") return foldChrome(element, out);
	if (tag === "BR") return out.break();
	if (tag === "IMG") {
		const alt = clean(element.getAttribute("alt") ?? "");
		if (alt) out.text(` [Image: ${alt}] `);
		return;
	}

	const prefix = linePrefix(tag);
	if (prefix !== undefined) out.break(prefix);
	for (const child of element.childNodes) {
		walk(child, out);
		if (tag === "TR" && child.nodeType === 1) out.text(" | ");
	}
	if (prefix !== undefined) out.break();
	else if (SPACED.has(tag)) out.text(" ");
}

function walk(node: Node, out: Lines) {
	if (node.nodeType === 3) out.text(node.textContent ?? "");
	else if (node.nodeType === 1 && !HIDDEN_STYLE.test((node as Element).getAttribute("style") ?? ""))
		walkElement(node as Element, out);
}

export interface PageText {
	title: string;
	text: string;
	truncated: boolean;
}

/**
 * A page as the judge reads it: its title and visible text in reading order, with headings, list
 * items and table rows on their own lines, images by their alt text, and navigation and footers
 * folded to a short line. Scripts, styles and hidden elements are dropped.
 */
export function readPageText(html: string): PageText {
	const { document } = parseHTML(html);
	const title = clean(document.querySelector("title")?.textContent ?? "");
	for (const element of document.querySelectorAll(DROPPED)) element.remove();
	const out = new Lines();
	walk(document.body ?? document.documentElement, out);
	const text = out.toString();
	const truncated = text.length > MAX_PAGE_TEXT;
	return { title, text: truncated ? text.slice(0, MAX_PAGE_TEXT) : text, truncated };
}
