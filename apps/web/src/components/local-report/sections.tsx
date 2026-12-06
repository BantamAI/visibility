import { IconExternalLink } from "@tabler/icons-react";
import { CATEGORY_CONFIG, type CitationCategory } from "@workspace/lib/citations/domain-categories";
import type { LocalReport, ReportAction } from "@workspace/service/local/report-pages";
import { Badge } from "@workspace/ui/components/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@workspace/ui/components/table";
import type { ReactNode } from "react";
import { SiteFixCheck } from "@/components/action-log/site-fix-check";
import { HeatMapLegend, HeatMapSvg } from "@/components/local-metrics/heat-map";
import { EngineLabel, InfoTip, IntervalBar, intervalText, pct, plural } from "@/components/local-metrics/shared";
import { TIER_LABELS } from "@/lib/fidelity-tiers";

type Tier = keyof LocalReport["engines"][number]["tiers"];
const TIERS: Tier[] = ["T1", "T2", "T3", "T4", "T5"];

export const formatUtcDay = (date: Date) =>
	date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

const formatIsoDay = (day: string) => formatUtcDay(new Date(`${day}T00:00:00Z`));

export function Section({
	title,
	description,
	children,
}: {
	title: string;
	description?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="space-y-4 break-inside-avoid-page">
			<div>
				<h2 className="text-lg font-semibold">{title}</h2>
				{description && <p className="text-sm text-muted-foreground">{description}</p>}
			</div>
			{children}
		</section>
	);
}

function RateCell({
	rate,
}: {
	rate: { successes: number; trials: number; rate: number | null; low: number | null; high: number | null };
}) {
	return (
		<div className="flex min-w-40 items-center gap-2">
			<IntervalBar interval={rate} />
			<span className="w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{intervalText(rate)}</span>
		</div>
	);
}

function CategoryBadge({ category }: { category: CitationCategory }) {
	const config = CATEGORY_CONFIG[category];
	return <Badge className={config?.badgeClass}>{config?.label ?? category}</Badge>;
}

export function ApproximationNote() {
	return (
		<p className="text-xs text-muted-foreground">
			<span className="font-medium">API approximation:</span> the engine&apos;s API was given an approximate location
			(T4), or the city was named in the question (T5). These answers approximate what someone nearby sees, but
			weren&apos;t asked from the place itself.
		</p>
	);
}

function TierMix({ tiers, approximation }: { tiers: Record<Tier, number>; approximation: boolean }) {
	const present = TIERS.filter((tier) => tiers[tier] > 0);
	return (
		<div className="space-y-1">
			{approximation && <Badge variant="outline">API Approximation</Badge>}
			<p className="text-xs text-muted-foreground">
				{present.map((tier) => `${TIER_LABELS[tier] ?? tier}: ${tiers[tier]}`).join(" · ")}
			</p>
		</div>
	);
}

function CanaryCell({ canary }: { canary: LocalReport["engines"][number]["canary"] }) {
	if (!canary) return <span className="text-xs text-muted-foreground">No canaries yet</span>;
	return (
		<div className="space-y-1 text-sm">
			<span className="tabular-nums">{pct(canary.rate)}</span>
			<span className="ml-1 text-xs text-muted-foreground tabular-nums">
				{canary.passed} of {canary.judged} judged
			</span>
			{canary.degraded && (
				<div>
					<Badge variant="destructive">Paused</Badge>
				</div>
			)}
		</div>
	);
}

