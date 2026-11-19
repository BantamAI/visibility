import { createServerFn } from "@tanstack/react-start";
import { db } from "@workspace/lib/db/db";
import {
	factAccuracy,
	getEnteredFacts,
	OPERATING_STATUSES,
	saveEnteredFacts,
	WEEKDAYS,
} from "@workspace/service/local/fact-accuracy";
import { businessContacts, subjectServices } from "@workspace/service/local/schema";
import { withSubject } from "@workspace/service/local/tenancy";
import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { requireBrandSession } from "@/lib/auth/helpers";
import { lookbackSchema } from "@/lib/lookback";
import { localAvailableTags, localPromptIds, localReportWindow, subjectAreas } from "@/server/local-scope";

export const getFactAccuracyFn = createServerFn({ method: "GET" })
	.validator(
		z.object({
			brandId: z.string(),
			lookback: lookbackSchema.default("1m"),
			model: z.string().optional(),
			tags: z.string().optional(),
		}),
	)
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		const [window, promptIds, availableTags] = await Promise.all([
			localReportWindow(data.brandId, data.lookback),
			localPromptIds(data.brandId, data.tags),
			localAvailableTags(data.brandId),
		]);
		return withSubject(data.brandId, async () => {
			const [report, areas] = await Promise.all([
				factAccuracy(data.brandId, { ...window, model: data.model, promptIds }),
				subjectAreas(data.brandId),
			]);
			return { report, availableTags, hasAreas: areas.length > 0 };
		});
	});

export const getBusinessFactsFn = createServerFn({ method: "GET" })
	.validator(z.object({ brandId: z.string() }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		return withSubject(data.brandId, async () => {
			const [facts, [contact], services, areas] = await Promise.all([
				getEnteredFacts(data.brandId),
				db
					.select({ phone: businessContacts.phone })
					.from(businessContacts)
					.where(and(eq(businessContacts.subjectId, data.brandId), isNull(businessContacts.competitorName)))
					.limit(1),
				db
					.select({ name: subjectServices.name, jobs: subjectServices.jobs })
					.from(subjectServices)
					.where(eq(subjectServices.subjectId, data.brandId))
					.orderBy(asc(subjectServices.name)),
				subjectAreas(data.brandId),
			]);
			return {
				facts: { ...facts, updatedAt: facts.updatedAt?.toISOString() ?? null },
				phone: contact?.phone ?? null,
				services: services.flatMap(({ name, jobs }) => [name, ...jobs]),
				areas: areas.map(({ name }) => name),
			};
		});
	});

const interval = z.object({ opens: z.string(), closes: z.string() });

export const saveBusinessFactsFn = createServerFn({ method: "POST" })
	.validator(
		z.object({
			brandId: z.string(),
			hours: z.record(z.enum(WEEKDAYS), z.array(interval).max(4)).nullable(),
			emergency24h: z.boolean().nullable(),
			otherPhones: z.array(z.string()).max(20),
			licensed: z.boolean().nullable(),
			licenseNumbers: z.array(z.string()).max(20),
			insured: z.boolean().nullable(),
			status: z.enum(OPERATING_STATUSES).nullable(),
			otherServices: z.array(z.string()).max(100),
			servicesNotOffered: z.array(z.string()).max(100),
			prices: z.array(z.object({ service: z.string(), low: z.number(), high: z.number().nullable() })).max(50),
		}),
	)
	.handler(async ({ data: { brandId, ...facts } }) => {
		const session = await requireBrandSession(brandId);
		await withSubject(brandId, () => saveEnteredFacts(brandId, { ...facts, updatedBy: session.user.email }));
	});
