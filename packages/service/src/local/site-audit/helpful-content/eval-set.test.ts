import { describe, expect, it } from "vitest";
import {
	type EvalPage,
	MIN_LABELLED_PAGES,
	PAGE_KINDS,
	type PageKind,
	type PageLabel,
	reviewEvalSet,
} from "./eval-set";
import { RUBRIC_GROUP_IDS, type RubricLabel } from "./rubric";

function page(id: string, kind: PageKind, label: RubricLabel = "pass"): EvalPage {
	return {
		id,
		kind,
		trade: "hvac",
		capturedAt: "2026-12-03",
		label: {
			labeller: "tester",
			labelledAt: "2026-12-04",
			note: "Looked at it.",
			groups: Object.fromEntries(RUBRIC_GROUP_IDS.map((group) => [group, { label, note: "why" }])),
		},
	};
}

function relabel(pages: EvalPage[], index: number, change: (label: PageLabel) => PageLabel): string {
	const target = pages[index];
	if (!target?.label) throw new Error("expected a labelled page");
	pages[index] = { ...target, label: change(target.label) };
	return target.id;
}

/** Ten of each kind, half pass and half fail. */
function fullSet(): EvalPage[] {
	return PAGE_KINDS.flatMap((kind) =>
		Array.from({ length: 10 }, (_, i) => page(`${kind}-${i}`, kind, i % 2 ? "fail" : "pass")),
	);
}

describe("reviewEvalSet", () => {
	it("accepts a complete, balanced set", () => {
		const review = reviewEvalSet({ pages: fullSet() });

		expect(review).toEqual({ errors: [], warnings: [], labelled: 40 });
	});

	it("needs enough labelled pages, and enough of each kind", () => {
		const pages = fullSet().filter((p) => p.kind !== "blog" || Number(p.id.split("-")[1]) < 3);

		const review = reviewEvalSet({ pages });

		expect(review.errors).toContain(`Labelled pages: 33; the set needs at least ${MIN_LABELLED_PAGES}`);
		expect(review.errors).toContain("Labelled blog pages: 3; each kind needs 8");
	});

	it("doesn't count pages waiting for a label", () => {
		const pages = fullSet().map((p, i) => (i === 0 ? { ...p, label: null } : p));

		expect(reviewEvalSet({ pages }).labelled).toBe(39);
	});

	it("requires a page note and a reason for every warn or fail", () => {
		const pages = fullSet();
		const first = relabel(pages, 0, (label) => ({ ...label, note: " " }));
		const second = relabel(pages, 1, (label) => ({
			...label,
			groups: { ...label.groups, expertise: { label: "warn", note: "" } },
		}));

		const review = reviewEvalSet({ pages });

		expect(review.errors).toEqual([`${first} has no page note`, `${second} expertise is warn with no note saying why`]);
	});

	it("requires a label for every rubric group", () => {
		const pages = fullSet();
		const id = relabel(pages, 0, ({ groups: { organization: _, ...groups }, ...label }) => ({ ...label, groups }));

		expect(reviewEvalSet({ pages }).errors).toEqual([`${id} has no organization label`]);
	});

	it("warns when a check has too few failures to catch a judge that passes everything", () => {
		const pages = PAGE_KINDS.flatMap((kind) => Array.from({ length: 10 }, (_, i) => page(`${kind}-${i}`, kind)));

		const review = reviewEvalSet({ pages });

		expect(review.errors).toEqual([]);
		expect(review.warnings).toHaveLength(2);
		expect(review.warnings[0]).toMatch(/^helpful-content has 160 pass and 0 fail labels/);
	});

	it("rejects a page listed twice", () => {
		const pages = fullSet();
		pages.push(page("home-0", "home"));

		expect(reviewEvalSet({ pages }).errors).toContain("home-0 appears more than once");
	});
});
