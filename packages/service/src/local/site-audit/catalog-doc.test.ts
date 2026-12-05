import { describe, expect, it } from "vitest";
import { CHECK_CATALOG } from "./catalog";
import { catalogTable, documentedCatalog } from "./catalog-doc";

describe("documented check list", () => {
	it("matches the catalog; run `pnpm --filter @workspace/service docs:site-audit` when it doesn't", () => {
		expect(documentedCatalog()).toBe(catalogTable());
	});

	it("lists every check with its weight and each source's verified date", () => {
		const table = catalogTable();
		for (const entry of CHECK_CATALOG) {
			const line = table.split("\n").find((row) => row.startsWith(`| \`${entry.id}\` `));
			expect(line, entry.id).toBeDefined();
			for (const source of entry.sources) expect(line).toContain(`(${source.url}) ${source.verified}`);
		}
	});
});
