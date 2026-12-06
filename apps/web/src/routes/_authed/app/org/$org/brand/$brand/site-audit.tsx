import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { Progress } from "@workspace/ui/components/progress";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@workspace/ui/components/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@workspace/ui/components/tabs";
import { useEffect, useState } from "react";
import { InfoTip, pct } from "@/components/local-metrics/shared";
import { PageHeader } from "@/components/page-header";
import { AuditChanges, ScoreChange } from "@/components/site-audit/changes";
import { FixList } from "@/components/site-audit/fix-list";
import { PageGrid } from "@/components/site-audit/page-grid";
import { ResultDetail } from "@/components/site-audit/result-detail";
import { TIER_LABELS } from "@/components/site-audit/shared";
import { WriteErrorMessage } from "@/components/write-error-message";
import { useBrandId } from "@/hooks/use-brand-id";
import { pageHead } from "@/lib/route-head";
import { useWriteErrorMessage } from "@/lib/write-errors";
import {
	cancelSiteAuditFn,
	getLatestSiteAuditFn,
	getSiteAuditComparisonFn,
	getSiteAuditViewFn,
	type LatestSiteAudit,
	type SiteAuditComparison,
	startSiteAuditFn,
} from "@/server/site-audit";

export const Route = createFileRoute("/_authed/app/org/$org/brand/$brand/site-audit")({
	staticData: { crumb: "Site Audit" },
	head: pageHead({ description: "How ready this business's website is for Google Search and AI answers." }),
	component: SiteAuditPage,
});

const auditKey = (brandId: string) => ["site-audit", brandId] as const;

const isActive = (audit: LatestSiteAudit | null | undefined) =>
	audit?.status === "queued" || audit?.status === "running";

const STATUS_LABELS: Record<LatestSiteAudit["status"], string> = {
	queued: "Queued",
	running: "Running",
	complete: "Complete",
	failed: "Failed",
	cancelled: "Cancelled",
};

const FLOW_LABELS: Record<LatestSiteAudit["flow"], string> = { quick: "Quick Audit", full: "Full Audit" };

const SCORED_TIERS = ["G1", "G2", "E", "I"] as const;

const CAP_REASONS: Record<NonNullable<LatestSiteAudit["cap"]>["reasons"][number], string> = {
	homepage: "on the homepage",
	"priority-pages": "on more than 1 in 5 priority pages",
	site: "across the site",
};

const formatTime = (iso: string) =>
	new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const formatSeconds = (seconds: number) =>
	seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;

function duration(audit: LatestSiteAudit): string | null {
	if (!audit.startedAt || !audit.completedAt) return null;
	return formatSeconds(Math.round((Date.parse(audit.completedAt) - Date.parse(audit.startedAt)) / 1000));
}

function useNow(active: boolean) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!active) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [active]);
	return now;
}

function Stat({ label, value, info }: { label: string; value: string; info?: string }) {
	return (
		<div>
			<p className="flex items-center gap-1 text-xs text-muted-foreground">
				{label}
				{info && <InfoTip>{info}</InfoTip>}
			</p>
			<p className="text-lg font-semibold tabular-nums">{value}</p>
		</div>
	);
}

function AuditProgress({ audit }: { audit: LatestSiteAudit }) {
	const now = useNow(true);
	if (audit.status === "queued") {
		return <p className="text-sm text-muted-foreground">Waiting for a worker to start the audit.</p>;
	}
	const elapsed = audit.startedAt ? Math.max(0, Math.round((now - Date.parse(audit.startedAt)) / 1000)) : 0;
	if (audit.flow === "full") {
		const found = audit.crawl ? `, of ${audit.crawl.found.toLocaleString()} URLs found so far` : "";
		return (
			<div className="space-y-2">
				<Progress value={Math.round((audit.pagesAudited / audit.pagesPlanned) * 100)} />
				<p className="text-sm text-muted-foreground">
					{audit.pagesAudited.toLocaleString()} of up to {audit.pagesPlanned.toLocaleString()} pages audited{found} ·
					running for {formatSeconds(elapsed)}. The crawl waits at least a second between requests, so a large site
					takes up to two hours.
				</p>
			</div>
		);
	}
	return (
		<div className="space-y-2">
			<Progress value={Math.round((audit.requestsUsed / audit.requestsLimit) * 100)} />
			<p className="text-sm text-muted-foreground">
				{audit.requestsUsed} of {audit.requestsLimit} requests to the site · running for {formatSeconds(elapsed)}. Pages
				are fetched first, then judged, so the last stretch makes no requests.
			</p>
		</div>
	);
}

