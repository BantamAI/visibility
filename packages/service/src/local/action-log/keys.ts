import type { FactKind } from "../fact-accuracy/extract";

/** What staff marked done, as the page it came from knows it. */
export type ActionItem =
	| { kind: "opportunity"; category: string; title: string }
	| { kind: "citation_gap"; areaId: string; domain: string }
	| { kind: "fact_mismatch"; factKind: FactKind; claimed: string };

const squash = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Finds a done item again on its page. A playbook is regenerated every few days, so an opportunity
 * is known by its category and title; a gap by its area and domain; a wrong fact by what it claims.
 */
export function actionItemKey(item: ActionItem): string {
	switch (item.kind) {
		case "opportunity":
			return `${item.category}|${squash(item.title)}`;
		case "citation_gap":
			return `${item.areaId}|${squash(item.domain)}`;
		case "fact_mismatch":
			return `${item.factKind}|${squash(item.claimed)}`;
	}
}

export function actionTitle(item: ActionItem): string {
	switch (item.kind) {
		case "opportunity":
			return item.title.trim();
		case "citation_gap":
			return squash(item.domain);
		case "fact_mismatch":
			return item.claimed.trim();
	}
}
