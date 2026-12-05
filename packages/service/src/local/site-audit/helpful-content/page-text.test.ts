import { describe, expect, it } from "vitest";
import { MAX_PAGE_TEXT, readPageText } from "./page-text";

const html = (body: string) =>
	`<!doctype html><html><head><title> Drain Cleaning | Example Plumbing </title><style>p{}</style></head><body>${body}</body></html>`;

describe("readPageText", () => {
	it("keeps the title and the visible text in reading order, marking headings, list items and table rows", () => {
		const page = readPageText(
			html(`
				<h1>Drain Cleaning</h1>
				<p>We clear <a href="/x">kitchen</a> and <strong>bath</strong> drains.</p>
				<h2>Prices</h2>
				<ul><li>Snaking: $150</li><li>Jetting: $400</li></ul>
				<table><tr><th>Job</th><th>Time</th></tr><tr><td>Snake</td><td>1 hour</td></tr></table>
				<img src="a.jpg" alt="Our van"><img src="b.jpg">
			`),
		);

		expect(page.title).toBe("Drain Cleaning | Example Plumbing");
		expect(page.text).toBe(
			[
				"# Drain Cleaning",
				"We clear kitchen and bath drains.",
				"## Prices",
				"- Snaking: $150",
				"- Jetting: $400",
				"| Job | Time |",
				"| Snake | 1 hour |",
				"[Image: Our van]",
			].join("\n"),
		);
		expect(page.truncated).toBe(false);
	});

	it("leaves out scripts, styles and hidden elements", () => {
		const page = readPageText(
			html(`<p>Shown</p><script>alert(1)</script><div hidden>Hidden</div><p style="display: none">Gone</p>`),
		);

		expect(page.text).toBe("Shown");
	});

	it("folds navigation to a short line but keeps a footer's licence number", () => {
		const links = Array.from({ length: 80 }, (_, i) => `<li><a href="/${i}">Service area ${i}</a></li>`).join("");
		const page = readPageText(
			html(
				`<nav><ul>${links}</ul></nav><p>Body</p><footer><ul>${links}</ul><p>Contractor registration RCE-12345</p></footer>`,
			),
		);
		const [nav, body, footer] = page.text.split("\n");

		expect(nav).toMatch(/^\[Navigation: Service area 0 · Service area 1 · .*…\]$/);
		expect(nav?.length).toBeLessThan(320);
		expect(body).toBe("Body");
		expect(footer).toContain("RCE-12345");
	});

	it("cuts very long pages and says so", () => {
		const page = readPageText(html(`<p>${"word ".repeat(MAX_PAGE_TEXT)}</p>`));

		expect(page.text.length).toBe(MAX_PAGE_TEXT);
		expect(page.truncated).toBe(true);
	});
});
