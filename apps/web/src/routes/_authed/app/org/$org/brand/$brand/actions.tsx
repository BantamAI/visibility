import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { getModelMeta } from "@workspace/config/models";
import type { ActionLogEntry, Change, RateChange, RecheckStatus } from "@workspace/service/local/action-log";
import { ModelIcon } from "@workspace/ui/brand/model-icon";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@workspace/ui/components/table";
import { Textarea } from "@workspace/ui/components/textarea";
import { useState } from "react";
import { actionKeys, formatDay } from "@/components/action-log/mark-done";
import { SiteFixCheck } from "@/components/action-log/site-fix-check";
import { BrandPromptLink } from "@/components/brand-prompt-link";
import { IntervalBar, intervalText, pct, plural } from "@/components/local-metrics/shared";
import { PageHeader } from "@/components/page-header";
import { WriteErrorMessage } from "@/components/write-error-message";
import { useBrandId } from "@/hooks/use-brand-id";
import { useBrandParams } from "@/hooks/use-route-params";
import { pageHead } from "@/lib/route-head";
import { useWriteErrorMessage } from "@/lib/write-errors";
import { deleteActionFn, getActionLogFn, updateActionFn } from "@/server/actions";

export const Route = createFileRoute("/_authed/app/org/$org/brand/$brand/actions")({
	staticData: { crumb: "Actions" },
	head: pageHead({ description: "What's been done for this business, and how its AI answers changed after." }),
	component: ActionsPage,
});

const KIND_LABELS: Record<ActionLogEntry["kind"], string> = {
	opportunity: "Opportunity",
	citation_gap: "Citation Gap",
	fact_mismatch: "Wrong Fact",
	site_fix: "Site Fix",
};

const STATUS: Record<RecheckStatus, { label: string; variant: "secondary" | "outline" | "default" }> = {
	waiting: { label: "Waiting", variant: "outline" },
	running: { label: "Re-Checking", variant: "secondary" },
	complete: { label: "Re-Checked", variant: "default" },
	nothing_to_recheck: { label: "Nothing to Re-Check", variant: "outline" },
};

const FACT_LABELS: Record<NonNullable<ActionLogEntry["factKind"]>, string> = {
	hours: "hours",
	phone: "phone",
	service_area: "service area",
	service: "services",
	licensed: "licensing",
	insured: "insurance",
	status: "open or closed status",
	price: "prices",
};

const usd = (value: number) => `$${value.toFixed(value < 1 ? 3 : 2)}`;

function ChangeText({ change, lowerIsBetter }: { change: Change | null; lowerIsBetter: boolean }) {
	if (change === null) return <span className="text-muted-foreground">–</span>;
	if (change === "unclear") return <span className="text-muted-foreground">No Clear Change</span>;
	const better = (change === "up") !== lowerIsBetter;
	return (
		<span className={better ? "font-medium text-emerald-700" : "font-medium text-red-700"}>
			{change === "up" ? "Up" : "Down"}
		</span>
	);
}

function RateCell({ rate }: { rate: RateChange["before"] }) {
	if (rate.trials === 0) return <span className="text-xs text-muted-foreground">No answers yet</span>;
	return (
		<div className="space-y-1">
			<div className="flex items-baseline justify-between gap-2 text-sm">
				<span className="font-medium tabular-nums">{pct(rate.rate)}</span>
				<span className="text-xs tabular-nums text-muted-foreground">
					{intervalText(rate)} · {plural(rate.trials, "answer")}
				</span>
			</div>
			<IntervalBar interval={rate} />
		</div>
	);
}

function EngineLabel({ model }: { model: string }) {
	const { label, iconId } = getModelMeta(model);
	return (
		<span className="flex items-center gap-1.5">
			<ModelIcon iconId={iconId} className="size-3.5" />
			{label}
		</span>
	);
}

