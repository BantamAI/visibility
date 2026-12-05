#!/usr/bin/env tsx
/**
 * Measures quick audits against E53-S39's targets (p95 under 3 minutes, LLM cost under $0.25) on
 * real sites, with the real judge, CrUX and Google Places.
 *
 *   find <sites.json>   Picks one independent home-services business with its own website for each
 *                       trade and city below, through Google Places, and writes them to sites.json.
 *   run <sites.json>    Audits each site as a temporary subject, anchored to its Business Profile,
 *                       prints an anonymous Markdown table, then deletes the subjects.
 *
 * Costs money: Places searches and profiles, and up to a few Claude calls per site. Run it against
 * the test database, never the dev one:
 *
 *   cd packages/service
 *   DATABASE_URL=<visibility_test as visibility_app> MIGRATION_DATABASE_URL=<visibility_test as owner> \
 *     tsx --env-file-if-exists=../../.env scripts/measure-quick-audits.ts run sites.json
 *
 * Shell variables win over --env-file, so the two URLs above override the ones in .env.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { brands, usageEvents } from "@workspace/lib/db/schema";
import { createOwnerDb } from "@workspace/lib/test/integration/owner-db";
import { eq, inArray, like, sql } from "drizzle-orm";
import { placeAnchors, siteAudits, subjectServices } from "../src/local/schema";
import { requestQuickAudit, runSiteAudit, SITE_AUDIT_LLM_EVENT } from "../src/local/site-audit";
import { withSubject } from "../src/local/tenancy";
import { configuredPlacesProvider } from "../src/providers/places";

interface Site {
	name: string;
	website: string;
	placeId: string;
	searchQuery: string;
	service: { name: string; jobs: string[] };
}

const QUERIES: { query: string; service: Site["service"] }[] = [
	{ query: "plumber in Raleigh, NC", service: { name: "Plumbing", jobs: ["Drain Cleaning", "Water Heater Repair"] } },
	{ query: "HVAC contractor in Charlotte, NC", service: { name: "HVAC", jobs: ["AC Repair", "Furnace Installation"] } },
	{
		query: "roofing contractor in Columbus, OH",
		service: { name: "Roofing", jobs: ["Roof Repair", "Roof Replacement"] },
	},
	{
		query: "electrician in Austin, TX",
		service: { name: "Electrical", jobs: ["Panel Upgrade", "Lighting Installation"] },
	},
	{ query: "landscaping company in Denver, CO", service: { name: "Landscaping", jobs: ["Lawn Care", "Hardscaping"] } },
	{
		query: "fence contractor in Tampa, FL",
		service: { name: "Fencing", jobs: ["Fence Installation", "Fence Repair"] },
	},
	{
		query: "garage door repair in Phoenix, AZ",
		service: { name: "Garage Door Repair", jobs: ["Spring Replacement", "Opener Installation"] },
	},
	{
		query: "water damage restoration in Nashville, TN",
		service: { name: "Water Damage Restoration", jobs: ["Water Extraction", "Mold Remediation"] },
	},
	{
		query: "tree service in Portland, OR",
		service: { name: "Tree Service", jobs: ["Tree Removal", "Stump Grinding"] },
	},
	{
		query: "house cleaning service in Kansas City, MO",
		service: { name: "House Cleaning", jobs: ["Deep Cleaning", "Move-Out Cleaning"] },
	},
];

const ORG = "measure-quick-audits";
const SUBJECT_PREFIX = "measure-quick-audit-";
const CONCURRENCY = 3;

/** A franchise location's site is a page on the franchise's, which no prospect audit sees. */
function ownSite(website: string | null): string | null {
	if (!website) return null;
	try {
		const url = new URL(website);
		return url.pathname === "/" || url.pathname === "" ? url.origin : null;
	} catch {
		return null;
	}
}

async function find(out: string) {
	const places = configuredPlacesProvider();
	const sites: Site[] = [];
	const origins = new Set<string>();
	for (const { query, service } of QUERIES) {
		const { data: candidates } = await places.searchText(query, null);
		for (const candidate of candidates.slice(0, 5)) {
			const { data: profile } = await places.businessProfile(candidate.placeId);
			const website = ownSite(profile?.website ?? null);
			if (!profile || !website || origins.has(website)) continue;
			origins.add(website);
			sites.push({ name: profile.name, website, placeId: candidate.placeId, searchQuery: query, service });
			break;
		}
	}
	writeFileSync(out, `${JSON.stringify(sites, null, "\t")}\n`);
	console.log(`Wrote ${sites.length} sites to ${out}`);
}

interface Measured {
	status: string;
	seconds: number;
	score: number | null;
	checkedShare: number | null;
	blocked: boolean;
	pagesAudited: number;
	requestsUsed: number;
	llmUsd: number;
	vendorUsd: number;
}

