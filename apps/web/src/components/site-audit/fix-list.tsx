import { IconChevronDown } from "@tabler/icons-react";
import type { Fix } from "@workspace/service/local/site-audit";
import { Badge } from "@workspace/ui/components/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@workspace/ui/components/collapsible";
import { formatDay, MarkSiteFixDone, useSiteFixDone } from "@/components/action-log/mark-done";
import { pct } from "@/components/local-metrics/shared";
import { CodeText, PRIORITY_LABELS, pathOf, SourceList, StatusBadge, TierBadge } from "./shared";

const EFFORT_LABELS: Record<Fix["effort"], string> = { S: "Small Fix", M: "Medium Fix", L: "Large Fix" };

function FixTemplates({ templates }: { templates: Fix["templates"] }) {
	if (templates.length === 0) {
		return <p className="text-sm text-muted-foreground">Affects the whole site.</p>;
	}
	return (
		<div className="space-y-2">
			{templates.map((template) => (
				<div key={template.pattern} className="space-y-1">
					<p className="font-mono text-xs">
						{template.layoutOf && !template.pattern.endsWith("/*") && (
							<span className="font-sans text-muted-foreground">Same layout as </span>
						)}
						{template.pattern}
						{template.pages.length > 1 && (
							<span className="font-sans text-muted-foreground"> · {template.pages.length} pages</span>
						)}
					</p>
					<ul className="space-y-0.5 pl-3 text-sm">
						{template.pages.map((page) => (
							<li key={page.url} className="flex flex-wrap items-center gap-2">
								<a
									href={page.url}
									target="_blank"
									rel="noreferrer"
									className="truncate underline underline-offset-2"
									title={page.url}
								>
									{pathOf(page.url)}
								</a>
								{page.status === "warn" && <span className="text-xs text-muted-foreground">warning</span>}
								{page.priority.map((reason) => (
									<Badge key={reason} variant="secondary" className="text-[11px]">
										{PRIORITY_LABELS[reason] ?? reason}
									</Badge>
								))}
							</li>
						))}
					</ul>
				</div>
			))}
		</div>
	);
}

/** The audit the fixes came from, so one can be marked done from it. */
export interface FixAudit {
	brandId: string;
	auditId: string;
	createdAt: string;
}

function FixRow({
	fix,
	position,
	isNew,
	audit,
}: {
	fix: Fix;
	position: number | null;
	isNew: boolean;
	audit: FixAudit;
}) {
	const done = useSiteFixDone(audit.brandId, fix.checkId, audit.createdAt);
	return (
		<Collapsible className="rounded-md border">
			<CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left hover:bg-muted/50">
				<span className="w-6 text-right text-sm tabular-nums text-muted-foreground">{position ?? "–"}</span>
				<span className="flex-1 space-y-1">
					<span className="block text-sm font-medium">{fix.title}</span>
					<span className="flex flex-wrap items-center gap-1.5">
						<StatusBadge status={fix.status} />
						<TierBadge tier={fix.tier} optional={fix.optional} />
						<Badge variant="outline">{EFFORT_LABELS[fix.effort]}</Badge>
						{fix.capsScore && <Badge variant="destructive">Holds Score at 40</Badge>}
						{isNew && <Badge variant="secondary">New Since Last Audit</Badge>}
						{done && (
							<Badge variant="outline" className="border-transparent bg-emerald-50 text-emerald-700">
								Done {formatDay(done.doneOn)}
							</Badge>
						)}
					</span>
				</span>
				<span className="text-right text-xs text-muted-foreground">
					<span className="block text-sm tabular-nums text-foreground">{pct(fix.affectedShare)}</span>
					of pages
				</span>
				<IconChevronDown className="size-4 text-muted-foreground transition-transform group-data-[panel-open]:rotate-180" />
			</CollapsibleTrigger>
			<CollapsibleContent className="space-y-3 border-t px-3 py-3 pl-12">
				<div className="flex items-start justify-between gap-3">
					<p className="text-sm">
						<CodeText text={fix.fix} />
					</p>
					<MarkSiteFixDone
						brandId={audit.brandId}
						auditId={audit.auditId}
						auditCreatedAt={audit.createdAt}
						checkId={fix.checkId}
						title={fix.title}
					/>
				</div>
				<FixTemplates templates={fix.templates} />
				<SourceList sources={fix.sources} />
			</CollapsibleContent>
		</Collapsible>
	);
}

/** Scored fixes in rank order, then optional ones, which don't move the score. */
export function FixList({
	fixes,
	newChecks,
	audit,
}: {
	fixes: readonly Fix[];
	newChecks: ReadonlySet<string>;
	audit: FixAudit;
}) {
	const scored = fixes.filter((fix) => !fix.optional);
	const optional = fixes.filter((fix) => fix.optional);
	if (fixes.length === 0) {
		return <p className="text-sm text-muted-foreground">Nothing to fix: every check that ran passed.</p>;
	}
	return (
		<div className="space-y-6">
			<div className="space-y-2">
				<p className="text-sm text-muted-foreground">
					Ranked by tier weight × share of pages affected ÷ effort, with priority pages counting double. Fixes for pages
					that share a URL pattern are grouped, since one template change usually fixes them all.
				</p>
				{scored.length === 0 ? (
					<p className="text-sm text-muted-foreground">No scored fixes.</p>
				) : (
					scored.map((fix, index) => (
						<FixRow key={fix.checkId} fix={fix} position={index + 1} isNew={newChecks.has(fix.checkId)} audit={audit} />
					))
				)}
			</div>
			{optional.length > 0 && (
				<div className="space-y-2">
					<h3 className="text-sm font-medium">Optional</h3>
					<p className="text-sm text-muted-foreground">
						These don&apos;t affect the score: Google ignores them, or the evidence for them isn&apos;t strong enough
						yet.
					</p>
					{optional.map((fix) => (
						<FixRow key={fix.checkId} fix={fix} position={null} isNew={newChecks.has(fix.checkId)} audit={audit} />
					))}
				</div>
			)}
		</div>
	);
}
