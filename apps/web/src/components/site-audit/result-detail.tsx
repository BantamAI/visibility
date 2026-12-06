import type { SiteAuditEvidence } from "@workspace/service/local/schema";
import type { AuditResultView } from "@workspace/service/local/site-audit";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@workspace/ui/components/collapsible";
import { CodeText, pathOf, SourceList, StatusBadge, StatusIcon, TierBadge } from "./shared";

const MAX_PAGES = 10;

function PageList({ pages }: { pages: readonly string[] }) {
	const shown = pages.slice(0, MAX_PAGES);
	return (
		<ul className="space-y-0.5 text-sm">
			{shown.map((url) => (
				<li key={url} className="truncate">
					<a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-2" title={url}>
						{pathOf(url)}
					</a>
				</li>
			))}
			{pages.length > shown.length && <li className="text-muted-foreground">and {pages.length - shown.length} more</li>}
		</ul>
	);
}

const MAX_GROUPS = 10;

function DuplicateGroups({ groups }: { groups: NonNullable<SiteAuditEvidence["duplicates"]> }) {
	const shown = groups.slice(0, MAX_GROUPS);
	return (
		<ul className="space-y-2 text-sm">
			{shown.map((group) => (
				<li key={group.pages.join(" ")} className="space-y-0.5">
					<p className="text-xs text-muted-foreground">
						{group.kind === "exact"
							? `${group.pages.length} pages with the same main text`
							: `${group.pages.length} pages sharing at least ${Math.round(group.similarity * 100)}% of their main text`}
					</p>
					<PageList pages={group.pages} />
				</li>
			))}
			{groups.length > shown.length && (
				<li className="text-muted-foreground">and {groups.length - shown.length} more groups</li>
			)}
		</ul>
	);
}

const DOORWAY_OUTCOMES: Record<NonNullable<SiteAuditEvidence["doorways"]>[number]["outcome"], string> = {
	doorway: "Doorway Risk",
	partial: "Some Pages Add Nothing Local",
	"area-specific": "Each Page Is Specific",
	"not-area-pages": "Not Area Pages",
	"not-alike": "Not Alike Enough to Judge",
	not_checked: "Not Judged",
};

function DoorwayClusters({ clusters }: { clusters: NonNullable<SiteAuditEvidence["doorways"]> }) {
	return (
		<ul className="space-y-4 text-sm">
			{clusters.map((cluster) => (
				<li key={cluster.pages.join(" ")} className="space-y-2">
					<p className="text-xs text-muted-foreground">
						<span className="font-medium text-foreground">{DOORWAY_OUTCOMES[cluster.outcome]}</span>:{" "}
						{cluster.pages.length} pages
						{cluster.sharedShare !== null &&
							`, about ${Math.round(cluster.sharedShare * 100)}% of each page's text shared`}
					</p>
					{cluster.sampled.length > 0 ? (
						<ul className="space-y-1.5">
							{cluster.sampled.map((page) => (
								<li key={page.url} className="space-y-0.5">
									<p className="flex flex-wrap gap-x-2">
										<a
											href={page.url}
											target="_blank"
											rel="noreferrer"
											className="truncate underline underline-offset-2"
											title={page.url}
										>
											{pathOf(page.url)}
										</a>
										<span className="text-muted-foreground">
											{page.areaSpecific ? "specific to its area" : "nothing specific to its area"}
										</span>
									</p>
									<p className="text-muted-foreground">{page.reason}</p>
									{page.quote && (
										<blockquote className="border-l-2 pl-3 text-muted-foreground italic">{page.quote}</blockquote>
									)}
								</li>
							))}
						</ul>
					) : (
						<PageList pages={cluster.pages} />
					)}
					{cluster.judge && (
						<p className="text-xs text-muted-foreground">
							Judged by {cluster.judge.model}, doorway prompt {cluster.judge.promptVersion}.
						</p>
					)}
				</li>
			))}
		</ul>
	);
}

function PageIssues({ issues }: { issues: NonNullable<SiteAuditEvidence["issues"]> }) {
	const shown = issues.slice(0, MAX_PAGES);
	return (
		<ul className="space-y-0.5 text-sm">
			{shown.map((entry) => (
				<li key={`${entry.page} ${entry.issue}`} className="flex flex-wrap gap-x-2">
					<a
						href={entry.page}
						target="_blank"
						rel="noreferrer"
						className="truncate underline underline-offset-2"
						title={entry.page}
					>
						{pathOf(entry.page)}
					</a>
					<span className="text-muted-foreground">
						<CodeText text={entry.issue} />
					</span>
				</li>
			))}
			{issues.length > shown.length && (
				<li className="text-muted-foreground">and {issues.length - shown.length} more</li>
			)}
		</ul>
	);
}

function Verdicts({ verdicts }: { verdicts: NonNullable<SiteAuditEvidence["verdicts"]> }) {
	return (
		<ul className="space-y-3">
			{verdicts.map((verdict) => (
				<li key={verdict.group} className="space-y-1 text-sm">
					<div className="flex items-center gap-2">
						<StatusBadge status={verdict.label} />
						<span className="font-medium">{verdict.group}</span>
					</div>
					{verdict.question && <p className="text-muted-foreground">{verdict.question}</p>}
					<p>{verdict.reason}</p>
					{verdict.quotes.map((quote) => (
						<blockquote key={quote} className="border-l-2 pl-3 text-muted-foreground italic">
							{quote}
						</blockquote>
					))}
				</li>
			))}
		</ul>
	);
}

const formatMs = (ms: number | null) => (ms === null ? "–" : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);

