import { type CatalogCheck, isScored } from "./catalog";
import type { SourcePublisher } from "./sources";

export const SOURCE_AGING_DAYS = 90;
export const SOURCE_STALE_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A G-tier check rests on Google's own documentation; an E-tier check on Google's or an answer engine's. */
const ACCEPTED_PUBLISHERS: Partial<Record<CatalogCheck["tier"], readonly SourcePublisher[]>> = {
	G1: ["google"],
	G2: ["google"],
	E: ["google", "engine"],
};

export interface SourceProblem {
	checkId: string;
	url?: string;
	ageDays?: number;
}

export interface CatalogReview {
	/** Scored checks with no source, or none from a publisher their tier requires. */
	unsourced: SourceProblem[];
	/** Sources of scored checks verified more than `SOURCE_STALE_DAYS` ago, or with no valid date. */
	stale: SourceProblem[];
	/** Sources of scored checks verified more than `SOURCE_AGING_DAYS` ago. */
	aging: SourceProblem[];
}

export function reviewCatalog(catalog: readonly CatalogCheck[], today: Date): CatalogReview {
	const review: CatalogReview = { unsourced: [], stale: [], aging: [] };
	for (const entry of catalog.filter(isScored)) {
		const accepted = ACCEPTED_PUBLISHERS[entry.tier];
		const backing = accepted ? entry.sources.filter((s) => accepted.includes(s.publisher)) : entry.sources;
		if (backing.length === 0) review.unsourced.push({ checkId: entry.id });
		for (const source of entry.sources) {
			const verified = Date.parse(`${source.verified}T00:00:00Z`);
			const ageDays = Math.floor((today.getTime() - verified) / DAY_MS);
			if (Number.isNaN(ageDays) || ageDays > SOURCE_STALE_DAYS) {
				review.stale.push({ checkId: entry.id, url: source.url, ageDays });
			} else if (ageDays > SOURCE_AGING_DAYS) {
				review.aging.push({ checkId: entry.id, url: source.url, ageDays });
			}
		}
	}
	return review;
}
