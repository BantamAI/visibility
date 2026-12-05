import { setTimeout as sleep } from "node:timers/promises";
import { db } from "@workspace/lib/db/db";
import { sql } from "drizzle-orm";

/** Below Google's 150 a minute per project, leaving room for someone querying by hand. */
export const CRUX_QUERIES_PER_MINUTE = 140;

const GAP_MS = Math.ceil(60_000 / CRUX_QUERIES_PER_MINUTE);

/**
 * Runs one CrUX query at a time across every worker, each starting at least `GAP_MS` after the
 * last. The advisory lock lasts the transaction, which holds through the query and the rest of the gap.
 */
export function paceAcrossWorkers<T>(query: () => Promise<T>): Promise<T> {
	return db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('chatspy:crux-api', 0))`);
		const started = Date.now();
		try {
			return await query();
		} finally {
			const wait = GAP_MS - (Date.now() - started);
			if (wait > 0) await sleep(wait);
		}
	});
}
