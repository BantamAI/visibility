import { db } from "@workspace/lib/db/db";
import {
	type AuditProgress,
	type CheckResult,
	DEFAULT_USER_AGENT,
	Fetcher,
	gatherSite,
	isHtmlResponse,
	isOk,
	type PageArtifacts,
	reachChecks,
	readChecks,
	resolveHosts,
	type SiteArtifacts,
	understandChecks,
} from "@workspace/site-audit";
import { eq } from "drizzle-orm";
import { type CruxProvider, configuredCruxProvider } from "../../providers/crux";
import { configuredPlacesProvider, type PlacesProvider } from "../../providers/places";
import { type SiteAudit, type SiteAuditFocus, type SiteAuditStatus, siteAudits, subjectServices } from "../schema";
import {
	type AuditPageRun,
	type AuditResultRun,
	type AuditRun,
	claimSiteAudit,
	completeSiteAudit,
	failSiteAudit,
	lockRunningAudit,
	RECHECK_PAGES,
	recordAuditSpend,
	releaseSiteAudit,
	reportAuditProgress,
	storeAuditPages,
} from "./audits";
import { type AuditFlow, catalogCheck } from "./catalog";
import { googlePageChecks, type PageCheckSite } from "./checks";
import { CANCEL_POLL_MS, DOORWAY_FETCH_SECONDS, FULL_AUDIT_SLICE_SECONDS, QUICK_AUDIT_BUDGET } from "./constants";
import { coreWebVitalsResults } from "./core-web-vitals";
import {
	auditedPage,
	CrawlFrontier,
	crawlOrigin,
	crawlPages,
	crawlRobots,
	type FoundUrl,
	FRONTIER_PER_PAGE,
	linksOn,
	siteWideInput,
	updateCrawlProgress,
} from "./crawl";
import { crawlUrl } from "./crawl-scope";
import { doorwayRisk } from "./doorway/audit";
import { anthropicDoorwayCall, type DoorwayJudgeCall } from "./doorway/judge";
import type { ClusterPage } from "./doorway/reader";
import { judgeRubricPages, RUBRIC_CHECKS, type RubricPage } from "./helpful-content/audit";
import { anthropicJudgeCall, type JudgeCall } from "./helpful-content/judge";
import { readPageText } from "./helpful-content/page-text";
import type { SubjectServiceNames } from "./helpful-content/rubric-pages";
import {
	anthropicFactsReader,
	type FactsReaderCall,
	type LocalRecord,
	loadLocalRecord,
	localBusinessResults,
} from "./local-business";
import { splitMetadata } from "./metadata";
import {
	blockedReason,
	type CitedUrl,
	citedPriorityPages,
	FULL_CITED_PAGES,
	loadCitedUrls,
	pageKey,
	QUICK_CITED_PAGES,
	QUICK_SAMPLED_PAGES,
} from "./quick";
import { siteWideResults } from "./site-wide";
import { walkSitemaps } from "./sitemaps";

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
	/** Judges groups of look-alike area pages; by default Claude, or none when no Anthropic key is configured. */
	doorway?: DoorwayJudgeCall | null;
	/** How long each job that crawls a full audit's pages fetches for. */
	sliceSeconds?: number;
}

