import { z } from "zod";
import { RUBRIC_GROUP_IDS, RUBRIC_GROUPS, RUBRIC_LABELS, type RubricGroup } from "./rubric";

export const PAGE_KINDS = ["home", "service", "city", "blog"] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

export const MIN_LABELLED_PAGES = 40;
export const MIN_PAGES_PER_KIND = 8;
/** Below this many pass or fail labels for a check, the set can't tell a judge that always says one thing from a good one. */
export const MIN_LABELS_PER_SIDE = 5;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const groupLabelSchema = z.object({ label: z.enum(RUBRIC_LABELS), note: z.string() });

const pageLabelSchema = z.object({
	labeller: z.string().min(1),
	labelledAt: day,
	note: z.string(),
	groups: z.partialRecord(z.enum(RUBRIC_GROUP_IDS), groupLabelSchema),
});

const evalPageSchema = z.object({
	id: z.string().regex(/^[a-z0-9-]+$/),
	kind: z.enum(PAGE_KINDS),
	trade: z.string().min(1),
	capturedAt: day,
	label: pageLabelSchema.nullable(),
});

export const evalSetSchema = z.object({ pages: z.array(evalPageSchema) });

export type PageLabel = z.infer<typeof pageLabelSchema>;
export type EvalPage = z.infer<typeof evalPageSchema>;
export type EvalSet = z.infer<typeof evalSetSchema>;

export interface EvalSetReview {
	/** Problems that make agreement numbers meaningless; the runner refuses to report while any remain. */
	errors: string[];
	warnings: string[];
	labelled: number;
}

export function reviewEvalSet(set: EvalSet): EvalSetReview {
	const errors: string[] = [];
	const warnings: string[] = [];

	const seen = new Set<string>();
	for (const page of set.pages) {
		if (seen.has(page.id)) errors.push(`${page.id} appears more than once`);
		seen.add(page.id);
	}

	const labelled = set.pages.filter((page) => page.label);
	for (const page of labelled) {
		const label = page.label as PageLabel;
		if (!label.note.trim()) errors.push(`${page.id} has no page note`);
		for (const group of RUBRIC_GROUPS) {
			const groupLabel = label.groups[group.id];
			if (!groupLabel) errors.push(`${page.id} has no ${group.id} label`);
			else if (groupLabel.label !== "pass" && !groupLabel.note.trim())
				errors.push(`${page.id} ${group.id} is ${groupLabel.label} with no note saying why`);
		}
	}

	if (labelled.length < MIN_LABELLED_PAGES)
		errors.push(`${labelled.length} pages are labelled; the set needs at least ${MIN_LABELLED_PAGES}`);
	for (const kind of PAGE_KINDS) {
		const count = labelled.filter((page) => page.kind === kind).length;
		if (count < MIN_PAGES_PER_KIND) errors.push(`${count} ${kind} pages are labelled; each kind needs ${MIN_PAGES_PER_KIND}`);
	}

	for (const check of new Set(RUBRIC_GROUPS.map((group) => group.check))) {
		const labels = labelled.flatMap((page) =>
			groupsFor(check).map((group) => (page.label as PageLabel).groups[group.id]?.label),
		);
		const passes = labels.filter((label) => label === "pass").length;
		const fails = labels.filter((label) => label === "fail").length;
		if (passes < MIN_LABELS_PER_SIDE || fails < MIN_LABELS_PER_SIDE)
			warnings.push(
				`${check} has ${passes} pass and ${fails} fail labels; with fewer than ${MIN_LABELS_PER_SIDE} of either, agreement says little`,
			);
	}

	return { errors, warnings, labelled: labelled.length };
}

export function groupsFor(check: RubricGroup["check"]): RubricGroup[] {
	return RUBRIC_GROUPS.filter((group) => group.check === check);
}