function Comparison({ entry }: { entry: ActionLogEntry }) {
	const { comparison } = entry;
	const lowerIsBetter = comparison.metric === "fact_mismatch_rate";
	const rows: { key: string; label: React.ReactNode; rate: RateChange }[] = [
		{ key: "all", label: <span className="font-medium">All Engines</span>, rate: comparison.overall },
		...(comparison.byModel.length > 1
			? comparison.byModel.map((row) => ({ key: row.model, label: <EngineLabel model={row.model} />, rate: row }))
			: []),
	];
	const unread = comparison.unread.before + comparison.unread.after;
	return (
		<div className="space-y-2">
			<p className="text-sm text-muted-foreground">
				{entry.factKind
					? `Share of answers getting your ${FACT_LABELS[entry.factKind]} wrong, so lower is better.`
					: "Share of answers naming you."}{" "}
				Before is each prompt&apos;s last scan before {formatDay(entry.doneOn)}; after is the re-check on the same
				routes and points. Each has its 95% interval.
			</p>
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead className="w-40">Engine</TableHead>
						<TableHead>Before</TableHead>
						<TableHead>After</TableHead>
						<TableHead className="w-36 text-right">Change</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{rows.map((row) => (
						<TableRow key={row.key}>
							<TableCell>{row.label}</TableCell>
							<TableCell className="min-w-48">
								<RateCell rate={row.rate.before} />
							</TableCell>
							<TableCell className="min-w-48">
								<RateCell rate={row.rate.after} />
							</TableCell>
							<TableCell className="text-right text-sm">
								<ChangeText change={row.rate.change} lowerIsBetter={lowerIsBetter} />
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
			{unread > 0 && (
				<p className="text-xs text-muted-foreground">
					{plural(unread, "answer")} still being read {unread === 1 ? "isn't" : "aren't"} counted yet.
				</p>
			)}
		</div>
	);
}

function Note({ brandId, entry }: { brandId: string; entry: ActionLogEntry }) {
	const queryClient = useQueryClient();
	const writeError = useWriteErrorMessage();
	const [editing, setEditing] = useState(false);
	const [note, setNote] = useState(entry.note ?? "");
	const save = useMutation({
		mutationFn: () => updateActionFn({ data: { brandId, actionId: entry.id, note: note.trim() || null } }),
		onSuccess: async () => {
			setEditing(false);
			await queryClient.invalidateQueries({ queryKey: actionKeys.log(brandId) });
		},
	});
	if (!editing)
		return (
			<div className="flex items-start gap-2 text-sm">
				<p className={entry.note ? "whitespace-pre-wrap" : "text-muted-foreground"}>{entry.note ?? "No note."}</p>
				<button
					type="button"
					className="shrink-0 text-xs text-muted-foreground underline"
					onClick={() => {
						setNote(entry.note ?? "");
						setEditing(true);
					}}
				>
					Edit Note
				</button>
			</div>
		);
	return (
		<div className="space-y-2">
			<Textarea value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
			{save.error && (
				<p className="text-sm text-destructive">
					<WriteErrorMessage message={writeError(save.error, "Couldn't save the note.")} />
				</p>
			)}
			<div className="flex gap-2">
				<Button size="sm" onClick={() => save.mutate()} disabled={save.isPending} className="cursor-pointer">
					Save Note
				</Button>
				<Button size="sm" variant="outline" onClick={() => setEditing(false)} className="cursor-pointer">
					Cancel
				</Button>
			</div>
		</div>
	);
}

function RecheckLine({ entry }: { entry: ActionLogEntry }) {
	switch (entry.recheckStatus) {
		case "waiting":
			return (
				<>
					{entry.siteFix ? "Re-audit" : "Re-check"} on {formatDay(entry.recheckDueOn)}
					{entry.recheckEstimateUsd !== null && entry.recheckEstimateUsd > 0
						? `, estimated at ${usd(entry.recheckEstimateUsd)}`
						: ""}
				</>
			);
		case "running":
			return <>Re-check running</>;
		case "complete":
			return <>Re-check complete</>;
		case "nothing_to_recheck":
			return <>Its prompts weren&apos;t scanned in the month before it was done, so there&apos;s nothing to compare</>;
	}
}

function ActionCard({ brandId, entry }: { brandId: string; entry: ActionLogEntry }) {
	const queryClient = useQueryClient();
	const writeError = useWriteErrorMessage();
	const [showPrompts, setShowPrompts] = useState(false);
	const remove = useMutation({
		mutationFn: () => deleteActionFn({ data: { brandId, actionId: entry.id } }),
		onSuccess: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: actionKeys.log(brandId) }),
				queryClient.invalidateQueries({ queryKey: actionKeys.done(brandId) }),
			]),
	});
	const status = STATUS[entry.recheckStatus];
	return (
		<Card id={entry.id} className="scroll-mt-20">
			<CardHeader>
				<CardTitle className="flex flex-wrap items-center gap-2 text-base">
					<Badge variant="outline">{KIND_LABELS[entry.kind]}</Badge>
					{entry.title}
					{entry.areaName && <span className="font-normal text-muted-foreground">in {entry.areaName}</span>}
				</CardTitle>
				<CardDescription>
					Done {formatDay(entry.doneOn)} by {entry.markedBy} · <RecheckLine entry={entry} />
				</CardDescription>
				<CardAction>
					<Badge variant={status.variant}>{status.label}</Badge>
				</CardAction>
			</CardHeader>
			<CardContent className="space-y-4">
				<Note brandId={brandId} entry={entry} />
				{entry.siteFix && <SiteFixCheck siteFix={entry.siteFix} />}
				{entry.siteFix && entry.prompts.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						No tracked answers cite {entry.siteFix.pages.length === 0 ? "the site" : "these pages"}, so no prompts run
						again.
					</p>
				) : (
					<div>
						<button
							type="button"
							className="text-xs text-muted-foreground underline"
							onClick={() => setShowPrompts(!showPrompts)}
						>
							{showPrompts ? "Hide" : "Show"} {plural(entry.prompts.length, "prompt")} re-checked
						</button>
						{showPrompts && (
							<ul className="mt-1 space-y-0.5">
								{entry.prompts.map((prompt) => (
									<li key={prompt.id}>
										<BrandPromptLink promptId={prompt.id} className="text-sm hover:underline">
											{prompt.text}
										</BrandPromptLink>
									</li>
								))}
							</ul>
						)}
					</div>
				)}
				{entry.recheckStatus !== "nothing_to_recheck" && entry.prompts.length > 0 && <Comparison entry={entry} />}
				{entry.recheckStatus === "waiting" && (
					<div className="flex items-center gap-3">
						<Button
							size="sm"
							variant="outline"
							onClick={() => remove.mutate()}
							disabled={remove.isPending}
							className="cursor-pointer"
						>
							Remove
						</Button>
						{remove.error && (
							<span className="text-sm text-destructive">
								<WriteErrorMessage message={writeError(remove.error, "Couldn't remove it.")} />
							</span>
						)}
					</div>
				)}
			</CardContent>
		</Card>
	);
}

