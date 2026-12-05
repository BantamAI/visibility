import { db } from "@workspace/lib/db/db";
import { brands } from "@workspace/lib/db/schema";
import type { PageArtifacts, SiteArtifacts } from "@workspace/site-audit";
import { and, eq, isNull } from "drizzle-orm";
import { PLACES_SKU_COST_USD, type PlacesProvider } from "../../../providers/places";
import { type BusinessFacts, type CheckedClaim, factAccuracy, loadBusinessFacts } from "../../fact-accuracy";
import { PLACES_PROVIDER } from "../../places";
import { businessContacts, placeAnchors, type SiteAuditEvidence } from "../../schema";
import type { AuditResultRun } from "../audits";
import { type CatalogCheck, catalogCheck } from "../catalog";
import type { SubjectServiceNames } from "../helpful-content/rubric-pages";
import { type FactsReaderCall, FactsReaderError, readSiteFacts, SITE_FACTS_READER, siteFactsOutcome } from "./facts";
import { localBusinessMarkup } from "./markup";
import { gbpWebsite, napConsistency, type ProfileLookup, type RecordedDetails, type WebsiteFetcher } from "./nap";
import { serviceCoverage } from "./services";
import { localPages, markedBusinesses, siteDetails } from "./site";

export { anthropicFactsReader, type FactsReaderCall, SITE_FACTS_READER } from "./facts";

/** The site's own name and address are page text, so they're kept short like any quote from a page. */
const clip = (value: string | null) => (value && value.length > 120 ? `${value.slice(0, 119)}…` : value);

/** How far back AI answers are searched for the same wrong fact the site states. */
const ANSWER_LOOKBACK_DAYS = 180;

/** What the subject's record holds for the local checks. Runs in the caller's subject scope. */
export interface LocalRecord {
	details: RecordedDetails;
	facts: BusinessFacts;
	services: SubjectServiceNames[];
	anchor: { placeId: string; obsolete: boolean } | null;
}

export async function loadLocalRecord(subjectId: string, services: SubjectServiceNames[]): Promise<LocalRecord> {
	const [[brand], [contact], [anchor], facts] = await Promise.all([
		db.select({ name: brands.name }).from(brands).where(eq(brands.id, subjectId)).limit(1),
		db
			.select({ address: businessContacts.address })
			.from(businessContacts)
			.where(and(eq(businessContacts.subjectId, subjectId), isNull(businessContacts.competitorName)))
			.limit(1),
		db
			.select({ placeId: placeAnchors.placeId, obsoleteAt: placeAnchors.obsoleteAt })
			.from(placeAnchors)
			.where(and(eq(placeAnchors.subjectId, subjectId), isNull(placeAnchors.competitorName)))
			.limit(1),
		loadBusinessFacts(subjectId),
	]);
	return {
		details: { name: brand?.name ?? "", phones: facts.phones, address: contact?.address ?? null },
		facts,
		services,
		anchor: anchor ? { placeId: anchor.placeId, obsolete: anchor.obsoleteAt !== null } : null,
	};
}

type Spend = { kind: "llm" | "vendor"; provider: string; model?: string; costUsd: number };

export interface LocalChecksRun {
	subjectId: string;
	site: SiteArtifacts;
	audited: readonly PageArtifacts[];
	/** Hosts that redirect to the audited site. */
	aliasHosts: readonly string[];
	record: LocalRecord;
	/** Google Places, or null when no key is configured. */
	places: PlacesProvider | null;
	/** Reads the facts the site states; null when no Anthropic key is configured. */
	readFacts: FactsReaderCall | null;
	fetcher: WebsiteFetcher;
	recordSpend: (spend: Spend) => Promise<void>;
	/** The AI answers' checked claims, for linking a wrong fact on the site to wrong answers. */
	answers?: () => Promise<readonly CheckedClaim[]>;
	signal: AbortSignal;
}

