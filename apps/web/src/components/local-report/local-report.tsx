import { IconAlertTriangle, IconCircleCheck, IconPoint } from "@tabler/icons-react";
import type { LocalReport } from "@workspace/service/local/report-pages";
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { MetricCards } from "@/components/local-metrics/metric-cards";
import { RateTable } from "@/components/local-metrics/rate-table";
import { PHRASING_LABELS } from "@/components/local-metrics/shared";
import { MentionTrendChart } from "@/components/local-metrics/trend-chart";
import { type Finding, keyFindings } from "@/lib/report-findings";
import { ReadinessSection } from "./readiness";
import {
	ActionsSection,
	ApproximationNote,
	CompetitionSection,
	EnginesSection,
	FactsSection,
	formatUtcDay,
	HeatMapsSection,
	Section,
	SourcesSection,
} from "./sections";

const DAY_MS = 86_400_000;

const TONE_ICON = {
	good: <IconCircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" />,
	bad: <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />,
	neutral: <IconPoint className="mt-0.5 size-4 shrink-0 text-muted-foreground" />,
} as const;

function Findings({ findings }: { findings: Finding[] }) {
	if (findings.length === 0) return null;
	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-base">Key Findings</CardTitle>
			</CardHeader>
			<CardContent>
				<ul className="space-y-2 text-sm">
					{findings.map((finding) => (
						<li key={finding.text} className="flex gap-2">
							{TONE_ICON[finding.tone]}
							{finding.text}
						</li>
					))}
				</ul>
			</CardContent>
		</Card>
	);
}

function HowToRead() {
	return (
		<Section title="How to Read This Report">
			<Card>
				<CardContent className="space-y-2 pt-6 text-sm text-muted-foreground">
					<p>
						Each question was put to AI engines from sample points across your service areas, and each answer was
						checked for your business and your competitors by Place ID, phone, website or name.
					</p>
					<p>
						Every rate comes with a 95% interval: with this many answers, the true rate is likely inside it. Fewer
						answers mean a wider interval.
					</p>
					<p>
						Mention rate, share of voice, position and sentiment are shown separately rather than blended into one
						score, so it&apos;s clear which one moved and how sure each figure is.
					</p>
					<p>
						Location tiers say how each answer was placed: T1 at the exact point, T2 through an exit in the city, T3
						through one in the state.
					</p>
					<ApproximationNote />
				</CardContent>
			</Card>
		</Section>
	);
}

/** A subject's local report as a shared link shows it; a prospect's reads as an audit. */
export function LocalReportView({ report }: { report: LocalReport }) {
	const lastDay = new Date(report.until.getTime() - DAY_MS);
	const areaName = (id: string) => report.areas.find((area) => area.id === id)?.name ?? "Removed Area";
	const isAudit = report.kind === "prospect";
	return (
		<div className="space-y-10">
			<header className="space-y-1 border-b pb-6">
				<p className="text-sm font-medium text-muted-foreground">
					{isAudit ? "AI Visibility Audit" : "AI Visibility Report"}
				</p>
				<h1 className="text-3xl font-semibold">{report.subject.name}</h1>
				<p className="text-sm text-muted-foreground">
					{formatUtcDay(report.since)} – {formatUtcDay(lastDay)}
					{report.areas.length > 0 && ` · ${report.areas.map((area) => area.name).join(", ")}`}
				</p>
			</header>

			{isAudit && <Findings findings={keyFindings(report)} />}

			{!report.metrics ? (
				<Card>
					<CardContent className="py-8 text-center text-sm text-muted-foreground">
						No service area has been set up yet, so there are no local answers to report.
					</CardContent>
				</Card>
			) : (
				<>
					<Section
						title="How Often AI Names You"
						description="Answers to local questions in your service areas, across every engine."
					>
						<MetricCards metrics={report.metrics} />
						<Card>
							<CardHeader>
								<CardTitle className="text-sm font-medium">Mention Rate by Week</CardTitle>
							</CardHeader>
							<CardContent>
								<MentionTrendChart weeks={report.metrics.trend} />
							</CardContent>
						</Card>
						<div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
							<RateTable title="By Area" dimension="Area" rows={report.metrics.byArea} label={areaName} />
							<RateTable
								title="By Phrasing"
								dimension="Phrasing"
								rows={report.metrics.byPhrasing}
								label={(key) => PHRASING_LABELS[key] ?? key}
							/>
						</div>
					</Section>
					<EnginesSection engines={report.engines} canaryWeeks={report.canaryWeeks} />
					<HeatMapsSection heatMaps={report.heatMaps} />
					<CompetitionSection competition={report.competition} subjectName={report.subject.name} />
					<SourcesSection sources={report.sources} gaps={report.gaps} />
				</>
			)}

			<FactsSection facts={report.facts} />
			{report.readiness && <ReadinessSection readiness={report.readiness} />}
			{report.actions && <ActionsSection actions={report.actions} />}
			<HowToRead />
		</div>
	);
}
