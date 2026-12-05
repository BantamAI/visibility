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
	const labelled = set.pages.flatMap((page) => (page.label ? [{ ...page, label: page.label }] : []));
	return {
		errors: [
			...duplicateErrors(set.pages),
			...labelled.flatMap((page) => labelErrors(page.id, page.label)),
			...coverageErrors(labelled),
		],
		warnings: balanceWarnings(labelled.map((page) => page.label)),
		labelled: labelled.length,
	};
}

function duplicateErrors(pages: EvalPage[]): string[] {
	const seen = new Set<string>();
	return pages.flatMap((page) => {
		const repeated = seen.has(page.id);
		seen.add(page.id);
		return repeated ? [`${page.id} appears more than once`] : [];
	});
}

function labelErrors(id: string, label: PageLabel): string[] {
	const errors = label.note.trim() ? [] : [`${id} has no page note`];
	for (const group of RUBRIC_GROUPS) {
		const groupLabel = label.groups[group.id];
		if (!groupLabel) errors.push(`${id} has no ${group.id} label`);
		else if (groupLabel.label !== "pass" && !groupLabel.note.trim())
			errors.push(`${id} ${group.id} is ${groupLabel.label} with no note saying why`);
	}
	return errors;
}

function coverageErrors(labelled: EvalPage[]): string[] {
	const errors =
		labelled.length < MIN_LABELLED_PAGES
			? [`Labelled pages: ${labelled.length}; the set needs at least ${MIN_LABELLED_PAGES}`]
			: [];
	for (const kind of PAGE_KINDS) {
		const count = labelled.filter((page) => page.kind === kind).length;
		if (count < MIN_PAGES_PER_KIND)
			errors.push(`Labelled ${kind} pages: ${count}; each kind needs ${MIN_PAGES_PER_KIND}`);
	}
	return errors;
}

function balanceWarnings(labels: PageLabel[]): string[] {
	return [...new Set(RUBRIC_GROUPS.map((group) => group.check))].flatMap((check) => {
		const own = labels.flatMap((label) => groupsFor(check).map((group) => label.groups[group.id]?.label));
		const passes = own.filter((label) => label === "pass").length;
		const fails = own.filter((label) => label === "fail").length;
		return passes < MIN_LABELS_PER_SIDE || fails < MIN_LABELS_PER_SIDE
			? [
					`${check} has ${passes} pass and ${fails} fail labels; with fewer than ${MIN_LABELS_PER_SIDE} of either, agreement says little`,
				]
			: [];
	});
}

export function groupsFor(check: RubricGroup["check"]): RubricGroup[] {
	return RUBRIC_GROUPS.filter((group) => group.check === check);
}
