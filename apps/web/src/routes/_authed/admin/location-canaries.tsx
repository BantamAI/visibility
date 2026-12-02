import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Badge } from "@workspace/ui/components/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@workspace/ui/components/table";
import { TIER_LABELS } from "@/lib/fidelity-tiers";
import { pageHead } from "@/lib/route-head";
import { getLocationCanariesFn } from "@/server/location-canaries";

export const Route = createFileRoute("/_authed/admin/location-canaries")({
	staticData: { crumb: "Location Canaries" },
	head: pageHead({ description: "Each route's weekly canary pass rate, and routes paused as degraded." }),
	component: LocationCanariesPage,
});

type Report = Awaited<ReturnType<typeof getLocationCanariesFn>>;
type Canary = Report["recent"][number];

const usd = (value: number) => `$${value.toFixed(value < 1 ? 3 : 2)}`;
const percent = (rate: number) => `${Math.round(rate * 100)}%`;

function weekLabel(weekStart: string): string {
	return new Date(`${weekStart}T00:00:00Z`).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
		timeZone: "UTC",
	});
}

function LocationCanariesPage() {
	const { data, isLoading } = useQuery({
		queryKey: ["location-canaries"],
		queryFn: () => getLocationCanariesFn(),
		refetchInterval: 60_000,
	});

	return (
		<div className="space-y-6">
			<div>
				<h1 className="font-semibold text-2xl">Location Canaries</h1>
				<p className="text-muted-foreground">
					Every week, each located route a subject runs asks a "near me" question, and on Google AI Mode "what city am
					I in?", from the central city of each of the subject's areas. A canary passes when the answer puts the user
					in that city, or when the businesses it names lie, at the median, within the area's radius.
				</p>
			</div>
			{isLoading || !data ? (
				<p className="text-muted-foreground">Loading...</p>
			) : (
				<>
					<RoutesCard report={data} />
					<RecentCard canaries={data.recent} />
				</>
			)}
		</div>
	);
}

function RoutesCard({ report }: { report: Report }) {
	const { degradedBelow, degradedAfterWeeks } = report;
	return (
		<Card>
			<CardHeader>
				<CardTitle>Routes</CardTitle>
				<CardDescription>
					Pass rate of the canaries that could be judged, with how many there were. A route under{" "}
					{percent(degradedBelow)} for {degradedAfterWeeks} finished weeks in a row is degraded: its engine makes no
					located runs for any subject until a week at or above {percent(degradedBelow)}. Canaries keep running on it
					meanwhile. This month's canaries have cost {usd(report.spentThisMonthUsd)} of the {usd(report.budgetUsd)}{" "}
					budget; past it, no new canaries start until next month.
				</CardDescription>
			</CardHeader>
			<CardContent>
				{report.routes.length === 0 ? (
					<p className="text-muted-foreground">No canary has run yet. They start with a subject's enabled schedule.</p>
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Engine</TableHead>
								<TableHead>Route</TableHead>
								<TableHead>Status</TableHead>
								{report.weekStarts.map((week, i) => (
									<TableHead key={week} className="text-right">
										{i === report.weekStarts.length - 1 ? "This Week" : weekLabel(week)}
									</TableHead>
								))}
							</TableRow>
						</TableHeader>
						<TableBody>
							{report.routes.map((route) => (
								<TableRow key={route.key}>
									<TableCell>{route.engine}</TableCell>
									<TableCell>{route.provider}</TableCell>
									<TableCell>
										{route.degraded ? (
											<span className="space-x-2">
												<Badge variant="destructive">Degraded</Badge>
												{route.degradedSince && (
													<span className="text-muted-foreground text-sm">since {weekLabel(route.degradedSince)}</span>
												)}
											</span>
										) : (
											<Badge variant="secondary">Healthy</Badge>
										)}
									</TableCell>
									{route.weeks.map((week, i) => (
										<TableCell key={report.weekStarts[i]} className="text-right">
											{!week ? (
												<span className="text-muted-foreground">—</span>
											) : week.rate === null ? (
												<span className="text-muted-foreground">None judged ({week.checks})</span>
											) : (
												<span className={week.rate < degradedBelow ? "text-destructive" : undefined}>
													{percent(week.rate)} ({week.judged})
												</span>
											)}
										</TableCell>
									))}
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</CardContent>
		</Card>
	);
}

function VerdictBadge({ canary }: { canary: Canary }) {
	if (canary.status === "pending") return <Badge variant="secondary">Running</Badge>;
	if (canary.status === "failed") return <Badge variant="outline">Failed</Badge>;
	if (canary.verdict === "pass") return <Badge variant="default">Pass</Badge>;
	if (canary.verdict === "fail") return <Badge variant="destructive">Fail</Badge>;
	return <Badge variant="outline">Unjudged</Badge>;
}

function cityCheck(canary: Canary): string {
	if (canary.cityMatch === true) return "Right city";
	if (canary.cityMatch === false) return "Other city or none";
	return "—";
}

function distanceCheck(canary: Canary): string {
	if (canary.medianMiles === null) {
		return canary.businessesNamed ? `None of ${canary.businessesNamed} placed` : "No businesses";
	}
	return `${canary.medianMiles.toFixed(1)} of ${canary.radiusMiles.toFixed(1)} mi (${canary.businessesPlaced} placed)`;
}

function RecentCard({ canaries }: { canaries: Canary[] }) {
	if (canaries.length === 0) return null;
	return (
		<Card>
			<CardHeader>
				<CardTitle>Recent Canaries</CardTitle>
				<CardDescription>
					The city check reads the answer to "what city am I in?". The distance is the median from the point to the
					businesses the "near me" answer names, placed by the vendor or found on Google, against the area's radius.
					Failed canaries count as neither a pass nor a fail.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Started</TableHead>
							<TableHead>Subject</TableHead>
							<TableHead>From</TableHead>
							<TableHead>Route</TableHead>
							<TableHead>Result</TableHead>
							<TableHead>City</TableHead>
							<TableHead>Distance</TableHead>
							<TableHead className="text-right">Cost</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{canaries.map((canary) => (
							<TableRow key={canary.id}>
								<TableCell className="whitespace-nowrap">{new Date(canary.createdAt).toLocaleString()}</TableCell>
								<TableCell>{canary.subjectName}</TableCell>
								<TableCell>
									{canary.city ?? "Unnamed point"}{" "}
									<span className="text-muted-foreground">({canary.areaName ?? "Removed area"})</span>
								</TableCell>
								<TableCell>
									{canary.engine} <span className="text-muted-foreground">via {canary.provider}</span>
									<div className="text-muted-foreground text-xs">{TIER_LABELS[canary.tier] ?? canary.tier}</div>
								</TableCell>
								<TableCell>
									<VerdictBadge canary={canary} />
									{canary.lastError && canary.status !== "complete" && (
										<div className="max-w-64 truncate text-muted-foreground text-xs" title={canary.lastError}>
											{canary.lastError}
										</div>
									)}
								</TableCell>
								<TableCell className="max-w-48 truncate" title={canary.probeAnswer ?? undefined}>
									{cityCheck(canary)}
								</TableCell>
								<TableCell>{distanceCheck(canary)}</TableCell>
								<TableCell className="text-right">{usd(canary.costUsd)}</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</CardContent>
		</Card>
	);
}
