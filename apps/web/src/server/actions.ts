import { createServerFn } from "@tanstack/react-start";
import {
	actionLog,
	deleteAction,
	doneItems,
	MAX_RECHECK_AFTER_DAYS,
	markActionDone,
	markSiteFixDone,
	updateAction,
} from "@workspace/service/local/action-log";
import { FACT_KINDS } from "@workspace/service/local/fact-accuracy";
import { withSubject } from "@workspace/service/local/tenancy";
import { z } from "zod";
import { requireBrandSession } from "@/lib/auth/helpers";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const recheckAfterDays = z.number().int().min(1).max(MAX_RECHECK_AFTER_DAYS);

const item = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("opportunity"), category: z.string().min(1), title: z.string().min(1).max(500) }),
	z.object({ kind: z.literal("citation_gap"), areaId: z.string().uuid(), domain: z.string().min(1).max(253) }),
	z.object({ kind: z.literal("fact_mismatch"), factKind: z.enum(FACT_KINDS), claimed: z.string().min(1).max(500) }),
]);

export const getActionLogFn = createServerFn({ method: "GET" })
	.validator(z.object({ brandId: z.string() }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		return withSubject(data.brandId, () => actionLog(data.brandId));
	});

export const getDoneItemsFn = createServerFn({ method: "GET" })
	.validator(z.object({ brandId: z.string() }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		return withSubject(data.brandId, () => doneItems(data.brandId));
	});

export const markActionDoneFn = createServerFn({ method: "POST" })
	.validator(
		z.object({
			brandId: z.string(),
			item,
			promptIds: z.array(z.string().uuid()).min(1).max(200),
			note: z.string().max(2000).nullable(),
			doneOn: day,
			recheckAfterDays,
		}),
	)
	.handler(async ({ data: { brandId, ...input } }) => {
		const session = await requireBrandSession(brandId);
		await withSubject(brandId, () => markActionDone(brandId, { ...input, markedBy: session.user.email }));
	});

export const markSiteFixDoneFn = createServerFn({ method: "POST" })
	.validator(
		z.object({
			brandId: z.string(),
			auditId: z.string().uuid(),
			checkId: z.string().min(1).max(100),
			note: z.string().max(2000).nullable(),
			doneOn: day,
			recheckAfterDays,
		}),
	)
	.handler(async ({ data: { brandId, ...input } }) => {
		const session = await requireBrandSession(brandId);
		await withSubject(brandId, () => markSiteFixDone(brandId, { ...input, markedBy: session.user.email }));
	});

export const updateActionFn = createServerFn({ method: "POST" })
	.validator(
		z.object({
			brandId: z.string(),
			actionId: z.string().uuid(),
			note: z.string().max(2000).nullable().optional(),
			doneOn: day.optional(),
			recheckAfterDays: recheckAfterDays.optional(),
		}),
	)
	.handler(async ({ data: { brandId, actionId, ...changes } }) => {
		await requireBrandSession(brandId);
		await withSubject(brandId, () => updateAction(brandId, actionId, changes));
	});

export const deleteActionFn = createServerFn({ method: "POST" })
	.validator(z.object({ brandId: z.string(), actionId: z.string().uuid() }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		await withSubject(data.brandId, () => deleteAction(data.brandId, data.actionId));
	});