const owner = createOwnerDb();

async function measure(index: number, site: Site): Promise<Measured> {
	const subjectId = `${SUBJECT_PREFIX}${index + 1}`;
	await owner.insert(brands).values({ id: subjectId, name: site.name, website: site.website, organizationId: ORG });
	await owner.insert(subjectServices).values({ subjectId, ...site.service });
	await owner
		.insert(placeAnchors)
		.values({ subjectId, placeId: site.placeId, searchQuery: site.searchQuery, confirmedBy: "measure script" });

	const queued = await withSubject(subjectId, () => requestQuickAudit(subjectId, { trigger: "manual" }));
	const started = performance.now();
	const status = await withSubject(subjectId, () => runSiteAudit(queued.id));
	const seconds = (performance.now() - started) / 1000;

	const [audit] = await owner.select().from(siteAudits).where(eq(siteAudits.id, queued.id));
	const events = await owner.select().from(usageEvents).where(eq(usageEvents.brandId, subjectId));
	const spent = (llm: boolean) =>
		events
			.filter((event) => (event.eventType === SITE_AUDIT_LLM_EVENT) === llm)
			.reduce((total, event) => total + Number(event.estimatedCostUsd), 0);
	if (status !== "complete") console.error(`Site ${index + 1} ended ${status}: ${audit?.error ?? ""}`);
	return {
		status: status ?? "not run",
		seconds,
		score: audit?.score ?? null,
		checkedShare: audit?.checkedShare ?? null,
		blocked: audit?.blocked ?? false,
		pagesAudited: audit?.pagesAudited ?? 0,
		requestsUsed: audit?.requestsUsed ?? 0,
		llmUsd: spent(true),
		vendorUsd: spent(false),
	};
}

async function cleanUp() {
	const subjects = await owner
		.select({ id: brands.id })
		.from(brands)
		.where(like(brands.id, `${SUBJECT_PREFIX}%`));
	const ids = subjects.map((subject) => subject.id);
	if (ids.length > 0) {
		await owner.delete(usageEvents).where(inArray(usageEvents.brandId, ids));
		await owner.delete(brands).where(inArray(brands.id, ids));
	}
	// Run under tsx, Node can't see the schema's re-exported auth tables, so the organization is written in SQL.
	await owner.execute(sql`DELETE FROM organization WHERE id = ${ORG}`);
}

const percentile = (values: number[], p: number) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
};

function report(results: Measured[]) {
	const rows = results.map(
		(r, index) =>
			`| Site ${index + 1} | ${r.status}${r.blocked ? " (blocked)" : ""} | ${r.seconds.toFixed(0)} | ${r.pagesAudited} | ${r.requestsUsed} | ${r.score ?? "–"} | ${r.checkedShare === null ? "–" : `${Math.round(r.checkedShare * 100)}%`} | $${r.llmUsd.toFixed(3)} | $${r.vendorUsd.toFixed(3)} |`,
	);
	const seconds = results.map((r) => r.seconds);
	const llm = results.map((r) => r.llmUsd);
	return [
		"| Site | Status | Seconds | Pages | Requests | Score | Checked | LLM | Places |",
		"|---|---|---|---|---|---|---|---|---|",
		...rows,
		"",
		`p50 ${percentile(seconds, 50).toFixed(0)}s, p95 ${percentile(seconds, 95).toFixed(0)}s, max ${Math.max(...seconds).toFixed(0)}s. LLM cost max $${Math.max(...llm).toFixed(3)}, mean $${(llm.reduce((a, b) => a + b, 0) / llm.length).toFixed(3)}.`,
	].join("\n");
}

async function run(path: string) {
	const sites = JSON.parse(readFileSync(path, "utf8")) as Site[];
	await cleanUp();
	await owner.execute(
		sql`INSERT INTO organization (id, name, slug, created_at) VALUES (${ORG}, 'Measure Quick Audits', ${ORG}, now())`,
	);
	try {
		const results: Measured[] = new Array(sites.length);
		let next = 0;
		await Promise.all(
			Array.from({ length: CONCURRENCY }, async () => {
				while (next < sites.length) {
					const index = next++;
					results[index] = await measure(index, sites[index] as Site);
					console.error(`Site ${index + 1} done in ${results[index]?.seconds.toFixed(0)}s`);
				}
			}),
		);
		console.log(report(results));
	} finally {
		await cleanUp();
		await owner.$client.end();
	}
}

const [mode, file] = process.argv.slice(2);
if (!file || (mode !== "find" && mode !== "run")) {
	console.error("Usage: measure-quick-audits.ts find|run <sites.json>");
	process.exit(2);
}
await (mode === "find" ? find(file) : run(file));
process.exit(0);
