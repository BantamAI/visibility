import { describe, expect, it } from "vitest";
import type { PriorityReason } from "../score";
import { FULL_RUBRIC_PAGES, type RubricCandidate, rubricPages } from "./rubric-pages";

const page = (path: string, priority: PriorityReason[] = [], title = "", h1 = ""): RubricCandidate => ({
	url: `https://plumber.example${path}`,
	priority,
	title,
	h1,
});

const paths = (urls: string[]) => urls.map((url) => new URL(url).pathname);

describe("rubricPages", () => {
	const services = [{ name: "Drain Cleaning", jobs: ["water heater replacement"] }];

	it("judges the homepage and two service pages in a quick audit", () => {
		const pages = [
			page("/", ["homepage"]),
			page("/about"),
			page("/services/leak-detection"),
			page("/blog/winter-tips", [], "Winter Tips"),
			page("/drains", [], "Drain Cleaning in Raleigh"),
			page("/heaters", [], "Heaters", "Water Heater Replacement"),
		];

		expect(paths(rubricPages("quick", pages, services))).toEqual(["/", "/drains", "/heaters"]);
	});

	it("puts a page for a service the subject loses on first", () => {
		const pages = [page("/", ["homepage"]), page("/drains", [], "Drain Cleaning"), page("/sewer", ["losing-service"])];

		expect(paths(rubricPages("quick", pages, services))).toEqual(["/", "/sewer", "/drains"]);
	});

	it("falls back to pages under /services/, and judges only the homepage when there are none", () => {
		expect(paths(rubricPages("quick", [page("/", ["homepage"]), page("/services/repipes")], []))).toEqual([
			"/",
			"/services/repipes",
		]);
		expect(paths(rubricPages("quick", [page("/", ["homepage"]), page("/services"), page("/about")], []))).toEqual([
			"/",
		]);
	});

	it("judges the homepage and the pages with the most priority reasons in a full audit", () => {
		const pages = [
			page("/", ["homepage"]),
			page("/plain"),
			page("/cited", ["cited"]),
			page("/both", ["cited", "search-console"]),
			...Array.from({ length: 30 }, (_, i) => page(`/top-${i}`, ["search-console"])),
		];

		const chosen = paths(rubricPages("full", pages, services));

		expect(chosen.slice(0, 3)).toEqual(["/", "/both", "/cited"]);
		expect(chosen).toHaveLength(FULL_RUBRIC_PAGES);
		expect(chosen).not.toContain("/plain");
	});
});
