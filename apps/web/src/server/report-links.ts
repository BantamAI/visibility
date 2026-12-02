import { createServerFn } from "@tanstack/react-start";
import {
	createReportLink,
	findReportLink,
	isReportToken,
	listReportLinks,
	localReport,
	MAX_REPORT_LOOKBACK_DAYS,
	MIN_REPORT_LOOKBACK_DAYS,
	recordReportView,
	revokeReportLink,
} from "@workspace/service/local/report-pages";
import { withAgency, withSubject } from "@workspace/service/local/tenancy";
import { z } from "zod";
import { requireBrandSession } from "@/lib/auth/helpers";

const kind = z.enum(["client", "prospect"]);
const lookbackDays = z.number().int().min(MIN_REPORT_LOOKBACK_DAYS).max(MAX_REPORT_LOOKBACK_DAYS);

export const getReportLinksFn = createServerFn({ method: "GET" })
	.validator(z.object({ brandId: z.string() }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		return withSubject(data.brandId, () => listReportLinks(data.brandId));
	});

export const createReportLinkFn = createServerFn({ method: "POST" })
	.validator(z.object({ brandId: z.string(), kind, label: z.string().max(200), lookbackDays }))
	.handler(async ({ data: { brandId, ...input } }) => {
		const session = await requireBrandSession(brandId);
		return withSubject(brandId, () => createReportLink(brandId, { ...input, createdBy: session.user.email }));
	});

export const revokeReportLinkFn = createServerFn({ method: "POST" })
	.validator(z.object({ brandId: z.string(), linkId: z.string().uuid() }))
	.handler(async ({ data }) => {
		const session = await requireBrandSession(data.brandId);
		await withSubject(data.brandId, () => revokeReportLink(data.brandId, data.linkId, session.user.email));
	});

/** What a link of this kind and period would show today, without making one. */
export const previewReportFn = createServerFn({ method: "GET" })
	.validator(z.object({ brandId: z.string(), kind, lookbackDays }))
	.handler(async ({ data }) => {
		await requireBrandSession(data.brandId);
		return withSubject(data.brandId, () =>
			localReport(data.brandId, { kind: data.kind, lookbackDays: data.lookbackDays }),
		);
	});

/**
 * The report a public link opens, for anyone holding its token; null once it's revoked. The token
 * is looked up with audited agency access, and everything after runs in its subject's scope.
 */
export const getSharedReportFn = createServerFn({ method: "GET" })
	.validator(z.object({ token: z.string().max(100) }))
	.handler(async ({ data }) => {
		if (!isReportToken(data.token)) return null;
		const link = await withAgency({ actor: "report link", reason: "open a shared report" }, () =>
			findReportLink(data.token),
		);
		if (!link) return null;
		return withSubject(link.subjectId, async () => {
			const report = await localReport(link.subjectId, { kind: link.kind, lookbackDays: link.lookbackDays });
			if (report) await recordReportView(link.subjectId, link.id);
			return report;
		});
	});