export function EnginesSection({ engines, canaryWeeks }: { engines: LocalReport["engines"]; canaryWeeks: number }) {
	return (
		<Section
			title="By Engine"
			description="How often each engine named you, how its answers were located, and how reliably its route honors a location."
		>
			<Card>
				<CardContent className="pt-6">
					{engines.length === 0 ? (
						<p className="text-sm text-muted-foreground">No located answers in this period.</p>
					) : (
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Engine</TableHead>
									<TableHead className="text-right">Answers</TableHead>
									<TableHead className="text-right">Mention Rate</TableHead>
									<TableHead>95% Interval</TableHead>
									<TableHead>Location Tier</TableHead>
									<TableHead>
										<span className="flex items-center gap-1.5">
											Canary Pass Rate
											<InfoTip>
												Each week a canary asks the engine, through the same route, where the user is and which
												businesses are nearby. It passes when the answer puts the user in the right city or names
												businesses near the point. Over the last {canaryWeeks} finished weeks. A route that keeps
												failing is paused until it recovers.
											</InfoTip>
										</span>
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{engines.map((engine) => (
									<TableRow key={engine.model}>
										<TableCell className="font-medium">
											<EngineLabel model={engine.model} />
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{engine.mentionRate.trials.toLocaleString()}
										</TableCell>
										<TableCell className="text-right tabular-nums">{pct(engine.mentionRate.rate)}</TableCell>
										<TableCell>
											<RateCell rate={engine.mentionRate} />
										</TableCell>
										<TableCell>
											<TierMix tiers={engine.tiers} approximation={engine.approximation} />
										</TableCell>
										<TableCell>
											<CanaryCell canary={engine.canary} />
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					)}
				</CardContent>
			</Card>
			{engines.some((engine) => engine.tiers.T4 + engine.tiers.T5 > 0) && <ApproximationNote />}
		</Section>
	);
}

export function HeatMapsSection({ heatMaps }: { heatMaps: LocalReport["heatMaps"] }) {
	return (
		<Section
			title="Grid Maps"
			description="Each circle is a sample point. Its color is the share of answers there that name you; its number is your average position."
		>
			{heatMaps.length === 0 ? (
				<Card>
					<CardContent className="py-6 text-sm text-muted-foreground">
						No exact-point or city-exit scans in this period. Grid maps need a T1 or T2 route.
					</CardContent>
				</Card>
			) : (
				<>
					<div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
						{heatMaps.map(({ scan, points }) => (
							<Card key={scan.id}>
								<CardHeader>
									<CardTitle className="text-sm font-medium">{scan.prompt}</CardTitle>
									<CardDescription className="flex flex-wrap items-center gap-x-1.5">
										<EngineLabel model={scan.model} />· {scan.areaName ?? "Removed Area"} ·{" "}
										{TIER_LABELS[scan.fidelityTier]} · {formatUtcDay(scan.createdAt)}
									</CardDescription>
								</CardHeader>
								<CardContent>
									<HeatMapSvg points={points} />
								</CardContent>
							</Card>
						))}
					</div>
					<HeatMapLegend />
				</>
			)}
		</Section>
	);
}

export function CompetitionSection({
	competition,
	subjectName,
}: {
	competition: LocalReport["competition"];
	subjectName: string;
}) {
	return (
		<Section
			title="Competitors by Area"
			description="How often answers in each area name you and each competitor tracked there. Share of voice counts one mention per business per answer."
		>
			<div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
				{competition.map((area) => (
					<Card key={area.areaId}>
						<CardHeader>
							<CardTitle className="text-sm font-medium">{area.areaName}</CardTitle>
							<CardDescription>
								{area.mentionRate.trials === 0
									? "No answers in this period"
									: `Your share of voice: ${pct(area.shareOfVoice.share)} over ${plural(area.mentionRate.trials, "answer")}`}
							</CardDescription>
						</CardHeader>
						<CardContent>
							{area.competitors.length === 0 ? (
								<p className="text-sm text-muted-foreground">No competitors tracked here yet.</p>
							) : (
								<Table>
									<TableHeader>
										<TableRow>
											<TableHead>Business</TableHead>
											<TableHead className="text-right">Named In</TableHead>
											<TableHead className="text-right">Rate</TableHead>
											<TableHead>95% Interval</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										<TableRow className="bg-muted/40">
											<TableCell className="font-medium">{subjectName} (You)</TableCell>
											<TableCell className="text-right tabular-nums">{area.mentionRate.successes}</TableCell>
											<TableCell className="text-right tabular-nums">{pct(area.mentionRate.rate)}</TableCell>
											<TableCell>
												<RateCell rate={area.mentionRate} />
											</TableCell>
										</TableRow>
										{area.competitors.map((competitor) => (
											<TableRow key={competitor.name}>
												<TableCell>{competitor.name}</TableCell>
												<TableCell className="text-right tabular-nums">{competitor.mentions}</TableCell>
												<TableCell className="text-right tabular-nums">{pct(competitor.rate.rate)}</TableCell>
												<TableCell>
													<RateCell rate={competitor.rate} />
												</TableCell>
											</TableRow>
										))}
									</TableBody>
								</Table>
							)}
						</CardContent>
					</Card>
				))}
			</div>
		</Section>
	);
}

const engineNames = (engines: string[]) => (
	<span className="flex flex-wrap gap-x-3 gap-y-1">
		{engines.map((model) => (
			<EngineLabel key={model} model={model} />
		))}
	</span>
);

export function SourcesSection({ sources, gaps }: { sources: LocalReport["sources"]; gaps: LocalReport["gaps"] }) {
	return (
		<Section
			title="Sources and Gaps"
			description="The sites AI answers in your areas cite, and the ones they cite for your competitors but never for you."
		>
			<Card>
				<CardHeader>
					<CardTitle className="text-sm font-medium">Most Cited Sources</CardTitle>
				</CardHeader>
				<CardContent>
					{sources.length === 0 ? (
						<p className="text-sm text-muted-foreground">No sources cited in this period.</p>
					) : (
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Source</TableHead>
									<TableHead>Category</TableHead>
									<TableHead className="text-right">Answers</TableHead>
									<TableHead className="text-right">Naming You</TableHead>
									<TableHead>Engines</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{sources.map((source) => (
									<TableRow key={source.domain}>
										<TableCell className="font-medium">{source.domain}</TableCell>
										<TableCell>
											<CategoryBadge category={source.category} />
										</TableCell>
										<TableCell className="text-right tabular-nums">{source.runs}</TableCell>
										<TableCell className="text-right tabular-nums">{source.namingSubject}</TableCell>
										<TableCell>{engineNames(source.engines)}</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					)}
				</CardContent>
			</Card>
			{gaps.map((area) => (
				<Card key={area.areaId}>
					<CardHeader>
						<CardTitle className="text-sm font-medium">Gaps in {area.areaName}</CardTitle>
						<CardDescription>
							Ranked by answers citing the source × engines × competitors named alongside it.
						</CardDescription>
					</CardHeader>
					<CardContent>
						{area.trackedCompetitors === 0 ? (
							<p className="text-sm text-muted-foreground">
								No competitors tracked here yet, so there&apos;s nothing to compare.
							</p>
						) : area.gaps.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								No gaps: every source cited for a competitor here is also cited where you&apos;re named.
							</p>
						) : (
							<Table>
								<TableHeader>
									<TableRow>
										<TableHead>Source</TableHead>
										<TableHead>Category</TableHead>
										<TableHead className="text-right">Answers</TableHead>
										<TableHead>Engines</TableHead>
										<TableHead>Competitors Named</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{area.gaps.map((gap) => (
										<TableRow key={gap.domain}>
											<TableCell className="font-medium">{gap.domain}</TableCell>
											<TableCell>
												<CategoryBadge category={gap.category} />
											</TableCell>
											<TableCell className="text-right tabular-nums">{gap.runs}</TableCell>
											<TableCell>{engineNames(gap.engines)}</TableCell>
											<TableCell className="text-sm">
												{gap.competitors.map(({ name, runs }) => `${name} (${runs})`).join(", ")}
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						)}
					</CardContent>
				</Card>
			))}
		</Section>
	);
}

const FACT_LABELS: Record<string, string> = {
	hours: "Hours",
	phone: "Phone",
	service_area: "Service Area",
	service: "Services",
	licensed: "License",
	insured: "Insurance",
	status: "Open or Closed",
	price: "Prices",
};

const hostOf = (url: string) => {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return url;
	}
};

export function FactsSection({ facts }: { facts: LocalReport["facts"] }) {
	const { total } = facts;
	return (
		<Section
			title="Fact Mismatches"
			description={
				total.claims === 0
					? "No claims about your business in branded answers yet."
					: `${plural(total.claims, "claim")} in ${plural(facts.answers, "branded answer")}: ${total.mismatch} wrong, ${total.match} right, ${total.unverified} not on record to check.`
			}
		>
			{facts.mismatches.length === 0 ? (
				total.claims > 0 && (
					<Card>
						<CardContent className="py-6 text-sm text-muted-foreground">
							No answer got a fact on record wrong in this period.
						</CardContent>
					</Card>
				)
			) : (
				<div className="space-y-3">
					{facts.mismatches.map((claim) => (
						<Card key={`${claim.askedAt}|${claim.kind}|${claim.passage}`}>
							<CardContent className="grid gap-4 pt-6 md:grid-cols-[1fr_14rem]">
								<div className="space-y-3">
									<div className="flex flex-wrap items-center gap-2 text-sm">
										<Badge variant="destructive">{FACT_LABELS[claim.kind] ?? claim.kind}</Badge>
										<EngineLabel model={claim.model} />
										<span className="text-muted-foreground">
											{formatUtcDay(new Date(claim.askedAt))} · {TIER_LABELS[claim.tier] ?? claim.tier}
										</span>
									</div>
									<blockquote className="border-l-2 pl-3 text-sm italic">{claim.passage}</blockquote>
									<div className="grid gap-2 text-sm sm:grid-cols-2">
										<div>
											<p className="text-xs text-muted-foreground">Answer Says</p>
											<p className="font-medium">{claim.claimed}</p>
										</div>
										<div>
											<p className="text-xs text-muted-foreground">On Record</p>
											<p className="font-medium">{claim.onRecord}</p>
										</div>
									</div>
									<p className="text-xs text-muted-foreground">Asked: {claim.question}</p>
								</div>
								<div className="space-y-1">
									{claim.sources.length === 0 ? (
										<span className="text-sm text-muted-foreground">No sources cited</span>
									) : (
										<>
											{!claim.sources[0].inPassage && (
												<p className="text-xs text-muted-foreground">The answer cites:</p>
											)}
											{claim.sources.map((source) => (
												<a
													key={source.url}
													href={source.url}
													target="_blank"
													rel="noreferrer noopener"
													className="flex items-center gap-1 text-sm underline"
													title={source.title ?? source.url}
												>
													{hostOf(source.url)}
													<IconExternalLink className="size-3" />
												</a>
											))}
										</>
									)}
								</div>
							</CardContent>
						</Card>
					))}
				</div>
			)}
		</Section>
	);
}

const ACTION_KINDS: Record<ReportAction["kind"], string> = {
	opportunity: "Opportunity",
	citation_gap: "Citation Gap",
	fact_mismatch: "Wrong Fact",
	site_fix: "Site Fix",
};

const RECHECK: Record<ReportAction["recheckStatus"], string> = {
	waiting: "Re-check on",
	running: "Re-checking now",
	complete: "Re-checked",
	nothing_to_recheck: "No earlier answers to compare",
};

function ChangeLabel({ action }: { action: ReportAction }) {
	const { change } = action.comparison.overall;
	if (change === null) return null;
	if (change === "unclear") return <Badge variant="outline">No Clear Change</Badge>;
	const lowerIsBetter = action.comparison.metric === "fact_mismatch_rate";
	const better = (change === "up") !== lowerIsBetter;
	return (
		<Badge className={better ? "bg-emerald-600 text-white" : "bg-red-600 text-white"}>
			{change === "up" ? "Up" : "Down"}
		</Badge>
	);
}

function SideRate({ label, rate }: { label: string; rate: ReportAction["comparison"]["overall"]["before"] }) {
	return (
		<div className="space-y-1">
			<p className="text-xs text-muted-foreground">{label}</p>
			{rate.trials === 0 ? (
				<p className="text-xs text-muted-foreground">No answers yet</p>
			) : (
				<>
					<p className="text-sm">
						<span className="font-medium tabular-nums">{pct(rate.rate)}</span>{" "}
						<span className="text-xs tabular-nums text-muted-foreground">
							{intervalText(rate)} · {plural(rate.trials, "answer")}
						</span>
					</p>
					<IntervalBar interval={rate} />
				</>
			)}
		</div>
	);
}

export function ActionsSection({ actions }: { actions: ReportAction[] }) {
	return (
		<Section
			title="Actions Taken"
			description="What's been done, and how the same prompts answered on the same routes before and after. A change reads Up or Down only when the two 95% intervals don't overlap."
		>
			{actions.length === 0 ? (
				<Card>
					<CardContent className="py-6 text-sm text-muted-foreground">No actions logged yet.</CardContent>
				</Card>
			) : (
				<div className="space-y-3">
					{actions.map((action) => (
						<Card key={action.id}>
							<CardHeader>
								<CardTitle className="flex flex-wrap items-center gap-2 text-sm font-medium">
									{action.title}
									<Badge variant="secondary">{ACTION_KINDS[action.kind]}</Badge>
									<ChangeLabel action={action} />
								</CardTitle>
								<CardDescription>
									Done {formatIsoDay(action.doneOn)}
									{action.areaName && ` · ${action.areaName}`} · {RECHECK[action.recheckStatus]}
									{action.recheckStatus === "waiting" && ` ${formatIsoDay(action.recheckDueOn)}`}
								</CardDescription>
							</CardHeader>
							<CardContent className="space-y-3">
								{action.siteFix && <SiteFixCheck siteFix={action.siteFix} />}
								{action.prompts.length > 0 && (
									<>
										<p className="text-xs text-muted-foreground">
											{action.comparison.metric === "fact_mismatch_rate"
												? "Share of answers getting this fact wrong; lower is better."
												: action.siteFix
													? "Share of answers naming you, for the prompts whose answers cite these pages."
													: "Share of answers naming you."}
										</p>
										<div className="grid gap-4 sm:grid-cols-2">
											<SideRate label="Before" rate={action.comparison.overall.before} />
											<SideRate label="After" rate={action.comparison.overall.after} />
										</div>
									</>
								)}
							</CardContent>
						</Card>
					))}
				</div>
			)}
		</Section>
	);
}
