import { IconLayersSubtract, IconMapPin } from "@tabler/icons-react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { useState } from "react";
import { ALL_MODELS_VALUE, FilterBar, FilterTriggerButton } from "@/components/filter-bar";
import { GridHeatMapCard } from "@/components/local-metrics/heat-map";
import { MetricCards } from "@/components/local-metrics/metric-cards";
import { RateTable } from "@/components/local-metrics/rate-table";
import { EngineLabel, InfoTip, PHRASING_LABELS } from "@/components/local-metrics/shared";
import { MentionTrendChart } from "@/components/local-metrics/trend-chart";
import { FilterSection, PageHeader } from "@/components/page-header";
import { useBrandId } from "@/hooks/use-brand-id";
import { useBrand } from "@/hooks/use-brands";
import { useListFilters } from "@/hooks/use-list-filters";
import { useBrandParams } from "@/hooks/use-route-params";
import { TIER_LABELS } from "@/lib/fidelity-tiers";
import { pageHead } from "@/lib/route-head";
import { getLocalMetricsFn } from "@/server/local-metrics";

export const Route = createFileRoute("/_authed/app/org/$org/brand/$brand/local-visibility")({
	staticData: { crumb: "Local Visibility" },
	head: pageHead({
		description: "See how often AI answers in your service areas name you, with confidence intervals.",
	}),
	component: LocalVisibilityPage,
});

type Tier = "T1" | "T2" | "T3" | "T4" | "T5";
const TIERS: Tier[] = ["T1", "T2", "T3", "T4", "T5"];
const ALL_AREAS = "all";

type Result = Awaited<ReturnType<typeof getLocalMetricsFn>>;
type Metrics = NonNullable<Result["metrics"]>;

