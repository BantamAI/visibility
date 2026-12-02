import { createHash, randomBytes } from "node:crypto";
import { db } from "@workspace/lib/db/db";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { type ReportLinkKind, reportLinks } from "../schema";

export const DEFAULT_REPORT_LOOKBACK_DAYS = 30;
export const MIN_REPORT_LOOKBACK_DAYS = 7;
export const MAX_REPORT_LOOKBACK_DAYS = 365;

const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export class ReportLinkError extends Error {
	override name = "ReportLinkError";
}

export const hashReportToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Whether `token` could be one this module made, so junk is turned away before any lookup. */
export const isReportToken = (token: string) => TOKEN_PATTERN.test(token);

export interface ReportLinkSummary {
	id: string;
	kind: ReportLinkKind;
	label: string;
	lookbackDays: number;
	createdBy: string;
	createdAt: Date;
	revokedAt: Date | null;
	revokedBy: string | null;
	views: number;
	lastViewedAt: Date | null;
}

const summaryColumns = {
	id: reportLinks.id,
	kind: reportLinks.kind,
	label: reportLinks.label,
	lookbackDays: reportLinks.lookbackDays,
	createdBy: reportLinks.createdBy,
	createdAt: reportLinks.createdAt,
	revokedAt: reportLinks.revokedAt,
	revokedBy: reportLinks.revokedBy,
	views: reportLinks.views,
	lastViewedAt: reportLinks.lastViewedAt,
};

export interface NewReportLink {
	kind: ReportLinkKind;
	label: string;
	lookbackDays: number;
	createdBy: string;
}

/** Makes a link and returns its token, which isn't kept and can't be shown again. Runs in the subject's scope. */
export async function createReportLink(
	subjectId: string,
	input: NewReportLink,
): Promise<{ link: ReportLinkSummary; token: string }> {
	const label = input.label.trim();
	if (!label) throw new ReportLinkError("A link needs a label.");
	if (
		!Number.isInteger(input.lookbackDays) ||
		input.lookbackDays < MIN_REPORT_LOOKBACK_DAYS ||
		input.lookbackDays > MAX_REPORT_LOOKBACK_DAYS
	)
		throw new ReportLinkError(
			`A report covers ${MIN_REPORT_LOOKBACK_DAYS} to ${MAX_REPORT_LOOKBACK_DAYS} days, not ${input.lookbackDays}.`,
		);
	const token = randomBytes(TOKEN_BYTES).toString("base64url");
	const [link] = await db
		.insert(reportLinks)
		.values({
			subjectId,
			kind: input.kind,
			tokenHash: hashReportToken(token),
			label,
			lookbackDays: input.lookbackDays,
			createdBy: input.createdBy,
		})
		.returning(summaryColumns);
	return { link, token };
}

/** Every link made for the subject, newest first. Runs in the subject's scope. */
export async function listReportLinks(subjectId: string): Promise<ReportLinkSummary[]> {
	return db
		.select(summaryColumns)
		.from(reportLinks)
		.where(eq(reportLinks.subjectId, subjectId))
		.orderBy(desc(reportLinks.createdAt));
}

/** Stops a link working. False when it was already revoked or isn't the subject's. Runs in the subject's scope. */
export async function revokeReportLink(subjectId: string, linkId: string, revokedBy: string): Promise<boolean> {
	const revoked = await db
		.update(reportLinks)
		.set({ revokedAt: new Date(), revokedBy })
		.where(and(eq(reportLinks.subjectId, subjectId), eq(reportLinks.id, linkId), isNull(reportLinks.revokedAt)))
		.returning({ id: reportLinks.id });
	return revoked.length > 0;
}

export interface OpenReportLink {
	id: string;
	subjectId: string;
	kind: ReportLinkKind;
	lookbackDays: number;
}

/**
 * The live link a token opens, or null. Needs agency access: the token is all a viewer brings, so
 * whose report it is isn't known until it's found.
 */
export async function findReportLink(token: string): Promise<OpenReportLink | null> {
	if (!isReportToken(token)) return null;
	const [link] = await db
		.select({
			id: reportLinks.id,
			subjectId: reportLinks.subjectId,
			kind: reportLinks.kind,
			lookbackDays: reportLinks.lookbackDays,
		})
		.from(reportLinks)
		.where(and(eq(reportLinks.tokenHash, hashReportToken(token)), isNull(reportLinks.revokedAt)));
	return link ?? null;
}

/** Counts a view of the link. Runs in the subject's scope. */
export async function recordReportView(subjectId: string, linkId: string, at = new Date()): Promise<void> {
	await db
		.update(reportLinks)
		.set({ views: sql`${reportLinks.views} + 1`, lastViewedAt: at })
		.where(and(eq(reportLinks.subjectId, subjectId), eq(reportLinks.id, linkId)));
}