async function lookUpProfile(run: LocalChecksRun): Promise<ProfileLookup> {
	const { anchor } = run.record;
	if (!anchor) return { state: "none", reason: "The subject has no confirmed Business Profile (Place ID)." };
	if (anchor.obsolete) {
		return { state: "none", reason: "Google retired the subject's Place ID; confirm its Business Profile again." };
	}
	if (!run.places)
		return { state: "none", reason: "GOOGLE_PLACES_API_KEY isn't set, so the Business Profile wasn't read." };
	try {
		const { data, sku } = await run.places.businessProfile(anchor.placeId);
		await run.recordSpend({ kind: "vendor", provider: PLACES_PROVIDER, model: sku, costUsd: PLACES_SKU_COST_USD[sku] });
		if (!data) {
			return {
				state: "none",
				reason: "Google no longer knows the subject's Place ID; confirm its Business Profile again.",
			};
		}
		return { state: "found", profile: data };
	} catch (error) {
		if (run.signal.aborted) throw error;
		const message = error instanceof Error ? error.message : String(error);
		return { state: "none", reason: `Couldn't read the Business Profile: ${message}` };
	}
}

function result(checkId: string, status: AuditResultRun["status"], evidence: SiteAuditEvidence): AuditResultRun {
	const failing = status === "fail" || status === "warn";
	return {
		checkId,
		pageUrl: null,
		status,
		evidence,
		fix: failing ? (catalogCheck(checkId) as CatalogCheck).fix : null,
	};
}

async function factsResult(run: LocalChecksRun, pages: ReturnType<typeof localPages>): Promise<AuditResultRun> {
	const id = "facts-on-site";
	if (!run.readFacts) {
		return result(id, "not_checked", { text: "ANTHROPIC_API_KEY isn't set, so the site's facts weren't read." });
	}
	try {
		const reading = await readSiteFacts(run.readFacts, pages);
		if (reading.costUsd > 0) {
			await run.recordSpend({
				kind: "llm",
				provider: "anthropic-api",
				model: SITE_FACTS_READER.model,
				costUsd: reading.costUsd,
			});
		}
		const since = new Date(Date.now() - ANSWER_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
		const answers = run.answers ?? (async () => (await factAccuracy(run.subjectId, { since })).claims);
		const outcome = await siteFactsOutcome(reading.claims, run.record.facts, answers, run.site.origin);
		return result(id, outcome.status, {
			text: outcome.text,
			pages: [...new Set(outcome.facts.map((fact) => fact.page).filter(Boolean))],
			judge: { ...SITE_FACTS_READER, pageCostUsd: reading.costUsd },
			local: { facts: outcome.facts, factsNotStated: outcome.notStated },
		});
	} catch (error) {
		if (run.signal.aborted) throw error;
		if (error instanceof FactsReaderError) {
			await run.recordSpend({
				kind: "llm",
				provider: "anthropic-api",
				model: SITE_FACTS_READER.model,
				costUsd: error.costUsd,
			});
		}
		const message = error instanceof Error ? error.message : String(error);
		return result(id, "not_checked", { text: `Couldn't read the site's facts: ${message}` });
	}
}

/**
 * The local business checks, each one site-wide result: LocalBusiness markup, name, address and phone
 * against the Business Profile and the record, the Business Profile's website, a page per service,
 * and the facts the site states. Google's Business Profile values are read once, compared, and never
 * written into a result.
 */
export async function localBusinessResults(run: LocalChecksRun): Promise<AuditResultRun[]> {
	const pages = localPages(run.site, run.audited);
	const businesses = markedBusinesses(pages);
	const details = siteDetails(pages, businesses);
	const [profile, facts] = await Promise.all([lookUpProfile(run), factsResult(run, pages)]);
	const placeId = profile.state === "found" ? { placeId: profile.profile.placeId } : {};

	const markup = localBusinessMarkup(businesses);
	const nap = napConsistency(pages, details, profile, run.record.details);
	const website = await gbpWebsite(profile, run.site.origin, run.aliasHosts, run.fetcher);
	const coverage = serviceCoverage(run.record.services, pages, run.site.sitemap.entries, run.site.origin);

	return [
		result("local-business-markup", markup.status, {
			text: markup.text,
			...(markup.pages.length > 0 && { pages: markup.pages }),
		}),
		result("nap-consistency", nap.status, {
			text: nap.text,
			local: {
				...placeId,
				site: { name: clip(details.name), phones: details.phones, address: clip(details.addressText) },
				comparisons: nap.comparisons,
			},
		}),
		result("gbp-website", website.status, {
			text: website.text,
			local: { ...placeId, comparisons: website.comparisons },
		}),
		result("service-page-coverage", coverage.status, { text: coverage.text, local: { services: coverage.services } }),
		facts,
	];
}
