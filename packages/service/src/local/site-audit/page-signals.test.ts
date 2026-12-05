import { type PageArtifacts, parsePage } from "@workspace/site-audit";
import { describe, expect, it } from "vitest";
import { pageSignals, similarity } from "./page-signals";

const ORIGIN = "https://plumber.example";

function fetched(path: string, body: string, headers: Record<string, string> = {}): PageArtifacts {
	const url = `${ORIGIN}${path}`;
	const html = !headers["content-type"] || headers["content-type"].includes("html");
	return {
		url,
		html: {
			kind: "response",
			requestedUrl: url,
			hops: [],
			url,
			status: 200,
			headers: { "content-type": "text/html; charset=utf-8", ...headers },
			body,
			bytes: Buffer.from(body),
		},
		parsed: html ? parsePage(url, body) : undefined,
	};
}

const ARTICLE = Array.from(
	{ length: 12 },
	(_, i) => `Step ${i + 1} of clearing a blocked drain takes a camera inspection and a hydro jet for roots.`,
).join(" ");

const servicePage = (city: string, nav = "", extra = "") => `<!doctype html><html><head><title>Drains in ${city}</title>
<link rel="canonical" href="${ORIGIN}/areas/${city.toLowerCase()}"></head><body>
<header><nav>${nav}<a href="/">Home</a><a href="/services">Services</a></nav></header>
<main><article class="service post-1234"><h1>Drain cleaning in ${city}</h1>
<section class="intro"><p>${ARTICLE}</p></section>
<section class="faq"><h2>Questions</h2><ul><li>How long?</li><li>How much?</li></ul></section>
${extra}<a href="/contact?utm_source=page">Book now</a><a href="#top">Top</a><a href="https://yelp.example/">Reviews</a></article></main>
<footer>Licensed and insured. Call 919-555-0100.</footer></body></html>`;

const blogPage = `<!doctype html><html><head><title>Blog</title></head><body><main>
<div class="post-header"><span class="date">Nov 3</span><h1>Frozen pipes</h1></div>
<div class="post-body"><blockquote>Tips</blockquote><table><tr><td>${ARTICLE}</td></tr></table></div>
<div class="share"><button>Share</button><button>Print</button></div></main></body></html>`;

describe("pageSignals", () => {
	it("reads the canonical, the same-site links and whether the page may be indexed", () => {
		const signals = pageSignals(fetched("/areas/cary", servicePage("Cary"), { "x-robots-tag": "googlebot: noindex" }));

		expect(signals?.canonicalUrl).toBe(`${ORIGIN}/areas/cary`);
		expect(signals?.indexable).toBe(false);
		expect(signals?.links.sort()).toEqual([`${ORIGIN}/`, `${ORIGIN}/contact`, `${ORIGIN}/services`]);
		expect(pageSignals(fetched("/areas/cary", servicePage("Cary")))?.indexable).toBe(true);
	});

	it("fingerprints the main text alone, so pages that differ only in navigation and footer match exactly", () => {
		const one = pageSignals(fetched("/a", servicePage("Cary")));
		const two = pageSignals(fetched("/b", servicePage("Cary", '<a href="/blog">Blog</a>')));
		const other = pageSignals(fetched("/c", servicePage("Apex")));

		expect(one?.textHash).toBe(two?.textHash);
		expect(other?.textHash).not.toBe(one?.textHash);
		expect(similarity(one?.textSignature ?? [], other?.textSignature ?? [])).toBeGreaterThan(0.9);
	});

	it("tells pages built from one template from pages built from another", () => {
		const cary = pageSignals(fetched("/a", servicePage("Cary")));
		const apex = pageSignals(fetched("/b", servicePage("Apex", "", "<p>We also serve Holly Springs.</p>")));
		const blog = pageSignals(fetched("/blog/frozen-pipes", blogPage));

		expect(similarity(cary?.layoutSignature ?? [], apex?.layoutSignature ?? [])).toBeGreaterThanOrEqual(0.8);
		expect(similarity(cary?.layoutSignature ?? [], blog?.layoutSignature ?? [])).toBeLessThan(0.5);
	});

	it("leaves a page too thin to compare without a text fingerprint", () => {
		const thin = pageSignals(
			fetched("/thanks", "<html><body><main><h1>Thanks!</h1><p>We'll call you soon.</p></main></body></html>"),
		);
		expect(thin).toMatchObject({ textHash: null, textSignature: null });
	});

	it("has no signals for a page that didn't answer with HTML", () => {
		const page = fetched("/prices", "service,price", { "content-type": "text/csv" });
		expect(pageSignals(page)).toBeNull();
		expect(
			pageSignals({
				url: `${ORIGIN}/x`,
				html: { kind: "error", requestedUrl: `${ORIGIN}/x`, message: "timeout", blocked: false },
			} as PageArtifacts),
		).toBeNull();
	});
});
