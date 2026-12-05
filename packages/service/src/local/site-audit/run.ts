import { createHash } from "node:crypto";
import { db } from "@workspace/lib/db/db";
import {
	type CheckResult,
	DEFAULT_USER_AGENT,
	Fetcher,
	gatherSite,
	isOk,
	isResponse,
	type PageArtifacts,
	reachChecks,
	readChecks,
	resolveHosts,
	understandChecks,
} from "@workspace/site-audit";
import { eq } from "drizzle-orm";
import { type CruxProvider, configuredCruxProvider } from "../../providers/crux";
import { configuredPlacesProvider, type PlacesProvider } from "../../providers/places";
import { type SiteAuditStatus, subjectServices } from "../schema";
import {
	type AuditPageRun,
	type AuditResultRun,
	type AuditRun,
	claimSiteAudit,
	completeSiteAudit,
	failSiteAudit,
	recordAuditSpend,
	reportAuditProgress,
} from "./audits";
import { type AuditFlow, catalogCheck } from "./catalog";
import { googlePageChecks } from "./checks";
import { CANCEL_POLL_MS, QUICK_AUDIT_BUDGET } from "./constants";
import { coreWebVitalsResults } from "./core-web-vitals";
import { judgeRubricPages, type RubricPage } from "./helpful-content/audit";
import { anthropicJudgeCall, type JudgeCall } from "./helpful-content/judge";
import type { SubjectServiceNames } from "./helpful-content/rubric-pages";
import {
	anthropicFactsReader,
	type FactsReaderCall,
	type LocalRecord,
	loadLocalRecord,
	localBusinessResults,
} from "./local-business";
import { splitMetadata } from "./metadata";
import { blockedReason, type CitedUrl, citedPriorityPages, loadCitedUrls, QUICK_SAMPLED_PAGES } from "./quick";

export interface AuditRunOptions {
	/** Lets tests reach a local server. Never set this for a subject's site. */
	allowPrivateNetwork?: boolean;
	/** Minimum gap between requests to the site; upstream's 1 second when unset. */
	delayMs?: number;
	cancelPollMs?: number;
	/** The content judge; by default Claude, or none when no Anthropic key is configured. Tests pass their own. */
	judge?: JudgeCall | null;
	/** Where Core Web Vitals come from; by default the CrUX API, or none when no key is configured. */
	crux?: CruxProvider | null;
	/** Where the Business Profile comes from; by default Google Places, or none when no key is configured. */
	places?: PlacesProvider | null;
	/** Reads the facts the site states; by default Claude, or none when no Anthropic key is configured. */
	readFacts?: FactsReaderCall | null;
}

interface RubricContext {
	auditId: string;
	flow: AuditFlow;
	services: SubjectServiceNames[];
	call: JudgeCall | null;
}

interface VitalsContext {
	auditId: string;
	flow: AuditFlow;
	crux: CruxProvider | null;
}

interface LocalContext {
	auditId: string;
	subjectId: string;
	record: LocalRecord;
	places: PlacesProvider | null;
	readFacts: FactsReaderCall | null;
}

class SiteUnreachableError extends Error {}

/** Upstream's results, with `metadata` split into the check Google reads and an optional one. */
function catalogResults(upstream: CheckResult[], metadata: CheckResult[]): AuditResultRun[] {
	return upstream
		.flatMap((result) => (result.id === "metadata" ? metadata : [result]))
		.map((result) => ({
			checkId: result.id,
			pageUrl: null,
			status: result.status,
			evidence: { text: result.evidence, ...(result.pages && { pages: result.pages }) },
			fix: result.fix === undefined ? null : (catalogCheck(result.id)?.fix ?? result.fix),
		}));
}