const SKIP_REASONS: Record<keyof NonNullable<LatestSiteAudit["crawl"]>["skipped"], string> = {
	"non-html": "not web pages",
	robots: "blocked for ChatSpyBot by robots.txt",
	translation: "translations, left for last",
	boilerplate: "legal or careers pages, left for last",
	"page-limit": "past the page limit",
	budget: "past the request budget",
	"crawl-delay": "left when robots.txt asked for too long a delay",
	"host-stopped": "left when the site stopped answering",
};

function CrawlSummary({ crawl }: { crawl: NonNullable<LatestSiteAudit["crawl"]> }) {
	const skipped = Object.entries(crawl.skipped) as [keyof typeof SKIP_REASONS, number][];
	return (
		<p className="text-sm text-muted-foreground">
			The crawl found {crawl.found.toLocaleString()} URLs on the site and audited {crawl.fetched.toLocaleString()}.
			{skipped.length > 0 &&
				` Skipped: ${skipped.map(([reason, urls]) => `${urls.toLocaleString()} ${SKIP_REASONS[reason]}`).join("; ")}.`}
		</p>
	);
}

function TierTable({ audit }: { audit: LatestSiteAudit }) {
	const tiers = audit.tierSubtotals;
	if (!tiers) return null;
	return (
		<Table>
			<TableHeader>
				<TableRow>
					<TableHead>Tier</TableHead>
					<TableHead className="text-right">Weight per Check</TableHead>
					<TableHead className="text-right">Score</TableHead>
					<TableHead className="text-right">Weight Checked</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{SCORED_TIERS.map((tier) => {
					const subtotal = tiers[tier];
					return (
						<TableRow key={tier}>
							<TableCell>
								<span className="font-mono text-xs">{tier}</span> {TIER_LABELS[tier]}
							</TableCell>
							<TableCell className="text-right tabular-nums">{audit.tierWeights[tier]}</TableCell>
							<TableCell className="text-right tabular-nums">
								{subtotal.checked === 0 ? "–" : pct(subtotal.earned / subtotal.checked)}
							</TableCell>
							<TableCell className="text-right tabular-nums">
								{subtotal.total === 0 ? "–" : pct(subtotal.checked / subtotal.total)}
							</TableCell>
						</TableRow>
					);
				})}
			</TableBody>
		</Table>
	);
}

function AuditScore({ audit, comparison }: { audit: LatestSiteAudit; comparison: SiteAuditComparison | null }) {
	const checked = audit.checkedShare ?? 0;
	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-end gap-x-8 gap-y-4">
				<div>
					<p className="text-xs text-muted-foreground">Readiness Score</p>
					<p className="text-4xl font-bold tabular-nums">
						{audit.score === null ? "No Score" : audit.score}
						{audit.score !== null && <span className="text-lg font-normal text-muted-foreground">/100</span>}
					</p>
					{comparison && <ScoreChange comparison={comparison} />}
				</div>
				<Stat
					label="Weight Checked"
					value={pct(checked)}
					info="The share of the scorecard's weight that has results. Checks that couldn't run, such as local checks without a Business Profile or Core Web Vitals without field data, don't count toward the score."
				/>
				<Stat
					label="Pages Audited"
					value={String(audit.pagesAudited)}
					info={audit.flow === "full" ? `Up to the page limit of ${audit.pagesPlanned}.` : undefined}
				/>
				<Stat label="Requests" value={String(audit.requestsUsed)} />
				<Stat label="Cost" value={`$${audit.costUsd.toFixed(2)}`} />
			</div>
			<p className="text-sm text-muted-foreground">
				{FLOW_LABELS[audit.flow]}, scorecard version {audit.scoredVersion ?? audit.catalogVersion}. Scores from
				different scorecard versions aren&apos;t comparable.
			</p>
			{audit.crawl && <CrawlSummary crawl={audit.crawl} />}
			{audit.blocked && (
				<Alert variant="destructive">
					<AlertTitle>The Site Blocked the Audit</AlertTitle>
					<AlertDescription>
						{audit.blockedReason ?? "The site kept the audit out."} What it couldn&apos;t check counts as failing.
					</AlertDescription>
				</Alert>
			)}
			{audit.cap && (
				<Alert>
					<AlertTitle>Score Held at {audit.cap.score}</AlertTitle>
					<AlertDescription>
						A Google requirement fails {audit.cap.reasons.map((reason) => CAP_REASONS[reason]).join(" and ")}, which can
						keep the site out of Google Search: {audit.cap.checks.join(", ")}.
					</AlertDescription>
				</Alert>
			)}
			<TierTable audit={audit} />
		</div>
	);
}

