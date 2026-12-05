import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Button } from "@workspace/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import { Switch } from "@workspace/ui/components/switch";
import { useState } from "react";
import { useBrandId } from "@/hooks/use-brand-id";
import { useBrandParams } from "@/hooks/use-route-params";
import { pageHead } from "@/lib/route-head";
import { useWriteErrorMessage } from "@/lib/write-errors";
import { getSiteAuditSettingsFn, saveSiteAuditSettingsFn } from "@/server/site-audit";

export const Route = createFileRoute("/_authed/app/org/$org/brand/$brand/settings/site-audit")({
	staticData: { crumb: "Site Audit" },
	head: pageHead({ description: "How the site readiness audit crawls this business's website." }),
	component: SiteAuditSettingsPage,
});

type Settings = Awaited<ReturnType<typeof getSiteAuditSettingsFn>>;

function SiteAuditSettingsPage() {
	const brandId = useBrandId();
	const settings = useQuery({
		queryKey: ["site-audit-settings", brandId],
		queryFn: () => getSiteAuditSettingsFn({ data: { brandId } }),
		enabled: !!brandId,
	});
	return (
		<div className="max-w-3xl space-y-6">
			<div>
				<h1 className="text-3xl font-bold">Site Audit</h1>
				<p className="text-muted-foreground">
					A full audit crawls the site from its sitemaps and links, breadth-first, and checks every page it reaches
					against Google&apos;s requirements and recommendations.
				</p>
			</div>
			{settings.isLoading || !settings.data ? (
				<p className="text-muted-foreground">Loading...</p>
			) : (
				<>
					<MonthlyAuditCard brandId={brandId} settings={settings.data} />
					<PageLimitCard key={settings.data.pageLimit} brandId={brandId} settings={settings.data} />
				</>
			)}
		</div>
	);
}

function MonthlyAuditCard({ brandId, settings }: { brandId: string; settings: Settings }) {
	const queryClient = useQueryClient();
	const writeError = useWriteErrorMessage();
	const brandParams = useBrandParams();
	const save = useMutation({
		mutationFn: (monthlyFullAudit: boolean) =>
			saveSiteAuditSettingsFn({ data: { brandId, pageLimit: settings.pageLimit, monthlyFullAudit } }),
		onSuccess: () => queryClient.invalidateQueries({ queryKey: ["site-audit-settings", brandId] }),
	});
	return (
		<Card>
			<CardHeader>
				<CardTitle>Monthly Full Audit</CardTitle>
				<CardDescription>
					Runs a full audit 30 days after the last one, whether that one was scheduled or started by hand, so each
					month&apos;s audit shows what was fixed since. Its cost counts against the monthly budget on the{" "}
					<Link to="/app/org/$org/brand/$brand/settings/run-plan" params={brandParams} className="underline">
						Run Plan
					</Link>{" "}
					page, and it won&apos;t start while the budget can&apos;t cover it.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<div className="flex items-center gap-2">
					<Switch
						id="site-audit-monthly"
						checked={settings.monthlyFullAudit}
						disabled={save.isPending}
						onCheckedChange={(checked) => save.mutate(checked)}
					/>
					<Label htmlFor="site-audit-monthly">Run Every Month</Label>
				</div>
				{save.error && <p className="mt-2 text-sm text-destructive">{writeError(save.error, "Couldn't save.")}</p>}
			</CardContent>
		</Card>
	);
}

function PageLimitCard({ brandId, settings }: { brandId: string; settings: Settings }) {
	const queryClient = useQueryClient();
	const writeError = useWriteErrorMessage();
	const [draft, setDraft] = useState(String(settings.pageLimit));
	const save = useMutation({
		mutationFn: (pageLimit: number) =>
			saveSiteAuditSettingsFn({ data: { brandId, pageLimit, monthlyFullAudit: settings.monthlyFullAudit } }),
		onSuccess: () => queryClient.invalidateQueries({ queryKey: ["site-audit-settings", brandId] }),
	});
	const { min, max } = settings.limits;
	return (
		<Card>
			<CardHeader>
				<CardTitle>Page Limit</CardTitle>
				<CardDescription>
					The most pages a full audit crawls. Legal, careers and translated pages are crawled only when there&apos;s
					room. Each page costs about three requests, at no more than one a second, so 500 pages take about half an
					hour. Changes apply from the next full audit.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<form
					className="flex items-end gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						save.mutate(Number(draft));
					}}
				>
					<div className="space-y-2">
						<Label htmlFor="site-audit-page-limit">Pages</Label>
						<Input
							id="site-audit-page-limit"
							type="number"
							min={min}
							max={max}
							className="w-32"
							value={draft}
							onChange={(event) => setDraft(event.target.value)}
						/>
					</div>
					<Button type="submit" disabled={save.isPending}>
						Save
					</Button>
				</form>
				<p className="mt-2 text-sm text-muted-foreground">
					From {min} to {max.toLocaleString()}; {settings.limits.default} by default.
				</p>
				{save.error && <p className="mt-2 text-sm text-destructive">{writeError(save.error, "Couldn't save.")}</p>}
				{save.isSuccess && <p className="mt-2 text-sm text-muted-foreground">Saved.</p>}
			</CardContent>
		</Card>
	);
}
