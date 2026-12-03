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

/** The homepage plus upstream's sample of up to 9 pages, within upstream's request budget. */
export const QUICK_AUDIT_BUDGET = { requests: 75, pages: 10 } as const;

/** Long past the queue's expiry, so an audit still unsettled lost its job. */
export const STALE_AUDIT_MINUTES = 60;

/** How often a running audit looks for a cancel. */
export const CANCEL_POLL_MS = 2000;

export const SITE_AUDIT_LLM_EVENT = "site_audit_llm";
export const SITE_AUDIT_VENDOR_EVENT = "site_audit_vendor";
