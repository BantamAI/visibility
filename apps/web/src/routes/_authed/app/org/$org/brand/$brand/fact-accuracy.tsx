import { IconExternalLink } from "@tabler/icons-react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { getModelMeta } from "@workspace/config/models";
import { actionItemKey } from "@workspace/service/local/action-log/keys";
import type { CheckedClaim, FactKind, FactTally } from "@workspace/service/local/fact-accuracy";
import { ModelIcon } from "@workspace/ui/brand/model-icon";
import { Badge } from "@workspace/ui/components/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@workspace/ui/components/table";
import { useState } from "react";
import { MarkDone } from "@/components/action-log/mark-done";
import { ALL_MODELS_VALUE, FilterBar } from "@/components/filter-bar";
import { InfoTip, plural } from "@/components/local-metrics/shared";
import { FilterSection, PageHeader } from "@/components/page-header";
import { useBrandId } from "@/hooks/use-brand-id";
import { useBrand } from "@/hooks/use-brands";
import { useListFilters } from "@/hooks/use-list-filters";
import { useBrandParams } from "@/hooks/use-route-params";
import { TIER_LABELS } from "@/lib/fidelity-tiers";
import { pageHead } from "@/lib/route-head";
import { getFactAccuracyFn } from "@/server/fact-accuracy";

export const Route = createFileRoute("/_authed/app/org/$org/brand/$brand/fact-accuracy")({
	staticData: { crumb: "Fact Accuracy" },
	head: pageHead({ description: "What AI answers say about your business, checked against your facts." }),
	component: FactAccuracyPage,
});

const KIND_LABELS: Record<FactKind, string> = {
	hours: "Hours",
	phone: "Phone",
	service_area: "Service Area",
	service: "Services",
	licensed: "License",
	insured: "Insurance",
	status: "Open or Closed",
	price: "Prices",
};

/** Shown beside each unverified kind: where the fact that would settle it is entered. */
const KIND_FACT: Record<FactKind, string> = {
	hours: "hours",
	phone: "phones",
	service_area: "service areas",
	service: "services",
	licensed: "licensing",
	insured: "insurance",
	status: "status",
	price: "prices",
};

function EngineLabel({ model }: { model: string }) {
	const { label, iconId } = getModelMeta(model);
	return (
		<span className="flex items-center gap-1.5">
			<ModelIcon iconId={iconId} className="size-3.5" />
			{label}
		</span>
	);
}

const hostOf = (url: string) => {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return url;
	}
};

function Sources({ claim }: { claim: CheckedClaim }) {
	if (claim.sources.length === 0) return <span className="text-muted-foreground">No sources cited</span>;
	return (
		<div className="space-y-1">
			{!claim.sources[0].inPassage && <p className="text-muted-foreground text-xs">The answer cites:</p>}
			{claim.sources.map((source) => (
				<a
					key={source.url}
					href={source.url}
					target="_blank"
					rel="noreferrer"
					className="flex items-center gap-1 text-sm underline"
					title={source.title ?? source.url}
				>
					{hostOf(source.url)}
					<IconExternalLink className="size-3" />
				</a>
			))}
		</div>
	);
}

/** Marking a wrong fact done covers every answer that makes the same claim, so all their prompts re-run. */
function MismatchCard({ claim, brandId, promptIds }: { claim: CheckedClaim; brandId: string; promptIds: string[] }) {
	return (
		<Card>
			<CardContent className="grid gap-4 pt-6 md:grid-cols-[1fr_16rem]">
				<div className="space-y-3">
					<div className="flex flex-wrap items-center gap-2 text-sm">
						<Badge variant="destructive">{KIND_LABELS[claim.kind]}</Badge>
						<EngineLabel model={claim.model} />
						<span className="text-muted-foreground">
							{new Date(claim.askedAt).toLocaleDateString()} · {TIER_LABELS[claim.tier] ?? claim.tier}
						</span>
						<span className="ml-auto">
							<MarkDone
								brandId={brandId}
								item={{ kind: "fact_mismatch", factKind: claim.kind, claimed: claim.claimed }}
								promptIds={promptIds}
								label={`Correcting the wrong ${KIND_LABELS[claim.kind].toLowerCase()} claim "${claim.claimed}"`}
							/>
						</span>
					</div>
					<blockquote className="border-l-2 pl-3 text-sm italic">{claim.passage}</blockquote>
					<div className="grid gap-2 text-sm sm:grid-cols-2">
						<div>
							<p className="text-muted-foreground text-xs">Answer Says</p>
							<p className="font-medium">{claim.claimed}</p>
						</div>
						<div>
							<p className="text-muted-foreground text-xs">On Record</p>
							<p className="font-medium">{claim.onRecord}</p>
						</div>
					</div>
					<p className="text-muted-foreground text-xs">Asked: {claim.question}</p>
				</div>
				<Sources claim={claim} />
			</CardContent>
		</Card>
	);
}

