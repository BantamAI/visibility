import { createHash } from "node:crypto";
import {
	type CheckResult,
	DEFAULT_USER_AGENT,
	Fetcher,
	gatherSite,
	isResponse,
	reachChecks,
	readChecks,
	resolveHosts,
	understandChecks,
} from "@workspace/site-audit";
import type { SiteAuditStatus } from "../schema";
import {
	type AuditPageRun,
	type AuditResultRun,
	type AuditRun,
	claimSiteAudit,
	completeSiteAudit,
	failSiteAudit,
	isAuditRunning,
} from "./audits";
import { catalogCheck } from "./catalog";
import { googlePageChecks } from "./checks";
import { CANCEL_POLL_MS } from "./constants";
import { splitMetadata } from "./metadata";

export interface AuditRunOptions {
	/** Lets tests reach a local server. Never set this for a subject's site. */
	allowPrivateNetwork?: boolean;
	/** Minimum gap between requests to the site; upstream's 1 second when unset. */
	delayMs?: number;
	cancelPollMs?: number;
}

class SiteUnreachableError extends Error {}

/** Upstream's results, with `metadata` split into the check Google reads and an optional one. */
function catalogResults(upstream: CheckResult[], metadata: CheckResult[]): AuditResultRun[] {
	return upstream
		.flatMap((result) => (result.id === "metadata" ? metadata : [result]))
		.map((result) => ({
			checkId: result.id,
			pageUrl: null,
			status: result.status,
			evidence: { text: result.evidence, ...(result.pages && { pages: result.pages }) },
			fix: result.fix === undefined ? null : (catalogCheck(result.id)?.fix ?? result.fix),
		}));
}

async function auditWebsite(
	website: string,
	budget: { requests: number; pages: number },
	signal: AbortSignal,
	options: AuditRunOptions,
): Promise<AuditRun> {
	const fetchedAt = new Map<string, Date>();
	const fetcher = new Fetcher({
		requestLimit: budget.requests,
		delayMs: options.delayMs ?? 1000,
		userAgent: DEFAULT_USER_AGENT,
		signal,
		allowPrivateNetwork: options.allowPrivateNetwork,
		onProgress: (event) => {
			if (event.type === "fetch" && !fetchedAt.has(event.url)) fetchedAt.set(event.url, new Date());
		},
	});

	// Only HTTPS is fetched, so an http:// address is audited as its HTTPS site.
	const input = options.allowPrivateNetwork ? website : website.trim().replace(/^http:\/\//i, "https://");
	const resolved = await resolveHosts(fetcher, [input]);
	const host = resolved.find((entry) => entry.outcome === "site" || entry.outcome === "alias");
	if (!host?.finalOrigin) {
		const reason = resolved[0]?.error ?? "it didn't answer as a website";
		throw new SiteUnreachableError(`Couldn't reach ${website}: ${reason}.`);
	}

	const site = await gatherSite({
		fetcher,
		origin: host.finalOrigin,
		homepage: host.homepage,
		priorityPages: [],
		pageLimit: budget.pages,
		userAgentToken: fetcher.robotsToken,
	});
	const aliases = resolved.filter((entry) => entry.outcome === "alias" && entry.finalOrigin === site.origin);
	const upstream = [...reachChecks(site, aliases), ...readChecks(site), ...understandChecks(site)];

	const audited = site.pages.filter((page, index) => site.pages.findIndex((other) => other.url === page.url) === index);
	const pageResults = await googlePageChecks(site, audited, fetcher);
	const pages: AuditPageRun[] = audited.map((page, index) => {
		const html = isResponse(page.html) ? page.html : undefined;
		return {
			url: page.url,
			finalUrl: html?.url ?? null,
			httpStatus: html?.status ?? null,
			// gatherSite always puts the homepage first.
			priority: index === 0 ? ["homepage"] : [],
			contentHash: html ? createHash("sha256").update(html.bytes).digest("hex") : null,
			fetchedAt: html ? (fetchedAt.get(page.html.requestedUrl) ?? new Date()) : null,
		};
	});

	return {
		requestsUsed: fetcher.used,
		blocked: fetcher.stopped(site.origin) || site.robots?.isAllowed(`${site.origin}/`, fetcher.robotsToken) === false,
		pages,
		results: [...catalogResults(upstream, splitMetadata(site)), ...pageResults],
	};
}

/**
 * Runs a queued audit to the end: fetches the site, stores its results and score. A cancel stops
 * it within `cancelPollMs` and stores nothing. A site that can't be reached fails the audit without
 * throwing; anything unexpected fails it and is rethrown.
 */
export async function runSiteAudit(auditId: string, options: AuditRunOptions = {}): Promise<SiteAuditStatus | null> {
	const audit = await claimSiteAudit(auditId);
	if (!audit) return null;

	const controller = new AbortController();
	let polling = false;
	const poll = setInterval(async () => {
		if (polling) return;
		polling = true;
		try {
			if (!(await isAuditRunning(auditId))) controller.abort();
		} catch (error) {
			console.error(`[site-audit] Couldn't check audit ${auditId} for a cancel:`, error);
		} finally {
			polling = false;
		}
	}, options.cancelPollMs ?? CANCEL_POLL_MS);

	try {
		const run = await auditWebsite(
			audit.website,
			{ requests: audit.requestsLimit, pages: audit.pagesPlanned },
			controller.signal,
			options,
		);
		const score = await completeSiteAudit(auditId, run);
		return score ? "complete" : "cancelled";
	} catch (error) {
		if (controller.signal.aborted) return "cancelled";
		const message = error instanceof Error ? error.message : String(error);
		const failed = await failSiteAudit(auditId, message);
		if (error instanceof SiteUnreachableError) return failed ? "failed" : "cancelled";
		throw error;
	} finally {
		clearInterval(poll);
	}
}
