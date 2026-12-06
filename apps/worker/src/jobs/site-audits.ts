import * as Sentry from "@sentry/node";
import { parseScrapeTargets } from "@workspace/config/scrape-targets";
import { startDueSiteRechecks, subjectsWithDueSiteRechecks } from "@workspace/service/local/action-log";
import type { SiteAudit } from "@workspace/service/local/schema";
import {
	cancelSiteAudit,
	FULL_SITE_AUDIT_JOB_OPTIONS,
	RUN_SITE_AUDIT_QUEUE,
	RUN_SITE_AUDIT_QUEUE_OPTIONS,
	type RunSiteAuditData,
	runSiteAudit,
	startScheduledFullAudit,
	subjectsWithMonthlyAudits,
} from "@workspace/service/local/site-audit";
import { withSubject } from "@workspace/service/local/tenancy";
import type { Job } from "pg-boss";
import { getBoss } from "../boss";

export async function runSiteAuditJob(jobs: Job<RunSiteAuditData>[]): Promise<void> {
	for (const job of jobs) {
		const status = await runSiteAudit(job.data.auditId);
		if (status === "continuing") {
			await getBoss().send(RUN_SITE_AUDIT_QUEUE, job.data, FULL_SITE_AUDIT_JOB_OPTIONS);
			continue;
		}
		if (status !== null) console.log(`[site-audit] Audit ${job.data.auditId} ended ${status}`);
	}
}

function reportHeldBack(subjectId: string, refusal: string, what = "monthly site audit"): void {
	console.warn(`[site-audit] Not starting the ${what} for ${subjectId}: ${refusal}`);
	Sentry.withScope((scope) => {
		scope.setLevel("warning");
		scope.setTag("scheduler", "site-audit-budget");
		scope.setFingerprint(["site-audit-budget", subjectId, what]);
		Sentry.captureMessage(`The ${what} for ${subjectId} was held back: ${refusal}`, "warning");
	});
}

async function sendAudit(subjectId: string, audit: SiteAudit): Promise<void> {
	try {
		await getBoss().send(
			RUN_SITE_AUDIT_QUEUE,
			{ brandId: subjectId, auditId: audit.id } satisfies RunSiteAuditData,
			audit.flow === "full" ? FULL_SITE_AUDIT_JOB_OPTIONS : RUN_SITE_AUDIT_QUEUE_OPTIONS,
		);
	} catch (error) {
		// Without its job the audit would hold the subject's one active slot until it went stale.
		await withSubject(subjectId, () => cancelSiteAudit(audit.id));
		throw error;
	}
}

/**
 * Queues every monthly full audit that's due, then the re-audits of site fixes that are, one subject
 * at a time. Runs with agency access to find them.
 */
export async function startScheduledAuditsJob(): Promise<void> {
	const scrapeTargets = parseScrapeTargets(process.env.SCRAPE_TARGETS);
	for (const subjectId of await subjectsWithMonthlyAudits()) {
		try {
			const { audit, refusal } = await withSubject(subjectId, () => startScheduledFullAudit(subjectId, scrapeTargets));
			if (refusal) reportHeldBack(subjectId, refusal);
			if (!audit) continue;
			await sendAudit(subjectId, audit);
			console.log(`[site-audit] Started the monthly full audit for ${subjectId}`);
		} catch (error) {
			console.error(`[site-audit] Couldn't start the monthly audit for ${subjectId}:`, error);
			Sentry.captureException(error);
		}
	}

	// After the monthly audits, so a fix waiting on a full crawl can take the one just queued.
	await startSiteFixRechecks(scrapeTargets);
}

async function startSiteFixRechecks(scrapeTargets: ReturnType<typeof parseScrapeTargets>): Promise<void> {
	for (const subjectId of await subjectsWithDueSiteRechecks()) {
		try {
			const { audit, refusal, actionIds } = await withSubject(subjectId, () =>
				startDueSiteRechecks(subjectId, scrapeTargets),
			);
			if (refusal) reportHeldBack(subjectId, refusal, "re-audit of a site fix");
			if (audit) await sendAudit(subjectId, audit);
			if (actionIds.length > 0)
				console.log(`[site-audit] Started re-audits of ${actionIds.length} site fix(es) for ${subjectId}`);
		} catch (error) {
			console.error(`[site-audit] Couldn't start site fix re-audits for ${subjectId}:`, error);
			Sentry.captureException(error);
		}
	}
}
