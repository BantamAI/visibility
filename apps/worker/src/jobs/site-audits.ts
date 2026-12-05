import {
	FULL_SITE_AUDIT_JOB_OPTIONS,
	RUN_SITE_AUDIT_QUEUE,
	type RunSiteAuditData,
	runSiteAudit,
} from "@workspace/service/local/site-audit";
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
