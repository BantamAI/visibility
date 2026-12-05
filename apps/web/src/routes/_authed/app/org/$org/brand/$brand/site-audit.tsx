import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { PageHeader } from "@/components/page-header";
import { WriteErrorMessage } from "@/components/write-error-message";
import { useBrandId } from "@/hooks/use-brand-id";
import { pageHead } from "@/lib/route-head";
import { useWriteErrorMessage } from "@/lib/write-errors";
import { cancelSiteAuditFn, getLatestSiteAuditFn, type LatestSiteAudit, startQuickAuditFn } from "@/server/site-audit";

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

const formatTime = (iso: string) =>
	new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function duration(audit: LatestSiteAudit): string | null {
	if (!audit.startedAt || !audit.completedAt) return null;
	const seconds = Math.round((Date.parse(audit.completedAt) - Date.parse(audit.startedAt)) / 1000);
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function Stat({ label, value }: { label: string; value: string }) {
	return (
		<div>
			<p className="text-xs text-muted-foreground">{label}</p>
			<p className="text-lg font-semibold tabular-nums">{value}</p>
		</div>
	);
}

function AuditResult({ audit }: { audit: LatestSiteAudit }) {
	if (audit.status === "failed") {
		return (
			<Alert variant="destructive">
				<AlertTitle>The Audit Didn&apos;t Finish</AlertTitle>
				<AlertDescription>{audit.error ?? "Something went wrong while auditing the site."}</AlertDescription>
			</Alert>
		);
	}
	if (audit.status !== "complete") return null;
	const checked = Math.round((audit.checkedShare ?? 0) * 100);
	return (
		<div className="space-y-4">
			<div className="grid grid-cols-2 gap-4 md:grid-cols-5">
				<Stat label="Score" value={audit.score === null ? "No Score" : `${audit.score}/100`} />
				<Stat label="Weight Checked" value={`${checked}%`} />
				<Stat label="Pages Audited" value={String(audit.pagesAudited)} />
				<Stat label="Requests" value={String(audit.requestsUsed)} />
				<Stat label="Cost" value={`$${audit.costUsd.toFixed(2)}`} />
			</div>
			<p className="text-sm text-muted-foreground">
				Quick audit, scorecard version {audit.scoredVersion ?? audit.catalogVersion}.{" "}
				{checked < 100 &&
					!audit.blocked &&
					"Checks that couldn't run, such as local checks without a Business Profile or Core Web Vitals without field data, don't count toward the score."}
			</p>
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
					<AlertTitle>Score Held at 40</AlertTitle>
					<AlertDescription>
						A Google requirement fails {audit.cap.reasons.includes("homepage") ? "on the homepage" : "across the site"},
						which can keep it out of Google Search: {audit.cap.checks.join(", ")}.
					</AlertDescription>
				</Alert>
			)}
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
				{audit.website} · started {formatTime(audit.startedAt ?? audit.createdAt)}
				{took && ` · took ${took}`}
			</span>
		</div>
	);
}

function QuickAuditCard({ brandId }: { brandId: string }) {
	const queryClient = useQueryClient();
	const writeError = useWriteErrorMessage();
	const latest = useQuery({
		queryKey: auditKey(brandId),
		queryFn: () => getLatestSiteAuditFn({ data: { brandId } }),
		refetchInterval: (query) => (isActive(query.state.data) ? 3000 : false),
	});
	const refresh = () => queryClient.invalidateQueries({ queryKey: auditKey(brandId) });
	const start = useMutation({
		mutationFn: () => startQuickAuditFn({ data: { brandId } }),
		onSuccess: refresh,
	});
	const cancel = useMutation({
		mutationFn: (auditId: string) => cancelSiteAuditFn({ data: { brandId, auditId } }),
		onSuccess: refresh,
	});
	const audit = latest.data;
	const active = isActive(audit);
	const failure = start.error ?? cancel.error;

	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-sm font-medium">Quick Audit</CardTitle>
				<CardDescription>
					Checks the homepage, a sample of pages and the pages AI answers cite against Google&apos;s requirements and
					recommendations, in a few minutes.
				</CardDescription>
				<CardAction>
					{active && audit ? (
						<Button
							variant="outline"
							className="cursor-pointer"
							disabled={cancel.isPending}
							onClick={() => cancel.mutate(audit.id)}
						>
							Cancel Audit
						</Button>
					) : (
						<Button
							className="cursor-pointer"
							disabled={start.isPending || latest.isLoading}
							onClick={() => start.mutate()}
						>
							Run Quick Audit
						</Button>
					)}
				</CardAction>
			</CardHeader>
			<CardContent className="space-y-4">
				{start.data?.error && <p className="text-sm text-destructive">{start.data.error}</p>}
				{failure && (
					<p className="text-sm text-destructive">
						<WriteErrorMessage message={writeError(failure, "Couldn't change the audit.")} />
					</p>
				)}
				{latest.isLoading ? (
					<Skeleton className="h-24 w-full" />
				) : !audit ? (
					<p className="text-sm text-muted-foreground">No audits yet.</p>
				) : (
					<>
						<AuditStatus audit={audit} />
						<AuditResult audit={audit} />
					</>
				)}
			</CardContent>
		</Card>
	);
}

function SiteAuditPage() {
	const brandId = useBrandId();
	return (
		<PageHeader title="Site Audit" subtitle="How ready this business's website is for Google Search and AI answers.">
			<QuickAuditCard brandId={brandId} />
		</PageHeader>
	);
}
