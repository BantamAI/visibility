import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@workspace/ui/components/select";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@workspace/ui/components/table";
import { useState } from "react";
import { CopyField } from "@/components/copy-button";
import { LocalReportView } from "@/components/local-report/local-report";
import { PageHeader } from "@/components/page-header";
import { WriteErrorMessage } from "@/components/write-error-message";
import { useBrandId } from "@/hooks/use-brand-id";
import { pageHead } from "@/lib/route-head";
import { useWriteErrorMessage } from "@/lib/write-errors";
import { createReportLinkFn, getReportLinksFn, previewReportFn, revokeReportLinkFn } from "@/server/report-links";

export const Route = createFileRoute("/_authed/app/org/$org/brand/$brand/shared-reports")({
	staticData: { crumb: "Shared Reports" },
	head: pageHead({ description: "Share this business's local report through a link you can revoke." }),
	component: SharedReportsPage,
});

type Kind = "client" | "prospect";

const KINDS: Record<Kind, string> = { client: "Client Report", prospect: "Prospect Audit" };
const PERIODS = [7, 30, 90] as const;
const periodLabel = (days: number) => `Last ${days} Days`;

const linkKeys = (brandId: string) => ["report-links", brandId] as const;

const formatDate = (date: Date) =>
	date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

function KindSelect({ id, value, onChange }: { id: string; value: Kind; onChange: (kind: Kind) => void }) {
	return (
		<Select items={KINDS} value={value} onValueChange={(next) => onChange((next as Kind) ?? "client")}>
			<SelectTrigger id={id} className="w-full">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{(Object.keys(KINDS) as Kind[]).map((kind) => (
					<SelectItem key={kind} value={kind}>
						{KINDS[kind]}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function PeriodSelect({ id, value, onChange }: { id: string; value: number; onChange: (days: number) => void }) {
	return (
		<Select
			items={Object.fromEntries(PERIODS.map((days) => [String(days), periodLabel(days)]))}
			value={String(value)}
			onValueChange={(next) => onChange(Number(next ?? 30))}
		>
			<SelectTrigger id={id} className="w-full">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{PERIODS.map((days) => (
					<SelectItem key={days} value={String(days)}>
						{periodLabel(days)}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function NewLinkCard({ brandId }: { brandId: string }) {
	const queryClient = useQueryClient();
	const writeError = useWriteErrorMessage();
	const [kind, setKind] = useState<Kind>("client");
	const [label, setLabel] = useState("");
	const [lookbackDays, setLookbackDays] = useState(30);
	const [url, setUrl] = useState<string>();
	const create = useMutation({
		mutationFn: () => createReportLinkFn({ data: { brandId, kind, label, lookbackDays } }),
		onSuccess: async ({ token }) => {
			setUrl(`${window.location.origin}/share/${token}`);
			setLabel("");
			await queryClient.invalidateQueries({ queryKey: linkKeys(brandId) });
		},
	});
	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-sm font-medium">New Link</CardTitle>
				<CardDescription>
					Anyone with the link can open the report without signing in, until you revoke it. It always shows the chosen
					period up to the day it&apos;s opened. A prospect audit leads with key findings and leaves out actions taken.
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				<form
					className="grid gap-4 md:grid-cols-[1fr_12rem_12rem_auto] md:items-end"
					onSubmit={(event) => {
						event.preventDefault();
						create.mutate();
					}}
				>
					<div className="space-y-2">
						<Label htmlFor="link-label">Label</Label>
						<Input
							id="link-label"
							value={label}
							maxLength={200}
							placeholder="Who it's for, such as Owner, Monthly"
							onChange={(event) => setLabel(event.target.value)}
							required
						/>
					</div>
					<div className="space-y-2">
						<Label htmlFor="link-kind">Kind</Label>
						<KindSelect id="link-kind" value={kind} onChange={setKind} />
					</div>
					<div className="space-y-2">
						<Label htmlFor="link-period">Period</Label>
						<PeriodSelect id="link-period" value={lookbackDays} onChange={setLookbackDays} />
					</div>
					<Button type="submit" disabled={create.isPending || !label.trim()} className="cursor-pointer">
						Create Link
					</Button>
				</form>
				{create.error && (
					<p className="text-sm text-destructive">
						<WriteErrorMessage message={writeError(create.error, "Couldn't create the link.")} />
					</p>
				)}
				{url && (
					<Alert>
						<AlertTitle>Copy the Link Now</AlertTitle>
						<AlertDescription className="space-y-2">
							<p>Only a fingerprint of it is kept, so it can&apos;t be shown again.</p>
							<CopyField value={url} label="Report link" />
						</AlertDescription>
					</Alert>
				)}
			</CardContent>
		</Card>
	);
}

function LinksCard({ brandId }: { brandId: string }) {
	const queryClient = useQueryClient();
	const writeError = useWriteErrorMessage();
	const links = useQuery({
		queryKey: linkKeys(brandId),
		queryFn: () => getReportLinksFn({ data: { brandId } }),
	});
	const revoke = useMutation({
		mutationFn: (linkId: string) => revokeReportLinkFn({ data: { brandId, linkId } }),
		onSuccess: () => queryClient.invalidateQueries({ queryKey: linkKeys(brandId) }),
	});
	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-sm font-medium">Links</CardTitle>
			</CardHeader>
			<CardContent>
				{links.isLoading ? (
					<Skeleton className="h-24 w-full" />
				) : !links.data || links.data.length === 0 ? (
					<p className="text-sm text-muted-foreground">No links yet.</p>
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Label</TableHead>
								<TableHead>Kind</TableHead>
								<TableHead>Period</TableHead>
								<TableHead>Created</TableHead>
								<TableHead className="text-right">Views</TableHead>
								<TableHead>Status</TableHead>
								<TableHead className="w-24" />
							</TableRow>
						</TableHeader>
						<TableBody>
							{links.data.map((link) => (
								<TableRow key={link.id}>
									<TableCell className="font-medium">{link.label}</TableCell>
									<TableCell>{KINDS[link.kind]}</TableCell>
									<TableCell>{periodLabel(link.lookbackDays)}</TableCell>
									<TableCell className="text-sm">
										{formatDate(link.createdAt)}
										<span className="block text-xs text-muted-foreground">{link.createdBy}</span>
									</TableCell>
									<TableCell className="text-right tabular-nums">
										{link.views}
										{link.lastViewedAt && (
											<span className="block text-xs text-muted-foreground">Last {formatDate(link.lastViewedAt)}</span>
										)}
									</TableCell>
									<TableCell>
										{link.revokedAt ? (
											<Badge variant="outline" title={`Revoked by ${link.revokedBy}`}>
												Revoked {formatDate(link.revokedAt)}
											</Badge>
										) : (
											<Badge>Live</Badge>
										)}
									</TableCell>
									<TableCell className="text-right">
										{!link.revokedAt && (
											<Button
												size="sm"
												variant="outline"
												className="cursor-pointer"
												disabled={revoke.isPending}
												onClick={() => {
													if (window.confirm(`Revoke "${link.label}"? Anyone holding the link loses access.`))
														revoke.mutate(link.id);
												}}
											>
												Revoke
											</Button>
										)}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
				{revoke.error && (
					<p className="mt-2 text-sm text-destructive">
						<WriteErrorMessage message={writeError(revoke.error, "Couldn't revoke the link.")} />
					</p>
				)}
			</CardContent>
		</Card>
	);
}

function PreviewCard({ brandId }: { brandId: string }) {
	const [kind, setKind] = useState<Kind>("client");
	const [lookbackDays, setLookbackDays] = useState(30);
	const [shown, setShown] = useState(false);
	const preview = useQuery({
		queryKey: ["report-preview", brandId, kind, lookbackDays],
		queryFn: () => previewReportFn({ data: { brandId, kind, lookbackDays } }),
		enabled: shown,
		staleTime: 60_000,
	});
	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-sm font-medium">Preview</CardTitle>
				<CardDescription>What a link of this kind and period shows today.</CardDescription>
				<CardAction className="flex gap-2">
					<div className="w-40">
						<KindSelect id="preview-kind" value={kind} onChange={setKind} />
					</div>
					<div className="w-40">
						<PeriodSelect id="preview-period" value={lookbackDays} onChange={setLookbackDays} />
					</div>
					{!shown && (
						<Button variant="outline" className="cursor-pointer" onClick={() => setShown(true)}>
							Show Preview
						</Button>
					)}
				</CardAction>
			</CardHeader>
			{shown && (
				<CardContent>
					{preview.isLoading ? (
						<Skeleton className="h-96 w-full" />
					) : preview.data ? (
						<div className="rounded-lg border p-6">
							<LocalReportView report={preview.data} />
						</div>
					) : (
						<p className="text-sm text-destructive">Couldn&apos;t load the preview.</p>
					)}
				</CardContent>
			)}
		</Card>
	);
}

function SharedReportsPage() {
	const brandId = useBrandId();
	return (
		<PageHeader
			title="Shared Reports"
			subtitle="Send a client or prospect their local report through a link you can revoke."
		>
			<div className="space-y-6">
				<NewLinkCard brandId={brandId} />
				<LinksCard brandId={brandId} />
				<PreviewCard brandId={brandId} />
			</div>
		</PageHeader>
	);
}
