import type { FidelityTier, ModelConfig } from "@workspace/lib/providers";
import { estimateRunCostUsd } from "@workspace/lib/usage";
import type { SamplePointKind } from "../schema";

export interface RouteSpec {
	provider: string;
	tier: FidelityTier;
	/** City-level routes can't place a run at a grid point, so they take centroids only. */
	pointKinds: readonly SamplePointKind[];
	/**
	 * Whether its canary also asks "what city am I in?". Only AI Mode answers it: Google shows no
	 * overview for it, and Claude would only repeat the city our own system prompt gives it.
	 */
	cityProbe?: boolean;
}

/**
 * Best first, as SP5-L chose them (`docs/local/sp5-l-results.md`). An engine missing
 * here has no route below T5: it runs city-named prompts on centroids through
 * whichever provider is configured for it.
 */
export const ROUTING_TABLE: Readonly<Record<string, readonly RouteSpec[]>> = {
	"google-ai-mode": [
		{ provider: "dataforseo", tier: "T1", pointKinds: ["grid", "centroid"], cityProbe: true },
		{ provider: "cloro", tier: "T1", pointKinds: ["centroid"], cityProbe: true },
	],
	"google-ai-overview": [
		{ provider: "dataforseo", tier: "T1", pointKinds: ["grid", "centroid"] },
		{ provider: "searchapi", tier: "T1", pointKinds: ["grid", "centroid"] },
		{ provider: "cloro", tier: "T1", pointKinds: ["centroid"] },
	],
	claude: [{ provider: "anthropic-api", tier: "T4", pointKinds: ["centroid"] }],
};

const PROMPT_ONLY = { tier: "T5", pointKinds: ["centroid"], cityProbe: false } as const;

/** Measured in SP5-L, where the coarse per-provider estimate is far off. */
const MEASURED_COST_PER_RUN_USD: Readonly<Record<string, number>> = {
	"google-ai-mode:dataforseo": 0.004,
	"google-ai-overview:dataforseo": 0.004,
	"claude:anthropic-api": 0.04,
};

export function costPerRunUsd(config: ModelConfig): number | null {
	return (
		MEASURED_COST_PER_RUN_USD[`${config.model}:${config.provider}`] ??
		estimateRunCostUsd(config.provider, config.webSearch)
	);
}

export interface PlannerRoute {
	config: ModelConfig;
	tier: FidelityTier;
	pointKinds: readonly SamplePointKind[];
	cityProbe: boolean;
	costPerRunUsd: number | null;
}

/**
 * The one route an engine runs on: the best configured one. It never changes from run
 * to run, so an engine's results stay one measurement; a different route is a new series.
 */
export function routeFor(engine: string, targets: readonly ModelConfig[]): PlannerRoute | null {
	const configured = targets.filter((target) => target.model === engine);
	const located = (ROUTING_TABLE[engine] ?? []).flatMap((spec) =>
		configured
			.filter((config) => config.provider === spec.provider)
			.map((config) => ({ config, tier: spec.tier, pointKinds: spec.pointKinds, cityProbe: spec.cityProbe ?? false })),
	);
	const route = located[0] ?? configured.map((config) => ({ config, ...PROMPT_ONLY }))[0];
	return route ? { ...route, costPerRunUsd: costPerRunUsd(route.config) } : null;
}
