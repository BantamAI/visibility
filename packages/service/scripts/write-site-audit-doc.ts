#!/usr/bin/env tsx
/** Rewrites the check list in docs/local/site-audit.md from the catalog. */
import { CATALOG_DOC_PATH, writeCatalogDoc } from "../src/local/site-audit/catalog-doc";

writeCatalogDoc();
console.log(`Wrote the check list in ${CATALOG_DOC_PATH}`);