function AuditStatus({ audit }: { audit: LatestSiteAudit }) {
	const took = duration(audit);
	return (
		<div className="flex flex-wrap items-center gap-2 text-sm">
			<Badge variant={audit.status === "failed" ? "destructive" : isActive(audit) ? "secondary" : "outline"}>
				{STATUS_LABELS[audit.status]}
			</Badge>
			<span className="text-muted-foreground">
				{FLOW_LABELS[audit.flow]} of {audit.website} · started {formatTime(audit.startedAt ?? audit.createdAt)}
				{took && ` · took ${took}`}
			</span>
		</div>
	);
}

function RunButtons({
	audit,
	loading,
	onStart,
	onCancel,
	pending,
}: {
	audit: LatestSiteAudit | null | undefined;
	loading: boolean;
	onStart: (flow: LatestSiteAudit["flow"]) => void;
	onCancel: (auditId: string) => void;
	pending: boolean;
}) {
	if (audit && isActive(audit)) {
		return (
			<Button variant="outline" className="cursor-pointer" disabled={pending} onClick={() => onCancel(audit.id)}>
				Cancel Audit
			</Button>
		);
	}
	return (
		<div className="flex gap-2">
			<Button
				variant="outline"
				className="cursor-pointer"
				disabled={pending || loading}
				onClick={() => onStart("full")}
			>
				Run Full Audit
			</Button>
			<Button className="cursor-pointer" disabled={pending || loading} onClick={() => onStart("quick")}>
				Run Quick Audit
			</Button>
		</div>
	);
}

function AuditCard({
	brandId,
	audit,
	loading,
	comparison,
}: {
	brandId: string;
	audit: LatestSiteAudit | null | undefined;
	loading: boolean;
	comparison: SiteAuditComparison | null;
}) {
	const params = Route.useParams();
	const queryClient = useQueryClient();
	const writeError = useWriteErrorMessage();
	const refresh = () => queryClient.invalidateQueries({ queryKey: auditKey(brandId) });
	const start = useMutation({
		mutationFn: (flow: LatestSiteAudit["flow"]) => startSiteAuditFn({ data: { brandId, flow } }),
		onSuccess: refresh,
	});
	const cancel = useMutation({
		mutationFn: (auditId: string) => cancelSiteAuditFn({ data: { brandId, auditId } }),
		onSuccess: refresh,
	});
	const failure = start.error ?? cancel.error;

	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-sm font-medium">Latest Audit</CardTitle>
				<CardDescription>
					A quick audit checks the homepage, a sample of pages and the pages AI answers cite against Google&apos;s
					requirements and recommendations, in a few minutes. A full audit also crawls the rest of the site, up to the{" "}
					<Link to="/app/org/$org/brand/$brand/settings/site-audit" params={params} className="underline">
						page limit
					</Link>
					.
				</CardDescription>
				<CardAction>
					<RunButtons
						audit={audit}
						loading={loading}
						onStart={(flow) => start.mutate(flow)}
						onCancel={(auditId) => cancel.mutate(auditId)}
						pending={start.isPending || cancel.isPending}
					/>
				</CardAction>
			</CardHeader>
			<CardContent className="space-y-4">
				{start.data?.error && <p className="text-sm text-destructive">{start.data.error}</p>}
				{failure && (
					<p className="text-sm text-destructive">
						<WriteErrorMessage message={writeError(failure, "Couldn't change the audit.")} />
					</p>
				)}
				{loading ? (
					<Skeleton className="h-24 w-full" />
				) : !audit ? (
					<p className="text-sm text-muted-foreground">No audits yet.</p>
				) : (
					<>
						<AuditStatus audit={audit} />
						{isActive(audit) && <AuditProgress audit={audit} />}
						{audit.status === "failed" && (
							<Alert variant="destructive">
								<AlertTitle>The Audit Didn&apos;t Finish</AlertTitle>
								<AlertDescription>{audit.error ?? "Something went wrong while auditing the site."}</AlertDescription>
							</Alert>
						)}
						{audit.status === "complete" && <AuditScore audit={audit} comparison={comparison} />}
					</>
				)}
			</CardContent>
		</Card>
	);
}

