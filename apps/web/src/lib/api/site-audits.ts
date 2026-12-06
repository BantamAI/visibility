/** What `/api/v1` and MCP share about reading and starting site audits. */
import { AuditInProgressError, NoWebsiteError } from "@workspace/service/local/site-audit";
import type { CompletedAuditRead, cancelSiteAuditById } from "@/server/site-audit-core";
import { ApiError } from "./handler";

export function auditNotFound(auditId: string): ApiError {
	return new ApiError(404, "Not Found", `Site audit with ID '${auditId}' not found`);
}

/** The two reasons a subject can't start an audit right now; anything else is unexpected. */
export function startRefusal(err: unknown): ApiError | undefined {
	if (err instanceof AuditInProgressError || err instanceof NoWebsiteError) {
		return new ApiError(409, "Conflict", err.message);
	}
	return undefined;
}

/** Results exist only once an audit completes, so an earlier read is a conflict to retry, not an empty list. */
export function requireCompleted<T>(read: CompletedAuditRead<T>, auditId: string): T {
	if (!read.found) throw auditNotFound(auditId);
	if (read.data === null) {
		throw new ApiError(
			409,
			"Conflict",
			`Site audit '${auditId}' is ${read.status}; results are available once it is complete`,
		);
	}
	return read.data;
}

/** Cancelling an audit that has already settled is a conflict, so a caller can tell it changed nothing. */
export function requireCancelled(result: Awaited<ReturnType<typeof cancelSiteAuditById>>, auditId: string) {
	if (!result.found) throw auditNotFound(auditId);
	if (!result.cancelled) {
		throw new ApiError(409, "Conflict", `Site audit '${auditId}' is already ${result.audit.status}`);
	}
	return result.audit;
}

export function pagination(page: number, limit: number, total: number) {
	return { page, limit, total, totalPages: Math.ceil(total / limit) };
}
