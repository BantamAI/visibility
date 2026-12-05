import * as Sentry from "@sentry/node";
import { parseScrapeTargets } from "@workspace/config/scrape-targets";
import {
	cancelSiteAudit,
	FULL_SITE_AUDIT_JOB_OPTIONS,
	RUN_SITE_AUDIT_QUEUE,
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

function reportHeldBack(subjectId: string, refusal: string): void {
	console.warn(`[site-audit] Not starting the monthly audit for ${subjectId}: ${refusal}`);
	Sentry.withScope((scope) => {
		scope.setLevel("warning");
		scope.setTag("scheduler", "site-audit-budget");
		scope.setFingerprint(["site-audit-budget", subjectId]);
		Sentry.captureMessage(`Monthly site audit for ${subjectId} held back: ${refusal}`, "warning");
	});
}

/** Queues every monthly full audit that's due, one subject at a time. Runs with agency access to find them. */
export async function startScheduledAuditsJob(): Promise<void> {
	const scrapeTargets = parseScrapeTargets(process.env.SCRAPE_TARGETS);
	for (const subjectId of await subjectsWithMonthlyAudits()) {
		try {
			const { audit, refusal } = await withSubject(subjectId, () => startScheduledFullAudit(subjectId, scrapeTargets));
			if (refusal) reportHeldBack(subjectId, refusal);
			if (!audit) continue;
			try {
				await getBoss().send(
					RUN_SITE_AUDIT_QUEUE,
					{ brandId: subjectId, auditId: audit.id } satisfies RunSiteAuditData,
					FULL_SITE_AUDIT_JOB_OPTIONS,
				);
			} catch (error) {
				// Without its job the audit would hold the subject's one active slot until it went stale.
				await withSubject(subjectId, () => cancelSiteAudit(audit.id));
				throw error;
			}
			console.log(`[site-audit] Started the monthly full audit for ${subjectId}`);
		} catch (error) {
			console.error(`[site-audit] Couldn't start the monthly audit for ${subjectId}:`, error);
			Sentry.captureException(error);
		}
	}
}