function AuditFindings({
	brandId,
	auditId,
	auditCreatedAt,
	comparison,
}: {
	brandId: string;
	auditId: string;
	auditCreatedAt: string;
	comparison: SiteAuditComparison | null;
}) {
	const view = useQuery({
		queryKey: ["site-audit-view", auditId],
		queryFn: () => getSiteAuditViewFn({ data: { brandId, auditId } }),
	});
	if (view.isLoading) return <Skeleton className="h-64 w-full" />;
	if (!view.data) return null;
	const { fixes, pages, siteResults } = view.data;
	return (
		<Card>
			<CardContent>
				<Tabs defaultValue="fixes">
					<TabsList>
						<TabsTrigger value="fixes">Fixes ({fixes.filter((fix) => !fix.optional).length})</TabsTrigger>
						<TabsTrigger value="pages">Pages ({pages.length})</TabsTrigger>
						<TabsTrigger value="site">Site-Wide Checks ({siteResults.length})</TabsTrigger>
					</TabsList>
					<TabsContent value="fixes" className="pt-4">
						<FixList
							fixes={fixes}
							newChecks={new Set(comparison?.diff?.new.map((check) => check.id))}
							audit={{ brandId, auditId, createdAt: auditCreatedAt }}
						/>
					</TabsContent>
					<TabsContent value="pages" className="pt-4">
						<PageGrid brandId={brandId} auditId={auditId} view={view.data} />
					</TabsContent>
					<TabsContent value="site" className="space-y-2 pt-4">
						{siteResults.length === 0 ? (
							<p className="text-sm text-muted-foreground">No site-wide checks ran.</p>
						) : (
							siteResults.map((result) => <ResultDetail key={result.id} result={result} />)
						)}
					</TabsContent>
				</Tabs>
			</CardContent>
		</Card>
	);
}

function SiteAuditPage() {
	const brandId = useBrandId();
	const latest = useQuery({
		queryKey: auditKey(brandId),
		queryFn: () => getLatestSiteAuditFn({ data: { brandId } }),
		refetchInterval: (query) => (isActive(query.state.data) ? 3000 : false),
	});
	const audit = latest.data;
	const completeId = audit?.status === "complete" ? audit.id : null;
	const comparison = useQuery({
		queryKey: ["site-audit-comparison", completeId],
		queryFn: () => getSiteAuditComparisonFn({ data: { brandId, auditId: completeId as string } }),
		enabled: completeId !== null,
	});
	const changes = completeId ? (comparison.data ?? null) : null;
	return (
		<PageHeader title="Site Audit" subtitle="How ready this business's website is for Google Search and AI answers.">
			<div className="space-y-4">
				<AuditCard brandId={brandId} audit={audit} loading={latest.isLoading} comparison={changes} />
				{changes && <AuditChanges comparison={changes} />}
				{completeId && audit && (
					<AuditFindings brandId={brandId} auditId={completeId} auditCreatedAt={audit.createdAt} comparison={changes} />
				)}
			</div>
		</PageHeader>
	);
}
