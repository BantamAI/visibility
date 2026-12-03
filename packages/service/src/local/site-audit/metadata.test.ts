import { parsePage, type SiteArtifacts } from "@workspace/site-audit";
import { describe, expect, it } from "vitest";
import { splitMetadata } from "./metadata";

const ORIGIN = "https://plumber.example";

function page(path: string, head: string) {
	const url = `${ORIGIN}${path}`;
	const html = `<!doctype html><html${head.includes("LANG") ? ' lang="en"' : ""}><head>${head.replace("LANG", "")}</head><body><main><h1>Drain Cleaning</h1></main></body></html>`;
	return {
		url,
		html: { kind: "skipped", requestedUrl: url, reason: "budget" } as const,
		parsed: parsePage(url, html),
	};
}

function site(pages: ReturnType<typeof page>[]): SiteArtifacts {
	return {
		origin: ORIGIN,
		robotsFetch: { kind: "skipped", requestedUrl: `${ORIGIN}/robots.txt`, reason: "budget" },
		pages,
		sitemap: { fetches: [], entries: [], valid: false },
		llmsLinkProbes: [],
		botProbes: [],
		trust: { about: {}, contact: {}, privacy: {} },
		pricing: {},
	};
}

const core = (title: string, path: string) =>
	`<title>${title}</title><meta name="description" content="Same-day service."><link rel="canonical" href="${ORIGIN}${path}">`;
const social = '<meta property="og:image" content="/a.jpg"><meta property="og:type" content="website">LANG';

describe("splitMetadata", () => {
	it("passes the scored check when only Open Graph tags and lang are missing", () => {
		const [metadata, optional] = splitMetadata(site([page("/", core("Acme Plumbing", "/"))]));
		expect(metadata.status).toBe("pass");
		expect(metadata.id).toBe("metadata");
		expect(optional).toMatchObject({ id: "metadata-social", status: "info", pages: [`${ORIGIN}/`] });
	});

	it("passes both when every field is present", () => {
		const results = splitMetadata(site([page("/", core("Acme Plumbing", "/") + social)]));
		expect(results.map((r) => r.status)).toEqual(["pass", "pass"]);
	});

	it("fails a page with no meta description and names it", () => {
		const bare = page("/drains", `<title>Drains</title><link rel="canonical" href="${ORIGIN}/drains">`);
		const [metadata] = splitMetadata(site([page("/", core("Acme Plumbing", "/")), bare]));
		expect(metadata.status).toBe("fail");
		expect(metadata.pages).toEqual([bare.url]);
		expect(metadata.fix).toBeTruthy();
	});

	it("warns on duplicate titles or a missing canonical", () => {
		const duplicate = splitMetadata(site([page("/", core("Acme", "/")), page("/about", core("Acme", "/about"))]));
		expect(duplicate[0].status).toBe("warn");
		expect(duplicate[0].evidence).toContain("duplicate titles");

		const noCanonical = splitMetadata(
			site([page("/", '<title>Acme</title><meta name="description" content="Same-day service.">')]),
		);
		expect(noCanonical[0].status).toBe("warn");
	});

	it("leaves both unchecked when no page was parsed", () => {
		const results = splitMetadata(site([{ ...page("/", ""), parsed: undefined }] as never));
		expect(results.map((r) => r.status)).toEqual(["not_checked", "not_checked"]);
	});
});