function TallyCard({ title, value, of, tip }: { title: string; value: number; of: number; tip: string }) {
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-1.5 text-sm font-medium">
					{title}
					<InfoTip>{tip}</InfoTip>
				</CardTitle>
				<CardDescription>{of === 0 ? "No claims in this period" : `Of ${plural(of, "claim")}`}</CardDescription>
			</CardHeader>
			<CardContent>
				<span className="text-3xl font-semibold tabular-nums">{value}</span>
			</CardContent>
		</Card>
	);
}

function TallyTable<K extends string>({
	title,
	dimension,
	rows,
	label,
}: {
	title: string;
	dimension: string;
	rows: (FactTally & { key: K })[];
	label: (key: K) => React.ReactNode;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-sm font-medium">{title}</CardTitle>
			</CardHeader>
			<CardContent>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>{dimension}</TableHead>
							<TableHead className="text-right">Claims</TableHead>
							<TableHead className="text-right">Mismatches</TableHead>
							<TableHead className="text-right">Unverified</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{rows.map((row) => (
							<TableRow key={row.key}>
								<TableCell>{label(row.key)}</TableCell>
								<TableCell className="text-right tabular-nums">{row.claims}</TableCell>
								<TableCell className="text-right tabular-nums">{row.mismatch}</TableCell>
								<TableCell className="text-right tabular-nums">{row.unverified}</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</CardContent>
		</Card>
	);
}

function ClaimRows({ claims }: { claims: CheckedClaim[] }) {
	return (
		<Table>
			<TableHeader>
				<TableRow>
					<TableHead>Kind</TableHead>
					<TableHead>Engine</TableHead>
					<TableHead>Passage</TableHead>
					<TableHead>Answer Says</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{claims.map((claim) => (
					<TableRow key={`${claim.runId}-${claim.passage}-${claim.claimed}`}>
						<TableCell>{KIND_LABELS[claim.kind]}</TableCell>
						<TableCell>
							<EngineLabel model={claim.model} />
						</TableCell>
						<TableCell className="max-w-md whitespace-normal italic">{claim.passage}</TableCell>
						<TableCell className="whitespace-normal">{claim.claimed}</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

type Result = Awaited<ReturnType<typeof getFactAccuracyFn>>;

const claimKey = (claim: CheckedClaim) =>
	actionItemKey({ kind: "fact_mismatch", factKind: claim.kind, claimed: claim.claimed });

function ReportBody({ result, brandId }: { result: Result; brandId: string }) {
	const brandParams = useBrandParams();
	const [showMatches, setShowMatches] = useState(false);
	const { report } = result;
	const mismatches = report.claims.filter(({ verdict }) => verdict === "mismatch");
	const unverified = report.claims.filter(({ verdict }) => verdict === "unverified");
	const matches = report.claims.filter(({ verdict }) => verdict === "match");
	const missingFacts = [...new Set(unverified.map(({ kind }) => KIND_FACT[kind]))];

	if (report.answers === 0) {
		return (
			<Card>
				<CardContent className="py-8 text-center text-sm text-muted-foreground">
					No answers to branded prompts have been checked in this period. The branded prompts come from the{" "}
					<Link to="/app/org/$org/brand/$brand/settings/local-prompts" params={brandParams} className="underline">
						Local Prompts
					</Link>{" "}
					page, and each answer is checked within a few minutes of its run.
				</CardContent>
			</Card>
		);
	}

	return (
		<div className="space-y-6">
			<div className="grid grid-cols-1 gap-6 md:grid-cols-3">
				<TallyCard
					title="Mismatches"
					value={report.total.mismatch}
					of={report.total.claims}
					tip="Claims your facts contradict: a wrong phone, wrong hours, a service you don't offer."
				/>
				<TallyCard
					title="Unverified"
					value={report.total.unverified}
					of={report.total.claims}
					tip="Claims about something your facts don't cover yet. Enter the fact and they're checked."
				/>
				<TallyCard
					title="Correct"
					value={report.total.match}
					of={report.total.claims}
					tip="Claims your facts agree with."
				/>
			</div>
			<p className="text-muted-foreground text-sm">
				From {plural(report.answers, "answer")} to branded prompts, checked against{" "}
				{report.source === "facts-api" ? "the platform's facts" : "the facts entered on"}{" "}
				<Link to="/app/org/$org/brand/$brand/settings/business-facts" params={brandParams} className="underline">
					Business Facts
				</Link>
				.
			</p>

			<div className="space-y-3">
				<h2 className="text-lg font-semibold">Mismatches</h2>
				{mismatches.length === 0 ? (
					<p className="text-muted-foreground text-sm">No answer in this period contradicts your facts.</p>
				) : (
					mismatches.map((claim) => (
						<MismatchCard
							key={`${claim.runId}-${claim.passage}-${claim.claimed}`}
							claim={claim}
							brandId={brandId}
							promptIds={[
								...new Set(
									mismatches.filter((other) => claimKey(other) === claimKey(claim)).map(({ promptId }) => promptId),
								),
							]}
						/>
					))
				)}
			</div>

			{unverified.length > 0 && (
				<Card>
					<CardHeader>
						<CardTitle className="text-sm font-medium">Unverified Claims</CardTitle>
						<CardDescription>
							Enter {missingFacts.join(", ")} on{" "}
							<Link to="/app/org/$org/brand/$brand/settings/business-facts" params={brandParams} className="underline">
								Business Facts
							</Link>{" "}
							to check these.
						</CardDescription>
					</CardHeader>
					<CardContent>
						<ClaimRows claims={unverified} />
					</CardContent>
				</Card>
			)}

			<div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
				<TallyTable
					title="By Engine"
					dimension="Engine"
					rows={report.byModel.map(({ model, ...counts }) => ({ key: model, ...counts }))}
					label={(model) => <EngineLabel model={model} />}
				/>
				<TallyTable
					title="By Kind"
					dimension="Kind"
					rows={report.byKind.map(({ kind, ...counts }) => ({ key: kind, ...counts }))}
					label={(kind) => KIND_LABELS[kind]}
				/>
			</div>

			{matches.length > 0 && (
				<Card>
					<CardHeader>
						<CardTitle className="text-sm font-medium">Correct Claims</CardTitle>
						<CardDescription>
							<button type="button" className="underline" onClick={() => setShowMatches(!showMatches)}>
								{showMatches ? "Hide" : `Show ${plural(matches.length, "claim")}`}
							</button>
						</CardDescription>
					</CardHeader>
					{showMatches && (
						<CardContent>
							<ClaimRows claims={matches} />
						</CardContent>
					)}
				</Card>
			)}
		</div>
	);
}

function FactAccuracyPage() {
	const brandId = useBrandId();
	const brandParams = useBrandParams();
	const { model, lookback, tags } = useListFilters();
	const { data: brand } = useBrand(brandId);
	const filters = {
		lookback,
		tags: tags.length > 0 ? tags.join(",") : undefined,
		model: model === ALL_MODELS_VALUE ? undefined : model,
	};
	const { data, isLoading, error } = useQuery({
		queryKey: ["fact-accuracy", brandId, filters],
		queryFn: () => getFactAccuracyFn({ data: { brandId, ...filters } }),
		staleTime: 30_000,
		placeholderData: keepPreviousData,
	});

	return (
		<PageHeader
			title="Fact Accuracy"
			subtitle="What AI answers to branded prompts say about you, checked against your facts."
			infoContent={
				<p>
					Each answer to a branded prompt, such as &quot;Is your business licensed?&quot;, is read for claims about your
					hours, phone, service area, services, licensing, insurance, whether you&apos;re open and your prices. Each
					claim is checked against your current facts, so correcting a fact rechecks every answer.
				</p>
			}
		>
			<FilterSection>
				<FilterBar
					availableTags={data?.availableTags ?? []}
					trackedTargets={brand?.trackedTargets ?? []}
					showSearch={false}
					showModelSelector
				/>
			</FilterSection>
			{isLoading && !data ? (
				<div className="grid grid-cols-1 gap-6 md:grid-cols-3">
					{[0, 1, 2].map((i) => (
						<Skeleton key={i} className="h-32 w-full" />
					))}
				</div>
			) : error || !data ? (
				<Card>
					<CardContent className="pt-6">
						<div className="rounded-md bg-red-50 p-3 text-sm text-red-600">
							Failed to load fact accuracy. Please try again.
						</div>
					</CardContent>
				</Card>
			) : !data.hasAreas ? (
				<Card>
					<CardContent className="py-8 text-center text-sm text-muted-foreground">
						Fact accuracy needs a service area. Add one on the{" "}
						<Link to="/app/org/$org/brand/$brand/settings/service-areas" params={brandParams} className="underline">
							Service Areas
						</Link>{" "}
						page.
					</CardContent>
				</Card>
			) : (
				<ReportBody result={data} brandId={brandId} />
			)}
		</PageHeader>
	);
}
