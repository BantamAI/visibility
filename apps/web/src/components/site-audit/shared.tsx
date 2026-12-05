import { IconAlertTriangle, IconCheck, IconInfoCircle, IconMinus, IconX } from "@tabler/icons-react";
import type { AuditResultView, CheckSource, CheckTier } from "@workspace/service/local/site-audit";
import { Badge } from "@workspace/ui/components/badge";
import { cn } from "@workspace/ui/lib/utils";

export type ResultStatus = AuditResultView["status"];

export const STATUS_LABELS: Record<ResultStatus, string> = {
	fail: "Fail",
	warn: "Warning",
	pass: "Pass",
	info: "Info",
	not_checked: "Not Checked",
};

const STATUS_STYLES: Record<ResultStatus, { icon: typeof IconCheck; className: string }> = {
	fail: { icon: IconX, className: "bg-red-100 text-red-700" },
	warn: { icon: IconAlertTriangle, className: "bg-amber-100 text-amber-700" },
	pass: { icon: IconCheck, className: "bg-emerald-100 text-emerald-700" },
	info: { icon: IconInfoCircle, className: "bg-sky-100 text-sky-700" },
	not_checked: { icon: IconMinus, className: "bg-muted text-muted-foreground" },
};

export function StatusIcon({ status, className }: { status: ResultStatus; className?: string }) {
	const { icon: Icon, className: tone } = STATUS_STYLES[status];
	return (
		<span className={cn("inline-flex size-5 items-center justify-center rounded", tone, className)}>
			<Icon className="size-3.5" aria-hidden />
			<span className="sr-only">{STATUS_LABELS[status]}</span>
		</span>
	);
}

export function StatusBadge({ status }: { status: ResultStatus }) {
	return (
		<Badge variant="outline" className={cn("border-transparent", STATUS_STYLES[status].className)}>
			{STATUS_LABELS[status]}
		</Badge>
	);
}

export const TIER_LABELS: Record<CheckTier, string> = {
	G1: "Google Requirement",
	G2: "Google Recommendation",
	E: "Answer Engine Guidance",
	I: "Industry Practice",
	O: "Optional",
};

export function TierBadge({ tier, optional }: { tier: CheckTier; optional: boolean }) {
	const label = optional && tier !== "O" ? `${tier} · Not Scored` : tier;
	return (
		<Badge variant="outline" title={TIER_LABELS[tier]} className="font-mono text-[11px]">
			{label}
		</Badge>
	);
}

/** Catalog text marks code with backticks, such as `noindex`. */
export function CodeText({ text }: { text: string }) {
	let offset = 0;
	const parts = text.split(/(`[^`]+`)/).map((part) => {
		const start = offset;
		offset += part.length;
		return { part, start };
	});
	return (
		<>
			{parts.map(({ part, start }) =>
				part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
					<code key={start} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
						{part.slice(1, -1)}
					</code>
				) : (
					<span key={start}>{part}</span>
				),
			)}
		</>
	);
}

const PUBLISHER_LABELS: Record<CheckSource["publisher"], string> = {
	google: "Google",
	engine: "Answer Engine",
	standard: "Standard",
	research: "Research",
};

export function SourceList({ sources }: { sources: readonly CheckSource[] }) {
	if (sources.length === 0) return null;
	return (
		<div className="space-y-1">
			<p className="text-xs font-medium text-muted-foreground">Sources</p>
			<ul className="space-y-1 text-sm">
				{sources.map((source) => (
					<li key={source.url}>
						<a href={source.url} target="_blank" rel="noreferrer" className="underline underline-offset-2">
							{source.title}
						</a>
						<span className="text-xs text-muted-foreground">
							{" "}
							· {PUBLISHER_LABELS[source.publisher]} · verified {source.verified}
						</span>
					</li>
				))}
			</ul>
		</div>
	);
}

export const pathOf = (url: string) => {
	try {
		const parsed = new URL(url);
		return `${parsed.pathname}${parsed.search}` || "/";
	} catch {
		return url;
	}
};

export const PRIORITY_LABELS: Record<string, string> = {
	homepage: "Homepage",
	cited: "Cited in Answers",
	"losing-service": "Service Losing Prompts",
	"search-console": "Top in Search Console",
};