function AreaDropdown({
	areas,
	value,
	onChange,
}: {
	areas: { id: string; name: string }[];
	value: string | undefined;
	onChange: (areaId: string | undefined) => void;
}) {
	if (areas.length < 2) return null;
	const name = areas.find((area) => area.id === value)?.name ?? "All Areas";
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={<FilterTriggerButton icon={<IconMapPin className="size-3.5" />} label={name} active={Boolean(value)} />}
			/>
			<DropdownMenuContent align="start" className="w-56">
				<DropdownMenuRadioGroup
					value={value ?? ALL_AREAS}
					onValueChange={(next) => onChange(next === ALL_AREAS ? undefined : (next as string))}
				>
					<DropdownMenuRadioItem value={ALL_AREAS} className="cursor-pointer">
						All Areas
					</DropdownMenuRadioItem>
					{areas.map((area) => (
						<DropdownMenuRadioItem key={area.id} value={area.id} className="cursor-pointer">
							{area.name}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function TierDropdown({
	value,
	onChange,
}: {
	value: Tier[] | undefined;
	onChange: (tiers: Tier[] | undefined) => void;
}) {
	const selected = value ?? TIERS;
	const toggle = (tier: Tier) => {
		const next = selected.includes(tier) ? selected.filter((t) => t !== tier) : [...selected, tier];
		onChange(next.length === TIERS.length ? undefined : TIERS.filter((t) => next.includes(t)));
	};
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<FilterTriggerButton
						icon={<IconLayersSubtract className="size-3.5" />}
						label={value ? `Tiers ${value.join(", ") || "None"}` : "All Tiers"}
						active={Boolean(value)}
					/>
				}
			/>
			<DropdownMenuContent align="start" className="w-60">
				{TIERS.map((tier) => (
					<DropdownMenuCheckboxItem
						key={tier}
						checked={selected.includes(tier)}
						onCheckedChange={() => toggle(tier)}
						closeOnClick={false}
						className="cursor-pointer"
					>
						{TIER_LABELS[tier]}
					</DropdownMenuCheckboxItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function MetricsBody({ result }: { result: Result & { metrics: Metrics } }) {
	const { metrics, areas } = result;
	const areaName = (id: string) => areas.find((area) => area.id === id)?.name ?? "Removed Area";
	return (
		<div className="space-y-6">
			<MetricCards metrics={metrics} />
			<Card>
				<CardHeader>
					<CardTitle className="flex items-center gap-1.5 text-sm font-medium">
						Mention Rate by Week
						<InfoTip>
							The shaded band is each week&apos;s 95% interval. A dashed line marks a week whose mix of location tiers
							moved by 20 points or more from the week before, so its rate isn&apos;t measured the same way.
						</InfoTip>
					</CardTitle>
				</CardHeader>
				<CardContent>
					<MentionTrendChart weeks={metrics.trend} />
				</CardContent>
			</Card>
			<div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
				<RateTable
					title="By Engine"
					dimension="Engine"
					rows={metrics.byEngine}
					label={(model) => <EngineLabel model={model} />}
				/>
				<RateTable title="By Area" dimension="Area" rows={metrics.byArea} label={areaName} />
				<RateTable
					title="By Phrasing"
					dimension="Phrasing"
					rows={metrics.byPhrasing}
					label={(key) => PHRASING_LABELS[key] ?? key}
				/>
			</div>
		</div>
	);
}

function LocalVisibilityPage() {
	const brandId = useBrandId();
	const brandParams = useBrandParams();
	const { model, lookback, tags } = useListFilters();
	const { data: brand } = useBrand(brandId);
	const [areaId, setAreaId] = useState<string>();
	const [tiers, setTiers] = useState<Tier[]>();

	const filters = {
		areaId,
		lookback,
		tags: tags.length > 0 ? tags.join(",") : undefined,
		model: model === ALL_MODELS_VALUE ? undefined : model,
		tiers,
	};
	const { data, isLoading, error } = useQuery({
		queryKey: ["local-metrics", brandId, filters],
		queryFn: () => getLocalMetricsFn({ data: { brandId, ...filters } }),
		staleTime: 30_000,
		placeholderData: keepPreviousData,
	});

	const infoContent = (
		<>
			<p className="mb-2">
				Each figure comes from located answers: prompts run from sample points in your service areas, with businesses
				matched by Place ID, phone, website or the mention judge.
			</p>
			<p>
				The metrics are kept apart on purpose. A blended score would hide which one moved and how sure the figure is.
			</p>
		</>
	);

	return (
		<PageHeader
			title="Local Visibility"
			subtitle="How often AI answers in your service areas name you, and how sure each figure is."
			infoContent={infoContent}
		>
			<FilterSection>
				<FilterBar
					availableTags={data?.availableTags ?? []}
					trackedTargets={brand?.trackedTargets ?? []}
					showSearch={false}
					showModelSelector
					extraControls={
						<>
							<AreaDropdown areas={data?.areas ?? []} value={areaId} onChange={setAreaId} />
							<TierDropdown value={tiers} onChange={setTiers} />
						</>
					}
				/>
			</FilterSection>
			{isLoading && !data ? (
				<div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-4">
					{[0, 1, 2, 3].map((i) => (
						<Skeleton key={i} className="h-36 w-full" />
					))}
				</div>
			) : error || !data ? (
				<Card>
					<CardContent className="pt-6">
						<div className="rounded-md bg-red-50 p-3 text-sm text-red-600">
							Failed to load local metrics. Please try again.
						</div>
					</CardContent>
				</Card>
			) : !data.metrics ? (
				<Card>
					<CardContent className="py-8 text-center text-sm text-muted-foreground">
						Local metrics need a service area. Add one on the{" "}
						<Link to="/app/org/$org/brand/$brand/settings/service-areas" params={brandParams} className="underline">
							Service Areas
						</Link>{" "}
						page.
					</CardContent>
				</Card>
			) : (
				<div className="space-y-6">
					<MetricsBody result={{ ...data, metrics: data.metrics }} />
					<GridHeatMapCard brandId={brandId} filters={filters} />
				</div>
			)}
		</PageHeader>
	);
}