interface RubricContext {
	auditId: string;
	flow: AuditFlow;
	focus: SiteAuditFocus | null;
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

/** The audited pages a re-check was asked for, the homepage among them when it's one of the fix's pages. */
function focusedUrls(audited: readonly PageArtifacts[], focus: SiteAuditFocus): string[] {
	const wanted = new Set(focus.pages.flatMap((url) => pageKey(url) ?? []));
	return audited.flatMap((page) => (wanted.has(pageKey(page.url) ?? "") ? [page.url] : []));
}

/** Fetched HTML pages, with why each is a priority page, as the content rubric chooses from them. */
function rubricCandidates(audited: PageArtifacts[], pages: AuditPageRun[]): RubricPage[] {
	return audited.flatMap((page, index) => {
		if (!isOk(page.html) || !page.parsed) return [];
		const h1 = page.parsed.headings.find((heading) => heading.level === 1)?.text ?? "";
		return [
			{
				url: page.url,
				priority: pages[index]?.priority ?? [],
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
): Promise<{ run: AuditRun; site: SiteArtifacts; fetcher: Fetcher }> {
	const fetchedAt = new Map<string, Date>();
	const fetcher = auditFetcher(budget, signal, options, (event) => {
		if (event.type !== "fetch") return;
		progress.requests = event.requestsUsed;
		if (!fetchedAt.has(event.url)) fetchedAt.set(event.url, new Date());
	});

	// Only HTTPS is fetched, so an http:// address is audited as its HTTPS site.
	const input = options.allowPrivateNetwork ? website : website.trim().replace(/^http:\/\//i, "https://");
	const resolved = await resolveHosts(fetcher, [input]);
	const host = resolved.find((entry) => entry.outcome === "site" || entry.outcome === "alias");
	if (!host?.finalOrigin) {
		const reason = resolved[0]?.error ?? "it didn't answer as a website";
		throw new SiteUnreachableError(`Couldn't reach ${website}: ${reason}.`);
	}

	const { focus } = rubric;
	// A re-check audits the fix's pages, on whichever of the site's hosts they were found, in place of the sample and cited pages.
	const citedPages = citedPriorityPages(
		focus ? focus.pages.map((url) => ({ url, citations: 1 })) : cited,
		host.finalOrigin,
		resolved.map((entry) => entry.host),
		focus ? RECHECK_PAGES : rubric.flow === "full" ? FULL_CITED_PAGES : QUICK_CITED_PAGES,
	);
	const site = await gatherSite({
		fetcher,
		origin: host.finalOrigin,
		homepage: host.homepage,
		priorityPages: citedPages.urls,
		pageLimit: focus ? 1 + citedPages.count : Math.min(budget.pages, QUICK_SAMPLED_PAGES + citedPages.count),
		userAgentToken: fetcher.robotsToken,
	});
	const aliases = resolved.filter((entry) => entry.outcome === "alias" && entry.finalOrigin === site.origin);
	const citedUrls = new Set(citedPages.urls);
	const upstream = [...reachChecks(site, aliases), ...readChecks(site), ...understandChecks(site)];

	const audited = site.pages.filter((page, index) => site.pages.findIndex((other) => other.url === page.url) === index);
	const pageResults = await googlePageChecks(site, audited, fetcher);
	const pages: AuditPageRun[] = audited.map((page, index) => ({
		...auditedPage(page, fetchedAt.get(page.html.requestedUrl) ?? new Date()),
		// gatherSite always puts the homepage first.
		priority: index === 0 ? ["homepage"] : !focus && citedUrls.has(page.url) ? ["cited"] : [],
	}));

	const [rubricResults, vitalsResults, localResults] = await Promise.all([
		rubric.call
			? judgeRubricPages(rubricCandidates(audited, pages), {
					flow: rubric.flow,
					services: rubric.services,
					call: rubric.call,
					signal,
					only: focus ? focusedUrls(audited, focus) : undefined,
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
		run: {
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
		},
		site,
		fetcher,
	};
}

function auditFetcher(
	budget: { requests: number; fetchUntil?: number },
	signal: AbortSignal,
	options: AuditRunOptions,
	onProgress: (event: AuditProgress) => void,
): Fetcher {
	return new Fetcher({
		requestLimit: budget.requests,
		fetchUntil: budget.fetchUntil,
		delayMs: options.delayMs ?? 1000,
		userAgent: DEFAULT_USER_AGENT,
		signal,
		allowPrivateNetwork: options.allowPrivateNetwork,
		onProgress,
	});
}

/** The vendor a test passed in, or the configured one, when the audit needs it at all. */
function vendor<T>(needed: boolean, given: T | null | undefined, configured: () => T | null): T | null {
	if (!needed) return null;
	return given === undefined ? configured() : given;
}

/** A re-check pays only for the vendor or LLM its check needs; the rest of its checks cost nothing to run. */
function vendors(options: AuditRunOptions, focus: SiteAuditFocus | null) {
	const needed = (...checkIds: string[]) => !focus || checkIds.includes(focus.checkId);
	return {
		call: vendor(needed(...RUBRIC_CHECKS), options.judge, anthropicJudgeCall),
		crux: vendor(needed("core-web-vitals"), options.crux, configuredCruxProvider),
		places: vendor(needed("nap-consistency", "gbp-website"), options.places, () =>
			process.env.GOOGLE_PLACES_API_KEY ? configuredPlacesProvider() : null,
		),
		readFacts: vendor(needed("facts-on-site"), options.readFacts, anthropicFactsReader),
		doorway: vendor(needed("doorway-risk"), options.doorway, anthropicDoorwayCall),
	};
}

export type SiteAuditOutcome = SiteAuditStatus | "continuing";

interface Slice {
	audit: SiteAudit;
	signal: AbortSignal;
	progress: { requests: number };
	options: AuditRunOptions;
}

/**
 * Everything a quick audit does, for the site's homepage, a sample of its pages and the ones engines
 * cite; or, for a re-check, the homepage and the fix's pages.
 */
async function auditSite(slice: Slice, fetchUntil: number | undefined) {
	const { audit, signal, progress, options } = slice;
	const services = await db
		.select({ name: subjectServices.name, jobs: subjectServices.jobs })
		.from(subjectServices)
		.where(eq(subjectServices.subjectId, audit.subjectId));
	const { call, crux, places, readFacts } = vendors(options, audit.focus);
	const [record, cited] = await Promise.all([
		loadLocalRecord(audit.subjectId, services),
		audit.focus ? [] : loadCitedUrls(audit.subjectId, audit.website),
	]);
	return auditWebsite(
		audit.website,
		{ requests: audit.requestsLimit - audit.requestsUsed, pages: audit.pagesPlanned, fetchUntil },
		cited,
		{ auditId: audit.id, flow: audit.flow, focus: audit.focus, services, call },
		{ auditId: audit.id, flow: audit.flow, crux },
		{ auditId: audit.id, subjectId: audit.subjectId, record, places, readFacts },
		signal,
		progress,
		options,
	);
}

async function runQuickAudit(slice: Slice): Promise<SiteAuditOutcome> {
	const { run } = await auditSite(slice, Date.now() + QUICK_AUDIT_BUDGET.fetchSeconds * 1000);
	const score = await completeSiteAudit(slice.audit.id, run);
	return score ? "complete" : "cancelled";
}

/**
 * A full audit's first job: audits the site as a quick audit does, then records every URL its
 * sitemaps list and its sampled pages link to, for the crawl. Stores both in one transaction, so
 * a job lost before then starts the audit over.
 */
async function startFullAudit(slice: Slice, fetchUntil: number): Promise<SiteAuditOutcome> {
	const { audit } = slice;
	const { run, site, fetcher } = await auditSite(slice, fetchUntil);
	const cap = audit.pagesPlanned * FRONTIER_PER_PAGE;
	const sitemap = run.blockedReason ? { urls: [] } : await walkSitemaps(fetcher, site.robots, site.origin, cap);

	const listed = new Set(sitemap.urls.flatMap((url) => crawlUrl(url, site.origin) ?? []));
	const sampled: FoundUrl[] = run.pages.map((page, index) => ({
		url: page.url,
		foundVia: "sample",
		depth: index === 0 ? 0 : 1,
		inSitemap: listed.has(crawlUrl(page.url, site.origin) ?? page.url),
	}));
	const found: FoundUrl[] = [
		...sitemap.urls.flatMap((url) => {
			const page = crawlUrl(url, site.origin);
			return page ? [{ url: page, foundVia: "sitemap" as const, depth: 1 }] : [];
		}),
		...site.pages.flatMap((page, index) => linksOn(page.parsed, site.origin, index === 0 ? 0 : 1)),
	];

	const stored = await db.transaction(async (tx) => {
		const locked = await lockRunningAudit(tx, audit.id);
		if (!locked) return false;
		const pageIds = await storeAuditPages(tx, locked, { pages: run.pages, results: run.results });
		const frontier = new CrawlFrontier(audit);
		await frontier.add(tx, sampled, pageIds);
		await frontier.add(tx, found);
		await updateCrawlProgress(tx, audit.id, audit.requestsUsed + fetcher.used);
		await tx
			.update(siteAudits)
			.set({ blocked: run.blockedReason !== null, blockedReason: run.blockedReason })
			.where(eq(siteAudits.id, audit.id));
		return true;
	});
	if (!stored) return "cancelled";
	// A site that keeps the audit out keeps the crawl out too.
	if (run.blockedReason) return finishFullAudit(slice, audit.requestsUsed + fetcher.used, run.blockedReason, null);
	return "continuing";
}

/**
 * Reads pages a doorway cluster's judge needs a second time, after the crawl: the crawl keeps only
 * signals, not text. Uses what's left of the audit's request budget, for at most a minute or so.
 */
function doorwayPageReader(slice: Slice, site: PageCheckSite | null, requestsUsed: number) {
	const remaining = slice.audit.requestsLimit - requestsUsed;
	let fetcher: Fetcher | null = null;
	const reader = async (url: string): Promise<ClusterPage | null> => {
		if (!site || remaining <= 0) return null;
		if (!fetcher) {
			fetcher = auditFetcher(
				{ requests: remaining, fetchUntil: Date.now() + DOORWAY_FETCH_SECONDS * 1000 },
				slice.signal,
				slice.options,
				() => {},
			);
			if (site.robots) fetcher.setRobots(site.origin, site.robots);
		}
		const fetched = await fetcher.get(url);
		if (!isOk(fetched) || !isHtmlResponse(fetched)) return null;
		const { title, text } = readPageText(fetched.body);
		return { url, title, text };
	};
	return { reader, used: () => fetcher?.used ?? 0 };
}

async function finishFullAudit(
	slice: Slice,
	requestsUsed: number,
	blocked: string | null,
	site: PageCheckSite | null,
): Promise<SiteAuditOutcome> {
	const auditId = slice.audit.id;
	const input = await siteWideInput(auditId);
	const pages = doorwayPageReader(slice, blocked ? null : site, requestsUsed);
	const doorway = await doorwayRisk({
		input,
		fetchPage: pages.reader,
		call: vendors(slice.options, slice.audit.focus).doorway,
		recordSpend: ({ model, costUsd }) =>
			recordAuditSpend(auditId, { kind: "llm", provider: "anthropic-api", model, costUsd }),
		signal: slice.signal,
	});
	const results = [...siteWideResults(input), doorway];
	const score = await completeSiteAudit(auditId, {
		requestsUsed: requestsUsed + pages.used(),
		blockedReason: blocked,
		pages: [],
		results,
	});
	return score ? "complete" : "cancelled";
}

/** A later job in a full audit's chain: crawls on from the pending URLs until the job's time is up. */
async function continueFullAudit(slice: Slice, fetchUntil: number): Promise<SiteAuditOutcome> {
	const { audit, signal, progress, options } = slice;
	const origin = await crawlOrigin(audit.id);
	if (!origin) throw new Error(`Full audit ${audit.id} has no crawl to take up.`);
	const requestsBefore = audit.requestsUsed;
	const fetcher = auditFetcher(
		{ requests: Math.max(1, audit.requestsLimit - requestsBefore), fetchUntil },
		signal,
		options,
		(event) => {
			if (event.type === "fetch") progress.requests = requestsBefore + event.requestsUsed;
		},
	);
	const site = await crawlRobots(fetcher, origin);
	const outcome = await crawlPages({ frontier: await CrawlFrontier.load(audit), site, fetcher, requestsBefore });
	if (outcome === "stopped") return "cancelled";
	if (outcome === "paused") return "continuing";
	return finishFullAudit(slice, requestsBefore + fetcher.used, audit.blockedReason, site);
}

async function runFullAudit(slice: Slice): Promise<SiteAuditOutcome> {
	const started = (await crawlOrigin(slice.audit.id)) !== null;
	const seconds = started ? (slice.options.sliceSeconds ?? FULL_AUDIT_SLICE_SECONDS) : FULL_AUDIT_SLICE_SECONDS;
	const fetchUntil = Date.now() + seconds * 1000;
	return started ? continueFullAudit(slice, fetchUntil) : startFullAudit(slice, fetchUntil);
}

/**
 * Runs a queued audit: a quick audit to the end, a full audit for one job's share of its crawl.
 * "continuing" means the full audit needs another job, which the caller sends. A cancel stops it
 * within `cancelPollMs`; a quick audit then stores nothing. A site that can't be reached fails
 * the audit without throwing; anything unexpected fails it and is rethrown.
 */
export async function runSiteAudit(auditId: string, options: AuditRunOptions = {}): Promise<SiteAuditOutcome | null> {
	const audit = await claimSiteAudit(auditId);
	if (!audit) return null;

	const controller = new AbortController();
	const progress = { requests: audit.requestsUsed };
	let polling: Promise<void> | null = null;
	const poll = setInterval(() => {
		polling ??= reportAuditProgress(auditId, progress.requests)
			.then((running) => {
				if (!running) controller.abort();
			})
			.catch((error) => console.error(`[site-audit] Couldn't check audit ${auditId} for a cancel:`, error))
			.finally(() => {
				polling = null;
			});
	}, options.cancelPollMs ?? CANCEL_POLL_MS);
	const stopPolling = async () => {
		clearInterval(poll);
		await polling;
	};

	let outcome: SiteAuditOutcome;
	try {
		const slice = { audit, signal: controller.signal, progress, options };
		outcome = audit.flow === "full" ? await runFullAudit(slice) : await runQuickAudit(slice);
	} catch (error) {
		await stopPolling();
		if (controller.signal.aborted) return "cancelled";
		const message = error instanceof Error ? error.message : String(error);
		const failed = await failSiteAudit(auditId, message);
		if (error instanceof SiteUnreachableError) return failed ? "failed" : "cancelled";
		throw error;
	}
	// A progress report still in flight would take the lease back after the release, and the next job couldn't claim the audit.
	await stopPolling();
	if (outcome === "continuing") await releaseSiteAudit(auditId);
	return outcome;
}