function ActionsPage() {
	const brandId = useBrandId();
	const brandParams = useBrandParams();
	const { data, isLoading, error } = useQuery({
		queryKey: actionKeys.log(brandId),
		queryFn: () => getActionLogFn({ data: { brandId } }),
		staleTime: 30_000,
	});

	let content: React.ReactNode;
	if (isLoading && !data) content = <Skeleton className="h-48 w-full" />;
	else if (error || !data)
		content = (
			<Card>
				<CardContent className="pt-6">
					<div className="rounded-md bg-red-50 p-3 text-sm text-red-600">Failed to load actions. Please try again.</div>
				</CardContent>
			</Card>
		);
	else if (data.length === 0)
		content = (
			<Card>
				<CardContent className="py-8 text-center text-sm text-muted-foreground">
					Nothing has been marked done yet. Mark an item done from the{" "}
					<Link to="/app/org/$org/brand/$brand/opportunities" params={brandParams} className="underline">
						Opportunities
					</Link>
					, the Local Citation Gaps on{" "}
					<Link to="/app/org/$org/brand/$brand/citations" params={brandParams} className="underline">
						Citations
					</Link>{" "}
					or{" "}
					<Link to="/app/org/$org/brand/$brand/fact-accuracy" params={brandParams} className="underline">
						Fact Accuracy
					</Link>{" "}
					or the fixes of a{" "}
					<Link to="/app/org/$org/brand/$brand/site-audit" params={brandParams} className="underline">
						Site Audit
					</Link>
					.
				</CardContent>
			</Card>
		);
	else
		content = (
			<div className="space-y-4">
				{data.map((entry) => (
					<ActionCard key={entry.id} brandId={brandId} entry={entry} />
				))}
			</div>
		);

	return (
		<PageHeader
			title="Actions"
			subtitle="What's been done for this business, and how its AI answers changed after."
			infoContent={
				<p>
					When an opportunity, citation gap or wrong fact is marked done, its prompts run again on the same routes and
					points after the re-check delay (14 days by default). Each action compares those answers with the
					prompts&apos; last scan before it was done. A change shows only when the two 95% intervals don&apos;t overlap.
					A site audit fix&apos;s pages are audited again too, and its prompts are those whose answers cite them.
				</p>
			}
		>
			{content}
		</PageHeader>
	);
}
