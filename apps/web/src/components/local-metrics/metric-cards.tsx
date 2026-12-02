import type { LocalMetrics } from "@workspace/service/local/local-metrics";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { TIER_LABELS } from "@/lib/fidelity-tiers";
import { InfoTip, IntervalBar, intervalText, pct, plural } from "./shared";

type Metrics = Pick<LocalMetrics, "mentionRate" | "shareOfVoice" | "position" | "sentiment" | "tiers">;

const TIERS = ["T1", "T2", "T3", "T4", "T5"] as const;

export function MentionRateCard({ metrics }: { metrics: Metrics }) {
	const rate = metrics.mentionRate;
	const tiers = TIERS.filter((tier) => metrics.tiers[tier] > 0);
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-1.5 text-sm font-medium">
					Mention Rate
					<InfoTip>
						The share of answers in your service areas that name you. The range is a Wilson 95% interval: with this many
						answers, the true rate is likely inside it. More answers narrow it.
					</InfoTip>
				</CardTitle>
				<CardDescription>
					{rate.trials === 0 ? "No answers in this period" : `Of ${plural(rate.trials, "answer")}`}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-3">
				<div className="flex items-baseline gap-3">
					<span className="text-3xl font-semibold tabular-nums">{pct(rate.rate)}</span>
					{rate.trials > 0 && (
						<span className="text-sm text-muted-foreground tabular-nums">95% interval {intervalText(rate)}</span>
					)}
				</div>
				<IntervalBar interval={rate} />
				{tiers.length > 0 && (
					<p className="text-xs text-muted-foreground">
						{tiers.map((tier) => `${TIER_LABELS[tier]}: ${metrics.tiers[tier]}`).join(" · ")}
					</p>
				)}
			</CardContent>
		</Card>
	);
}

export function ShareOfVoiceCard({ metrics }: { metrics: Metrics }) {
	const sov = metrics.shareOfVoice;
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-1.5 text-sm font-medium">
					Share of Voice
					<InfoTip>
						Your mentions over yours plus your tracked competitors&apos;, counting one per answer. Only competitors
						tracked in an answer&apos;s own area count.
					</InfoTip>
				</CardTitle>
				<CardDescription>{plural(sov.totalMentions, "mention")} in all</CardDescription>
			</CardHeader>
			<CardContent className="space-y-3">
				<span className="text-3xl font-semibold tabular-nums">{pct(sov.share)}</span>
				{sov.competitors.length > 0 && (
					<ul className="space-y-1 text-sm">
						{sov.competitors.slice(0, 5).map((competitor) => (
							<li key={competitor.name} className="flex justify-between gap-2">
								<span className="truncate">{competitor.name}</span>
								<span className="tabular-nums text-muted-foreground">{pct(competitor.share)}</span>
							</li>
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}

export function PositionCard({ metrics }: { metrics: Metrics }) {
	const { average, ranked, byCard } = metrics.position;
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-1.5 text-sm font-medium">
					Average Position
					<InfoTip>
						Where answers that name you place you. A business card&apos;s position counts when a card is matched to you;
						otherwise it&apos;s your rank among the tracked businesses the answer names. Lower is better.
					</InfoTip>
				</CardTitle>
				<CardDescription>
					{ranked === 0 ? "No answer ranks you" : `Over ${plural(ranked, "answer")}, ${byCard} by card`}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<span className="text-3xl font-semibold tabular-nums">{average === null ? "–" : average.toFixed(1)}</span>
			</CardContent>
		</Card>
	);
}

const SENTIMENTS = [
	{ key: "positive", label: "Positive", color: "bg-green-500" },
	{ key: "neutral", label: "Neutral", color: "bg-zinc-400" },
	{ key: "mixed", label: "Mixed", color: "bg-amber-500" },
	{ key: "negative", label: "Negative", color: "bg-red-500" },
] as const;

export function SentimentCard({ metrics }: { metrics: Metrics }) {
	const { judged, counts, positive } = metrics.sentiment;
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-1.5 text-sm font-medium">
					Sentiment
					<InfoTip>
						How answers that name you describe you, as the mention judge reads them. Answers that show you only as a
						card have no sentiment.
					</InfoTip>
				</CardTitle>
				<CardDescription>
					{judged === 0
						? "No answer judged yet"
						: `${pct(positive.rate)} positive (95% interval ${intervalText(positive)})`}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-3">
				{judged > 0 && (
					<div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
						{SENTIMENTS.map(({ key, color }) => (
							<div key={key} className={color} style={{ width: `${(counts[key] / judged) * 100}%` }} />
						))}
					</div>
				)}
				<ul className="grid grid-cols-2 gap-1 text-sm">
					{SENTIMENTS.map(({ key, label, color }) => (
						<li key={key} className="flex items-center gap-1.5">
							<span className={`size-2 rounded-full ${color}`} />
							{label}
							<span className="ml-auto tabular-nums text-muted-foreground">{counts[key]}</span>
						</li>
					))}
				</ul>
			</CardContent>
		</Card>
	);
}

/** Mention rate, share of voice, position and sentiment, each on its own (ADR-32). */
export function MetricCards({ metrics }: { metrics: Metrics }) {
	return (
		<div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-4">
			<MentionRateCard metrics={metrics} />
			<ShareOfVoiceCard metrics={metrics} />
			<PositionCard metrics={metrics} />
			<SentimentCard metrics={metrics} />
		</div>
	);
}
