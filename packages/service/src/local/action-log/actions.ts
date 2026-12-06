import { db } from "@workspace/lib/db/db";
import { prompts } from "@workspace/lib/db/schema";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { type SubjectAction, siteAudits, subjectActions, subjectServiceAreas } from "../schema";
import { siteAuditFixes } from "../site-audit";
import { actionItemKey, actionTitle, type PromptActionItem } from "./keys";
import { promptsCitingPages } from "./site-fix";

export const DEFAULT_RECHECK_AFTER_DAYS = 14;
export const MAX_RECHECK_AFTER_DAYS = 90;
const MAX_NOTE_LENGTH = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;

export class ActionError extends Error {}

export interface MarkDoneInput {
	item: PromptActionItem;
	/** The item's prompts; any that aren't the subject's are dropped. */
	promptIds: readonly string[];
	note?: string | null;
	/** YYYY-MM-DD. */
	doneOn: string;
	recheckAfterDays?: number;
	markedBy: string;
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

function checkDoneOn(doneOn: string, now: Date) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(doneOn) || Number.isNaN(Date.parse(`${doneOn}T00:00:00Z`)))
		throw new ActionError("Enter the date it was done.");
	// A day ahead of UTC, for staff whose local date has already turned over.
	if (doneOn > isoDay(new Date(now.getTime() + DAY_MS))) throw new ActionError("The date it was done can't be ahead.");
}

function checkRecheckAfterDays(days: number) {
	if (!Number.isInteger(days) || days < 1 || days > MAX_RECHECK_AFTER_DAYS)
		throw new ActionError(`Re-check after 1 to ${MAX_RECHECK_AFTER_DAYS} days.`);
}

function cleanNote(note: string | null | undefined): string | null {
	const trimmed = note?.trim() ?? "";
	if (trimmed.length > MAX_NOTE_LENGTH) throw new ActionError(`Keep the note under ${MAX_NOTE_LENGTH} characters.`);
	return trimmed || null;
}

async function subjectPromptIds(subjectId: string, promptIds: readonly string[]): Promise<string[]> {
	if (promptIds.length === 0) return [];
	const rows = await db
		.select({ id: prompts.id })
		.from(prompts)
		.where(and(eq(prompts.brandId, subjectId), inArray(prompts.id, [...new Set(promptIds)])));
	return rows.map(({ id }) => id).sort();
}

/** Logs an item as done; its prompts re-run `recheckAfterDays` after `doneOn`. Runs in the caller's subject scope. */
export async function markActionDone(
	subjectId: string,
	input: MarkDoneInput,
	now = new Date(),
): Promise<SubjectAction> {
	checkDoneOn(input.doneOn, now);
	const recheckAfterDays = input.recheckAfterDays ?? DEFAULT_RECHECK_AFTER_DAYS;
	checkRecheckAfterDays(recheckAfterDays);
	const note = cleanNote(input.note);
	const promptIds = await subjectPromptIds(subjectId, input.promptIds);
	if (promptIds.length === 0) throw new ActionError("None of this item's prompts are tracked any more.");

	const { item } = input;
	if (item.kind === "citation_gap") {
		const [area] = await db
			.select({ id: subjectServiceAreas.id })
			.from(subjectServiceAreas)
			.where(and(eq(subjectServiceAreas.subjectId, subjectId), eq(subjectServiceAreas.id, item.areaId)));
		if (!area) throw new ActionError("That service area no longer exists.");
	}

	const [action] = await db
		.insert(subjectActions)
		.values({
			subjectId,
			kind: item.kind,
			itemKey: actionItemKey(item),
			title: actionTitle(item),
			factKind: item.kind === "fact_mismatch" ? item.factKind : null,
			areaId: item.kind === "citation_gap" ? item.areaId : null,
			promptIds,
			note,
			doneOn: input.doneOn,
			recheckAfterDays,
			markedBy: input.markedBy,
		})
		.returning();
	return action;
}

export interface SiteFixDoneInput {
	/** The complete audit the fix was marked done from, and its check. */
	auditId: string;
	checkId: string;
	note?: string | null;
	/** YYYY-MM-DD. */
	doneOn: string;
	recheckAfterDays?: number;
	markedBy: string;
}

/**
 * Logs an audit's fix as done. `recheckAfterDays` after `doneOn` its pages are audited again, and the
 * prompts whose answers cite them (any page of the site, for a fix to the whole site) run again.
 * Runs in the caller's subject scope.
 */
