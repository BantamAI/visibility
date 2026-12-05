export const RUN_SITE_AUDIT_QUEUE = "run-site-audit";

export interface RunSiteAuditData {
	brandId: string;
	auditId: string;
}

/** An audit that fails part-way is started again by staff, not retried: a retry would fetch the site twice. */
export const RUN_SITE_AUDIT_QUEUE_OPTIONS = {
	retryLimit: 0,
	expireInSeconds: 15 * 60,
} as const;

/**
 * Upstream's request budget; at most 15 pages, of which up to 5 are pages engines cite. Requests
 * stop after `fetchSeconds`, which leaves the judge time to finish within the 3-minute target even
 * when robots.txt asks for a long crawl delay.
 */
export const QUICK_AUDIT_BUDGET = { requests: 75, pages: 15, fetchSeconds: 120 } as const;

/** Long past the queue's expiry, so an audit still unsettled lost its job. */
export const STALE_AUDIT_MINUTES = 60;

/** How often a running audit looks for a cancel. */
export const CANCEL_POLL_MS = 2000;

export const SITE_AUDIT_LLM_EVENT = "site_audit_llm";
export const SITE_AUDIT_VENDOR_EVENT = "site_audit_vendor";
