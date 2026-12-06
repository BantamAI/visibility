export const RUN_SITE_AUDIT_QUEUE = "run-site-audit";
export const START_SCHEDULED_AUDITS_QUEUE = "start-scheduled-site-audits";

/** Days between monthly full audits, counted from the last full audit of either trigger. */
export const FULL_AUDIT_INTERVAL_DAYS = 30;

/** How long a monthly audit that failed or was cancelled waits before it's tried again. */
export const SCHEDULED_AUDIT_RETRY_HOURS = 24;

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

/** Long past a job's expiry, so an audit no job has touched for this long lost its job. */
export const STALE_AUDIT_MINUTES = 60;

/** How often a running audit looks for a cancel. */
export const CANCEL_POLL_MS = 2000;

export const SITE_AUDIT_LLM_EVENT = "site_audit_llm";
export const SITE_AUDIT_VENDOR_EVENT = "site_audit_vendor";

/** A full audit budgets three requests a page, as upstream's quick budget does for its sample. */
export const FULL_AUDIT_REQUESTS_PER_PAGE = 3;

/** The full flow's LLM cost target, which a monthly audit is budgeted at until one costs more. */
export const FULL_AUDIT_COST_ESTIMATE_USD = 3;

/** Pages a full audit crawls when the subject sets no limit, and the range staff may set. */
export const PAGE_LIMIT = { default: 500, min: 50, max: 2000 } as const;

/**
 * A full audit runs as a chain of jobs, each fetching for at most this long, so a lost worker
 * costs one slice and no job holds a worker for the whole crawl.
 */
export const FULL_AUDIT_SLICE_SECONDS = 10 * 60;

/** How long a job holds an audit without reporting progress. */
export const AUDIT_LEASE_SECONDS = 60;

/**
 * Each job in a full audit's chain. A worker that dies stops the job's heartbeat, and the retry
 * takes the audit up where it left off.
 */
export const FULL_SITE_AUDIT_JOB_OPTIONS = {
	retryLimit: 3,
	retryDelay: 60,
	heartbeatSeconds: 60,
	expireInSeconds: 30 * 60,
} as const;

/** How long a full audit's last job may spend fetching the pages its doorway judge reads. */
export const DOORWAY_FETCH_SECONDS = 90;
