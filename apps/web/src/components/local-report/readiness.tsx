import { Link } from "@tanstack/react-router";
import type { ReportFix, ReportReadiness } from "@workspace/service/local/report-pages";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert";
import { Badge } from "@workspace/ui/components/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@workspace/ui/components/table";
import { pct } from "@/components/local-metrics/shared";
import { CodeText, pathOf, StatusBadge, TierBadge } from "@/components/site-audit/shared";
import { formatUtcDay, Section } from "./sections";

const FLOW_LABELS: Record<ReportReadiness["flow"], string> = { quick: "Quick Audit", full: "Full Audit" };

const CAP_REASONS: Record<NonNullable<ReportReadiness["cap"]>["reasons"][number], string> = {
	homepage: "on the homepage",
	"priority-pages": "on more than 1 in 5 priority pages",
	site: "across the site",
};

const EFFORT_LABELS: Record<ReportFix["effort"], string> = { S: "Small Fix", M: "Medium Fix", L: "Large Fix" };

function Score({ readiness }: { readiness: ReportReadiness }) {
	return (
		<Card>
			<CardContent className="space-y-4">
				<div className="flex flex-wrap items-end gap-x-10 gap-y-4">
					<div>
						<p className="text-xs text-muted-foreground">Readiness Score</p>
						<p className="text-4xl font-bold tabular-nums">
							{readiness.score === null ? "No Score" : readiness.score}
							{readiness.score !== null && <span className="text-lg font-normal text-muted-foreground">/100</span>}
						</p>
					</div>
					<div>
						<p className="text-xs text-muted-foreground">Weight Checked</p>
						<p className="text-lg font-semibold tabular-nums">{pct(readiness.checkedShare)}</p>
					</div>
					<div>
						<p className="text-xs text-muted-foreground">Pages Audited</p>
						<p className="text-lg font-semibold tabular-nums">{readiness.pagesAudited}</p>
					</div>
				</div>
				<p className="text-sm text-muted-foreground">
					{FLOW_LABELS[readiness.flow]} of {formatUtcDay(readiness.completedAt)}
					{readiness.scorecardVersion !== null && `, scorecard version ${readiness.scorecardVersion}`}. Weight checked
					is the share of the scorecard the audit could check; checks that couldn&apos;t run don&apos;t count toward the
					score.
				</p>
				{readiness.blocked && (
					<Alert variant="destructive">
						<AlertTitle>The Site Blocked the Audit</AlertTitle>
						<AlertDescription>
							{readiness.blockedReason ?? "The site kept the audit out."} What it couldn&apos;t check counts as failing.
						</AlertDescription>
					</Alert>
				)}
				{readiness.cap && (
					<Alert>
						<AlertTitle>Score Held at {readiness.cap.score}</AlertTitle>
						<AlertDescription>
							A Google requirement fails {readiness.cap.reasons.map((reason) => CAP_REASONS[reason]).join(" and ")},
							which can keep the site out of Google Search: {readiness.cap.checks.join(", ")}.
						</AlertDescription>
					</Alert>
				)}
			</CardContent>
		</Card>
	);
}

const PATHS_SHOWN = 3;

function fixReach(fix: ReportFix) {
	const paths = fix.templates.flatMap((template) => template.pages.map((page) => pathOf(page.url)));
	if (paths.length === 0) return "The whole site";
	const more = paths.length - PATHS_SHOWN;
	return `${paths.slice(0, PATHS_SHOWN).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

function TopFixes({ fixes }: { fixes: ReportFix[] }) {
	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-base">Top Fixes</CardTitle>
			</CardHeader>
			<CardContent>
				{fixes.length === 0 ? (
					<p className="text-sm text-muted-foreground">Nothing to fix: every scored check that ran passed.</p>
				) : (
					<ol className="space-y-4">
						{fixes.map((fix, index) => (
							<li key={fix.checkId} className="flex gap-3">
								<span className="w-5 shrink-0 text-right text-sm tabular-nums text-muted-foreground">{index + 1}</span>
								<div className="space-y-1">
									<p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
										{fix.title}
										<StatusBadge status={fix.status} />
										<TierBadge tier={fix.tier} optional={fix.optional} />
										<Badge variant="outline">{EFFORT_LABELS[fix.effort]}</Badge>
									</p>
									<p className="text-sm">
										<CodeText text={fix.fix} />
									</p>
									<p className="text-xs text-muted-foreground">{fixReach(fix)}</p>
								</div>
							</li>
						))}
					</ol>
				)}
			</CardContent>
		</Card>
	);
}

function Trend({ points }: { points: NonNullable<ReportReadiness["trend"]> }) {
	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-base">Score by Audit</CardTitle>
			</CardHeader>
			<CardContent>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Audit</TableHead>
							<TableHead className="text-right">Score</TableHead>
							<TableHead className="text-right">Change</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{points.map((point, index) => {
							const change = index === 0 ? null : point.score - points[index - 1].score;
							return (
								<TableRow key={point.completedAt.toISOString()}>
									<TableCell>{formatUtcDay(point.completedAt)}</TableCell>
									<TableCell className="text-right tabular-nums">{point.score}</TableCell>
									<TableCell className="text-right tabular-nums text-muted-foreground">
										{change === null ? "–" : change > 0 ? `+${change}` : change}
									</TableCell>
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			</CardContent>
		</Card>
	);
}

function Fixed({ fixed }: { fixed: ReportReadiness["fixed"] }) {
	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-base">
					{fixed ? `Fixed Since ${formatUtcDay(fixed.since)}` : "Fixes Completed"}
				</CardTitle>
			</CardHeader>
			<CardContent>
				{!fixed ? (
					<p className="text-sm text-muted-foreground">
						This is the first audit of its kind, so there&apos;s nothing to compare it with yet.
					</p>
				) : fixed.checks.length === 0 ? (
					<p className="text-sm text-muted-foreground">No problems from that audit pass yet.</p>
				) : (
					<ul className="space-y-2 text-sm">
						{fixed.checks.map((check) => (
							<li key={check.id}>
								<span className="font-medium">{check.title}</span>
								<span className="text-muted-foreground">
									{" "}
									·{" "}
									{check.changes
										.map((change) => (change.pageUrl === null ? "whole site" : pathOf(change.pageUrl)))
										.join(", ")}
								</span>
							</li>
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}

/** The site readiness audit, kept apart from the visibility figures: it scores the site, not the answers (ADR-34). */
export function ReadinessSection({ readiness }: { readiness: ReportReadiness }) {
	return (
		<Section
			title="Site Readiness"
			description={
				<>
					How well your website follows Google&apos;s and other answer engines&apos; published guidance. It scores the
					site itself, so it stands apart from the figures above and isn&apos;t combined with them.{" "}
					<Link to="/methodology/site-readiness" className="underline underline-offset-2">
						How the score works
					</Link>
				</>
			}
		>
			<Score readiness={readiness} />
			{readiness.topFixes && <TopFixes fixes={readiness.topFixes} />}
			{readiness.trend && (
				<div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
					<Trend points={readiness.trend} />
					<Fixed fixed={readiness.fixed} />
				</div>
			)}
		</Section>
	);
}