export async function markSiteFixDone(
	subjectId: string,
	input: SiteFixDoneInput,
	now = new Date(),
): Promise<SubjectAction> {
	checkDoneOn(input.doneOn, now);
	const recheckAfterDays = input.recheckAfterDays ?? DEFAULT_RECHECK_AFTER_DAYS;
	checkRecheckAfterDays(recheckAfterDays);
	const note = cleanNote(input.note);

	const [audit] = await db
		.select({ id: siteAudits.id, website: siteAudits.website })
		.from(siteAudits)
		.where(and(eq(siteAudits.subjectId, subjectId), eq(siteAudits.id, input.auditId), isNull(siteAudits.focus)));
	const fix = audit && (await siteAuditFixes(audit.id))?.find((entry) => entry.checkId === input.checkId);
	if (!audit || !fix) throw new ActionError("That fix is no longer in the audit.");
	// Priority pages first, so they're the ones audited again when there are more than a re-check takes.
	const pages = fix.templates
		.flatMap((template) => template.pages)
		.sort((a, b) => Number(b.priority.length > 0) - Number(a.priority.length > 0));
	const pageUrls = [...new Set(pages.map((page) => page.url))];

	const [action] = await db
		.insert(subjectActions)
		.values({
			subjectId,
			kind: "site_fix",
			itemKey: actionItemKey({ kind: "site_fix", checkId: fix.checkId }),
			title: fix.title,
			auditId: audit.id,
			checkId: fix.checkId,
			pageUrls,
			promptIds: await promptsCitingPages(subjectId, audit.website, pageUrls),
			note,
			doneOn: input.doneOn,
			recheckAfterDays,
			markedBy: input.markedBy,
		})
		.returning();
	return action;
}

export interface ActionChanges {
	note?: string | null;
	doneOn?: string;
	recheckAfterDays?: number;
}

/** The note can always change; the date and delay only until the re-check starts. */
export async function updateAction(
	subjectId: string,
	actionId: string,
	changes: ActionChanges,
	now = new Date(),
): Promise<SubjectAction> {
	const [action] = await db
		.select()
		.from(subjectActions)
		.where(and(eq(subjectActions.subjectId, subjectId), eq(subjectActions.id, actionId)));
	if (!action) throw new ActionError("That action no longer exists.");
	const reschedules =
		(changes.doneOn !== undefined && changes.doneOn !== action.doneOn) ||
		(changes.recheckAfterDays !== undefined && changes.recheckAfterDays !== action.recheckAfterDays);
	if (reschedules && (action.recheckStartedAt || action.recheckAuditId))
		throw new ActionError("Its re-check has started, so its date can't change.");
	if (changes.doneOn !== undefined) checkDoneOn(changes.doneOn, now);
	if (changes.recheckAfterDays !== undefined) checkRecheckAfterDays(changes.recheckAfterDays);

	const [updated] = await db
		.update(subjectActions)
		.set({
			...(changes.note !== undefined ? { note: cleanNote(changes.note) } : {}),
			...(changes.doneOn !== undefined ? { doneOn: changes.doneOn } : {}),
			...(changes.recheckAfterDays !== undefined ? { recheckAfterDays: changes.recheckAfterDays } : {}),
		})
		.where(and(eq(subjectActions.subjectId, subjectId), eq(subjectActions.id, actionId)))
		.returning();
	return updated;
}

/** Only until its re-check starts: after that, it and its re-check are the record of what was done. */
export async function deleteAction(subjectId: string, actionId: string): Promise<void> {
	const [action] = await db
		.select({ recheckStartedAt: subjectActions.recheckStartedAt, recheckAuditId: subjectActions.recheckAuditId })
		.from(subjectActions)
		.where(and(eq(subjectActions.subjectId, subjectId), eq(subjectActions.id, actionId)));
	if (!action) return;
	if (action.recheckStartedAt || action.recheckAuditId)
		throw new ActionError("Its re-check has started, so it stays in the log.");
	await db.delete(subjectActions).where(and(eq(subjectActions.subjectId, subjectId), eq(subjectActions.id, actionId)));
}

export interface DoneItem {
	actionId: string;
	doneOn: string;
}

/** The latest action for each item marked done, by `actionItemKey`. Runs in the caller's subject scope. */
export async function doneItems(subjectId: string): Promise<Record<string, DoneItem>> {
	const rows = await db
		.select({ id: subjectActions.id, itemKey: subjectActions.itemKey, doneOn: subjectActions.doneOn })
		.from(subjectActions)
		.where(eq(subjectActions.subjectId, subjectId))
		.orderBy(desc(subjectActions.doneOn), desc(subjectActions.createdAt));
	const done: Record<string, DoneItem> = {};
	for (const row of rows) done[row.itemKey] ??= { actionId: row.id, doneOn: row.doneOn };
	return done;
}
