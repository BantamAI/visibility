import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CATALOG_VERSION, type CatalogCheck, CHECK_CATALOG, type CheckTier, scopeIn } from "./catalog";

export const CATALOG_DOC_PATH = fileURLToPath(new URL("../../../../../docs/local/site-audit.md", import.meta.url));

const START = "<!-- check-list:start -->";
const END = "<!-- check-list:end -->";
const TIERS: readonly CheckTier[] = ["G1", "G2", "E", "I", "O"];

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");

function row(entry: CatalogCheck): string {
	const flows = entry.flows.map((flow) => `${flow} (${scopeIn(entry, flow)})`).join(", ");
	const sources = entry.sources
		.map((source) => `[${cell(source.title)}](${source.url}) ${source.verified}`)
		.join("<br>");
	const weight = entry.parked ? `0 (parked: ${cell(entry.parked)})` : String(entry.weight);
	return `| \`${entry.id}\` ${cell(entry.title)} | ${entry.tier} | ${weight} | ${flows} | ${sources} |`;
}

/** Every catalog check as a Markdown table, tier by tier in catalog order. */
export function catalogTable(catalog: readonly CatalogCheck[] = CHECK_CATALOG): string {
	const rows = TIERS.flatMap((tier) => catalog.filter((entry) => entry.tier === tier).map(row));
	return [
		`Generated from catalog version ${CATALOG_VERSION} by \`pnpm --filter @workspace/service docs:site-audit\`; don't edit it by hand.`,
		"",
		"| Check | Tier | Weight | Flows (scope) | Sources, last verified |",
		"|---|---|---|---|---|",
		...rows,
	].join("\n");
}

function between(doc: string): { before: string; after: string; current: string } {
	const start = doc.indexOf(START);
	const end = doc.indexOf(END);
	if (start === -1 || end < start) throw new Error(`${CATALOG_DOC_PATH} has no ${START} … ${END} section`);
	return {
		before: doc.slice(0, start + START.length),
		after: doc.slice(end),
		current: doc.slice(start + START.length, end).trim(),
	};
}

/** The check list as the doc has it now. */
export function documentedCatalog(path = CATALOG_DOC_PATH): string {
	return between(readFileSync(path, "utf8")).current;
}

/** Rewrites the doc's check list from the catalog. */
export function writeCatalogDoc(path = CATALOG_DOC_PATH): void {
	const { before, after } = between(readFileSync(path, "utf8"));
	writeFileSync(path, `${before}\n${catalogTable()}\n${after}`);
}
