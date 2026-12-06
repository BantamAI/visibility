import { type PageArtifacts, parsePage } from "@workspace/site-audit";
import { readPageText } from "../helpful-content/page-text";
import { pageSignals } from "../page-signals";
import type { SiteWidePage } from "../site-wide";
import type { ClusterPage } from "./reader";

export const ORIGIN = "https://plumber.example";

const TEMPLATE = (city: string) =>
	[
		`Looking for a reliable plumber in ${city}? Our licensed team handles leaks, clogs and water heaters for ${city} homeowners every day of the week.`,
		`We know ${city} homes and we treat every one like our own, with upfront prices and clean work from start to finish.`,
		"Our plumbers carry the parts for most repairs on the truck, so most jobs are finished on the first visit without a second trip.",
		`Call today to book a visit from the most trusted plumbing company serving ${city} and the surrounding communities.`,
		"Every repair comes with a written warranty on parts and labor, and we never charge extra for nights or weekends.",
	].map((sentence) => `<p>${sentence}</p>`);

const AREAS = "<ul><li>Cary</li><li>Apex</li><li>Holly Springs</li><li>Garner</li><li>Fuquay-Varina</li></ul>";

/** A city page from one template, with optional paragraphs only that page has. */
export function cityPageHtml(city: string, own: readonly string[] = []): string {
	return `<!doctype html><html><head><title>Plumber in ${city}, NC | Acme Plumbing</title></head><body>
<header><nav><a href="/">Home</a><a href="/services">Services</a></nav></header>
<main><h1>Plumber in ${city}, NC</h1>${TEMPLATE(city).join("")}${own.map((text) => `<p>${text}</p>`).join("")}
<h2>Areas We Serve</h2>${AREAS}</main>
<footer>Licensed and insured. Call 919-555-0100.</footer></body></html>`;
}

const VOCABULARY =
	"anode baffle bushing cartridge coupling diverter elbow flange gasket header inlet joist manifold nipple orifice plunger reducer saddle sweat tee union valve washer wye".split(
		" ",
	);

/** A page with its own text throughout, such as a blog post: `seed` picks its words. */
export function ownPageHtml(topic: string, seed: number): string {
	const word = (index: number) => VOCABULARY[(seed * 7 + index * 3) % VOCABULARY.length];
	const paragraphs = Array.from(
		{ length: 8 },
		(_, i) => `<p>${Array.from({ length: 12 }, (_, j) => word(seed * 31 + i * 12 + j * (seed + 2))).join(" ")}.</p>`,
	);
	return `<!doctype html><html><head><title>${topic} | Acme Plumbing</title></head><body><main><h1>${topic}</h1>${paragraphs.join("")}</main></body></html>`;
}

export const cityPath = (city: string) => `/areas/${city.toLowerCase().replace(/\s+/g, "-")}`;

export function artifacts(path: string, body: string): PageArtifacts {
	const url = `${ORIGIN}${path}`;
	return {
		url,
		html: {
			kind: "response",
			requestedUrl: url,
			hops: [],
			url,
			status: 200,
			headers: { "content-type": "text/html; charset=utf-8" },
			body,
			bytes: Buffer.from(body),
		},
		parsed: parsePage(url, body),
	};
}

/** A crawled page as the site-wide checks read it from storage. */
export function crawled(path: string, body: string): SiteWidePage {
	const page = artifacts(path, body);
	const signals = pageSignals(page);
	return {
		url: page.url,
		finalUrl: page.url,
		httpStatus: 200,
		homepage: path === "/",
		inSitemap: true,
		canonicalUrl: signals?.canonicalUrl ?? null,
		indexable: signals?.indexable ?? null,
		links: signals?.links ?? null,
		textHash: signals?.textHash ?? null,
		textSignature: signals?.textSignature ?? null,
		placeTerms: signals?.placeTerms ?? null,
		placeSignature: signals?.placeSignature ?? null,
	};
}

export function clusterPage(path: string, body: string): ClusterPage {
	const { title, text } = readPageText(body);
	return { url: `${ORIGIN}${path}`, title, text };
}