function FieldData({ data }: { data: NonNullable<SiteAuditEvidence["fieldData"]> }) {
	return (
		<div className="space-y-1 text-sm">
			<div className="grid grid-cols-3 gap-2">
				<div>
					<p className="text-xs text-muted-foreground">LCP</p>
					<p className="tabular-nums">{formatMs(data.lcpMs)}</p>
				</div>
				<div>
					<p className="text-xs text-muted-foreground">INP</p>
					<p className="tabular-nums">{formatMs(data.inpMs)}</p>
				</div>
				<div>
					<p className="text-xs text-muted-foreground">CLS</p>
					<p className="tabular-nums">{data.cls === null ? "–" : data.cls.toFixed(2)}</p>
				</div>
			</div>
			<p className="text-xs text-muted-foreground">
				Chrome UX Report, {data.scope === "origin" ? "whole site" : "this page"},{" "}
				{data.formFactor === "PHONE" ? "phones" : "all devices"}, {data.firstDate} to {data.lastDate}.
			</p>
		</div>
	);
}

const LOCAL_VERDICTS: Record<string, string> = {
	match: "Matches",
	close: "Close",
	"unit-differs": "Unit Differs",
	mismatch: "Doesn't Match",
	missing: "Missing",
};

const LOCAL_PARTS: Record<string, string> = { name: "Name", address: "Address", phone: "Phone", website: "Website" };

function LocalEvidence({ local }: { local: NonNullable<SiteAuditEvidence["local"]> }) {
	return (
		<div className="space-y-3 text-sm">
			{local.comparisons && local.comparisons.length > 0 && (
				<ul className="space-y-0.5">
					{local.comparisons.map((comparison) => (
						<li key={`${comparison.part}-${comparison.against}`}>
							{LOCAL_PARTS[comparison.part]} against the{" "}
							{comparison.against === "business-profile" ? "Business Profile" : "subject's record"}:{" "}
							<span className="font-medium">{LOCAL_VERDICTS[comparison.verdict]}</span>
						</li>
					))}
				</ul>
			)}
			{local.services && local.services.length > 0 && (
				<ul className="space-y-1">
					{local.services.map((entry) => (
						<li key={entry.service}>
							<span className="font-medium">{entry.service}</span>:{" "}
							{entry.pages.length === 0 ? (
								<span className="text-muted-foreground">no page found</span>
							) : (
								entry.pages.map(pathOf).join(", ")
							)}
						</li>
					))}
				</ul>
			)}
			{local.facts && local.facts.length > 0 && (
				<ul className="space-y-2">
					{local.facts.map((fact) => (
						<li key={`${fact.kind}-${fact.page}-${fact.claimed}`} className="space-y-0.5">
							<p>
								<span className="font-medium">{fact.kind}</span>: the site says “{fact.claimed}”
								{fact.onRecord !== null && <>, the record says “{fact.onRecord}”</>} (
								{fact.verdict === "match" ? "matches" : fact.verdict === "mismatch" ? "doesn't match" : "unverified"})
							</p>
							<p className="text-xs text-muted-foreground">
								On {pathOf(fact.page)}: “{fact.passage}”
							</p>
						</li>
					))}
				</ul>
			)}
			{local.factsNotStated && local.factsNotStated.length > 0 && (
				<p>
					On record but not stated on the site: <span className="font-medium">{local.factsNotStated.join(", ")}</span>
				</p>
			)}
		</div>
	);
}

export function Evidence({ evidence }: { evidence: SiteAuditEvidence }) {
	return (
		<div className="space-y-3">
			{evidence.text && (
				<p className="text-sm whitespace-pre-line">
					<CodeText text={evidence.text} />
				</p>
			)}
			{evidence.doorways && evidence.doorways.length > 0 ? (
				<DoorwayClusters clusters={evidence.doorways} />
			) : evidence.duplicates && evidence.duplicates.length > 0 ? (
				<DuplicateGroups groups={evidence.duplicates} />
			) : evidence.issues && evidence.issues.length > 0 ? (
				<PageIssues issues={evidence.issues} />
			) : (
				evidence.pages && evidence.pages.length > 0 && <PageList pages={evidence.pages} />
			)}
			{evidence.verdicts && evidence.verdicts.length > 0 && <Verdicts verdicts={evidence.verdicts} />}
			{evidence.fieldData && <FieldData data={evidence.fieldData} />}
			{evidence.local && <LocalEvidence local={evidence.local} />}
			{evidence.judge && (
				<p className="text-xs text-muted-foreground">
					Judged by {evidence.judge.model}, rubric prompt {evidence.judge.promptVersion}.
				</p>
			)}
		</div>
	);
}

/** One check's result, collapsed to its title and status until opened. */
export function ResultDetail({ result, defaultOpen = false }: { result: AuditResultView; defaultOpen?: boolean }) {
	return (
		<Collapsible defaultOpen={defaultOpen} className="rounded-md border">
			<CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/50">
				<StatusIcon status={result.status} />
				<span className="flex-1 font-medium">{result.title}</span>
				<TierBadge tier={result.tier} optional={result.optional} />
			</CollapsibleTrigger>
			<CollapsibleContent className="space-y-3 border-t px-3 py-3">
				<Evidence evidence={result.evidence} />
				{result.fix && (result.status === "fail" || result.status === "warn") && (
					<div className="space-y-1">
						<p className="text-xs font-medium text-muted-foreground">How to Fix</p>
						<p className="text-sm">
							<CodeText text={result.fix} />
						</p>
					</div>
				)}
				<SourceList sources={result.sources} />
			</CollapsibleContent>
		</Collapsible>
	);
}
