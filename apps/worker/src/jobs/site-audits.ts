import { type RunSiteAuditData, runSiteAudit } from "@workspace/service/local/site-audit";
import type { Job } from "pg-boss";

export async function runSiteAuditJob(jobs: Job<RunSiteAuditData>[]): Promise<void> {
	for (const job of jobs) {
		const status = await runSiteAudit(job.data.auditId);
		if (status !== null) console.log(`[site-audit] Audit ${job.data.auditId} ended ${status}`);
	}
}
