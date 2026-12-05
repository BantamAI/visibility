import { IconArrowDown, IconArrowUp } from "@tabler/icons-react";
import type { CheckChanges } from "@workspace/service/local/site-audit";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { cn } from "@workspace/ui/lib/utils";
import { plural } from "@/components/local-metrics/shared";
import type { SiteAuditComparison } from "@/server/site-audit";
import { pathOf, STATUS_LABELS, TierBadge } from "./shared";

const formatDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

const countOf = (checks: readonly CheckChanges[]) => checks.reduce((total, check) => total + check.changes.length, 0);

/** The score's change since the last comparable audit, as an arrow and the points gained or lost. */
export function ScoreChange({ comparison }: { comparison: SiteAuditComparison }) {
	const change = comparison.scoreChange;
	if (change === null) return null;
	const Icon = change > 0 ? IconArrowUp : IconArrowDown;
	return (
		<p
			className={cn(
				"flex items-center gap-1 text-sm",
				change > 0 ? "text-emerald-700" : change < 0 ? "text-red-700" : "text-muted-foreground",
			)}
		>
			{change !== 0 && <Icon className="size-4" aria-hidden />}
			{change === 0 ? "No change" : `${change > 0 ? "+" : "−"}${Math.abs(change)}`} since{" "}
			{formatDay(comparison.previous.completedAt)}
		</p>
	);
}

function ChangeGroup({
	title,
	description,
	checks,
	tone,
	showStatus,
}: {
	title: string;
	description: string;
	checks: readonly CheckChanges[];
	tone: string;
	showStatus?: boolean;
}) {
	return (
		<div className="space-y-2">
			<div>
				<h3 className={cn("text-sm font-medium", tone)}>
					{title} ({countOf(checks)})
				</h3>
				<p className="text-xs text-muted-foreground">{description}</p>
			</div>
			{checks.length === 0 ? (
				<p className="text-sm text-muted-foreground">None.</p>
			) : (
				<ul className="space-y-2">
					{checks.map((check) => (
						<li key={check.id} className="space-y-0.5 text-sm">
							<p className="flex items-center gap-2">
								<span className="font-medium">{check.title}</span>
								<TierBadge tier={check.tier} optional={check.optional} />
							</p>
							<ul className="pl-3 text-muted-foreground">
								{check.changes.map((change) => (
									<li key={change.pageUrl ?? "site"} className="truncate">
										{change.pageUrl === null ? "Whole site" : pathOf(change.pageUrl)}
										{showStatus && change.before !== change.after && (
											<>
												{" "}
												· {STATUS_LABELS[change.before]} → {STATUS_LABELS[change.after]}
											</>
										)}
									</li>
								))}
							</ul>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

export function AuditChanges({ comparison }: { comparison: SiteAuditComparison }) {
	const { previous, diff } = comparison;
	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-sm font-medium">Since the Last Audit</CardTitle>
				<CardDescription>
					Compared with the audit completed {formatDay(previous.completedAt)}
					{previous.score !== null && `, which scored ${previous.score}`}.
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				{!diff ? (
					<p className="text-sm text-muted-foreground">
						That audit ran under scorecard version {previous.catalogVersion}, whose checks differ, so the two can&apos;t
						be compared.
					</p>
				) : (
					<>
						<div className="grid gap-6 md:grid-cols-3">
							<ChangeGroup
								title="Fixed"
								description="Failing or warning last time, passing now."
								checks={diff.fixed}
								tone="text-emerald-700"
							/>
							<ChangeGroup
								title="New"
								description="Passing last time, failing or warning now."
								checks={diff.new}
								tone="text-red-700"
							/>
							<ChangeGroup
								title="Still Open"
								description="Failing or warning in both audits."
								checks={diff.open}
								tone="text-foreground"
								showStatus
							/>
						</div>
						{diff.uncompared > 0 && (
							<p className="text-xs text-muted-foreground">
								{plural(diff.uncompared, "problem")} couldn&apos;t be compared because the page or check wasn&apos;t
								checked in both audits. Quick audits sample pages, so the sample can change between runs.
							</p>
						)}
					</>
				)}
			</CardContent>
		</Card>
	);
}