/** Fetched HTML pages, with the homepage marked, as the content rubric chooses from them. */
function rubricCandidates(audited: PageArtifacts[]): RubricPage[] {
	return audited.flatMap((page, index) => {
		if (!isOk(page.html) || !page.parsed) return [];
		const h1 = page.parsed.headings.find((heading) => heading.level === 1)?.text ?? "";
		return [
			{
				url: page.url,
				priority: index === 0 ? ["homepage" as const] : [],
				title: page.parsed.title,
				h1,
				html: page.html.body,
			},
		];
	});
}

async function readVitals(
	origin: string,
	pages: AuditPageRun[],
	vitals: VitalsContext,
	signal: AbortSignal,
): Promise<AuditResultRun[]> {
	const { results, queries } = await coreWebVitalsResults({
		flow: vitals.flow,
		origin,
		pages,
		crux: vitals.crux,
		signal,
	});
	// CrUX is free; the queries are recorded so its quota use shows beside the audit's other spend.
	if (queries > 0)
		await recordAuditSpend(vitals.auditId, { kind: "vendor", provider: "crux", units: queries, costUsd: 0 });
	return results;
}

async function auditWebsite(
	website: string,
	budget: { requests: number; pages: number; fetchUntil?: number },
	cited: CitedUrl[],
	rubric: RubricContext,
	vitals: VitalsContext,
	local: LocalContext,
	signal: AbortSignal,
	progress: { requests: number },
	options: AuditRunOptions,
): Promise<AuditRun> {
	const fetchedAt = new Map<string, Date>();
	const fetcher = new Fetcher({
		requestLimit: budget.requests,
		fetchUntil: budget.fetchUntil,
		delayMs: options.delayMs ?? 1000,
		userAgent: DEFAULT_USER_AGENT,
		signal,
		allowPrivateNetwork: options.allowPrivateNetwork,
		onProgress: (event) => {
			if (event.type !== "fetch") return;
			progress.requests = event.requestsUsed;
			if (!fetchedAt.has(event.url)) fetchedAt.set(event.url, new Date());
		},
	});

	// Only HTTPS is fetched, so an http:// address is audited as its HTTPS site.
	const input = options.allowPrivateNetwork ? website : website.trim().replace(/^http:\/\//i, "https://");
	const resolved = await resolveHosts(fetcher, [input]);
	const host = resolved.find((entry) => entry.outcome === "site" || entry.outcome === "alias");
	if (!host?.finalOrigin) {
		const reason = resolved[0]?.error ?? "it didn't answer as a website";
		throw new SiteUnreachableError(`Couldn't reach ${website}: ${reason}.`);
	}

	const citedPages = citedPriorityPages(
		cited,
		host.finalOrigin,
		resolved.map((entry) => entry.host),
	);
	const site = await gatherSite({
		fetcher,
		origin: host.finalOrigin,
		homepage: host.homepage,
		priorityPages: citedPages.urls,
		pageLimit: Math.min(budget.pages, QUICK_SAMPLED_PAGES + citedPages.count),
		userAgentToken: fetcher.robotsToken,
	});
	const aliases = resolved.filter((entry) => entry.outcome === "alias" && entry.finalOrigin === site.origin);
	const citedUrls = new Set(citedPages.urls);
	const upstream = [...reachChecks(site, aliases), ...readChecks(site), ...understandChecks(site)];

	const audited = site.pages.filter((page, index) => site.pages.findIndex((other) => other.url === page.url) === index);
	const pageResults = await googlePageChecks(site, audited, fetcher);
	const pages: AuditPageRun[] = audited.map((page, index) => {
		const html = isResponse(page.html) ? page.html : undefined;
		return {
			url: page.url,
			finalUrl: html?.url ?? null,
			httpStatus: html?.status ?? null,
			// gatherSite always puts the homepage first.
			priority: index === 0 ? ["homepage"] : citedUrls.has(page.url) ? ["cited"] : [],
			contentHash: html ? createHash("sha256").update(html.bytes).digest("hex") : null,
			fetchedAt: html ? (fetchedAt.get(page.html.requestedUrl) ?? new Date()) : null,
		};
	});

	const [rubricResults, vitalsResults, localResults] = await Promise.all([
		rubric.call
			? judgeRubricPages(rubricCandidates(audited), {
					flow: rubric.flow,
					services: rubric.services,
					call: rubric.call,
					signal,
					recordSpend: ({ model, costUsd }) =>
						recordAuditSpend(rubric.auditId, { kind: "llm", provider: "anthropic-api", model, costUsd }),
				})
			: [],
		readVitals(site.origin, pages, vitals, signal),
		localBusinessResults({
			subjectId: local.subjectId,
			site,
			audited,
			aliasHosts: resolved.filter((entry) => entry.finalOrigin === site.origin).map((entry) => entry.host),
			record: local.record,
			places: local.places,
			readFacts: local.readFacts,
			fetcher,
			recordSpend: (spend) => recordAuditSpend(local.auditId, spend),
			signal,
		}),
	]);

	return {
		requestsUsed: fetcher.used,
		blockedReason: blockedReason(site, fetcher.stopped(site.origin), fetcher.robotsToken),
		pages,
		results: [
			...catalogResults(upstream, splitMetadata(site)),
			...pageResults,
			...rubricResults,
			...vitalsResults,
			...localResults,
		],
	};
}

function vendors(options: AuditRunOptions) {
	return {
		call: options.judge === undefined ? anthropicJudgeCall() : options.judge,
		crux: options.crux === undefined ? configuredCruxProvider() : options.crux,
		places:
			options.places === undefined
				? process.env.GOOGLE_PLACES_API_KEY
					? configuredPlacesProvider()
					: null
				: options.places,
		readFacts: options.readFacts === undefined ? anthropicFactsReader() : options.readFacts,
	};
}

/**
 * Runs a queued audit to the end: fetches the site, stores its results and score. A cancel stops
 * it within `cancelPollMs` and stores nothing. A site that can't be reached fails the audit without
 * throwing; anything unexpected fails it and is rethrown.
 */
export async function runSiteAudit(auditId: string, options: AuditRunOptions = {}): Promise<SiteAuditStatus | null> {
	const audit = await claimSiteAudit(auditId);
	if (!audit) return null;

	const controller = new AbortController();
	const progress = { requests: 0 };
	let polling = false;
	const poll = setInterval(async () => {
		if (polling) return;
		polling = true;
		try {
			if (!(await reportAuditProgress(auditId, progress.requests))) controller.abort();
		} catch (error) {
			console.error(`[site-audit] Couldn't check audit ${auditId} for a cancel:`, error);
		} finally {
			polling = false;
		}
	}, options.cancelPollMs ?? CANCEL_POLL_MS);

	try {
		const services = await db
			.select({ name: subjectServices.name, jobs: subjectServices.jobs })
			.from(subjectServices)
			.where(eq(subjectServices.subjectId, audit.subjectId));
		const { call, crux, places, readFacts } = vendors(options);
		const [record, cited] = await Promise.all([
			loadLocalRecord(audit.subjectId, services),
			loadCitedUrls(audit.subjectId, audit.website),
		]);
		const run = await auditWebsite(
			audit.website,
			{
				requests: audit.requestsLimit,
				pages: audit.pagesPlanned,
				fetchUntil: audit.flow === "quick" ? Date.now() + QUICK_AUDIT_BUDGET.fetchSeconds * 1000 : undefined,
			},
			cited,
			{ auditId, flow: audit.flow, services, call },
			{ auditId, flow: audit.flow, crux },
			{ auditId, subjectId: audit.subjectId, record, places, readFacts },
			controller.signal,
			progress,
			options,
		);
		const score = await completeSiteAudit(auditId, run);
		return score ? "complete" : "cancelled";
	} catch (error) {
		if (controller.signal.aborted) return "cancelled";
		const message = error instanceof Error ? error.message : String(error);
		const failed = await failSiteAudit(auditId, message);
		if (error instanceof SiteUnreachableError) return failed ? "failed" : "cancelled";
		throw error;
	} finally {
		clearInterval(poll);
	}
}
