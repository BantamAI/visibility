import { useQuery } from "@tanstack/react-query";
import type { AuditPageView, SiteAuditView } from "@workspace/service/local/site-audit";
import { Badge } from "@workspace/ui/components/badge";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@workspace/ui/components/sheet";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { useState } from "react";
import { getSiteAuditPageFn } from "@/server/site-audit";
import { ResultDetail } from "./result-detail";
import { PRIORITY_LABELS, pathOf, type ResultStatus, STATUS_LABELS, StatusIcon } from "./shared";

function PagePanel({ brandId, auditId, page }: { brandId: string; auditId: string; page: AuditPageView }) {
	const view = useQuery({
		queryKey: ["site-audit-page", auditId, page.id],
		queryFn: () => getSiteAuditPageFn({ data: { brandId, auditId, pageId: page.id } }),
	});
	const results = view.data?.results ?? [];
	return (
		<>
			<SheetHeader className="border-b">
				<SheetTitle className="break-all pr-6">{pathOf(page.url)}</SheetTitle>
				<SheetDescription className="space-y-1">
					<a href={page.url} target="_blank" rel="noreferrer" className="block break-all underline underline-offset-2">
						{page.url}
					</a>
					{page.finalUrl && page.finalUrl !== page.url && (
						<span className="block break-all">Redirects to {page.finalUrl}</span>
					)}
					<span className="block">
						{page.httpStatus === null ? "Not fetched" : `HTTP ${page.httpStatus}`}
						{page.priority.length > 0 && ` · ${page.priority.map((reason) => PRIORITY_LABELS[reason]).join(", ")}`}
					</span>
				</SheetDescription>
			</SheetHeader>
			<div className="flex-1 space-y-2 overflow-y-auto px-4 pb-4">
				{view.isLoading ? (
					<Skeleton className="h-40 w-full" />
				) : results.length === 0 ? (
					<p className="text-sm text-muted-foreground">No checks ran on this page.</p>
				) : (
					results.map((result) => (
						<ResultDetail
							key={result.id}
							result={result}
							defaultOpen={result.status === "fail" || result.status === "warn"}
						/>
					))
				)}
			</div>
		</>
	);
}

/** Pages down the side, page-level checks across the top; a page opens with every result's evidence. */
export function PageGrid({ brandId, auditId, view }: { brandId: string; auditId: string; view: SiteAuditView }) {
	const [open, setOpen] = useState<AuditPageView | null>(null);
	const cells = new Map(view.grid.map((cell) => [`${cell.pageId}:${cell.checkId}`, cell.status]));
	const failing = (pageId: string) =>
		view.pageChecks.filter((check) => cells.get(`${pageId}:${check.id}`) === "fail").length;

	if (view.pages.length === 0) return <p className="text-sm text-muted-foreground">No pages were audited.</p>;
	return (
		<>
			<p className="mb-3 text-sm text-muted-foreground">
				Select a page to see each result&apos;s evidence and sources.
			</p>
			<div className="overflow-x-auto rounded-md border">
				<table className="text-sm">
					<thead>
						<tr className="border-b">
							<th className="sticky left-0 z-10 min-w-56 bg-background px-3 py-2 text-left align-bottom font-medium">
								Page
							</th>
							<th className="px-2 py-2 text-right align-bottom font-medium">Fails</th>
							{view.pageChecks.map((check) => (
								<th
									key={check.id}
									title={`${check.title} (${check.tier}${check.optional ? ", not scored" : ""})`}
									className="h-44 px-1 py-2 align-bottom font-normal"
								>
									<span
										className={`mx-auto block max-h-40 overflow-hidden text-ellipsis whitespace-nowrap text-xs [writing-mode:vertical-rl] rotate-180 ${check.optional ? "text-muted-foreground" : ""}`}
									>
										{check.title}
									</span>
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{view.pages.map((page) => (
							<tr key={page.id} className="border-b last:border-b-0 hover:bg-muted/50">
								<td className="sticky left-0 z-10 max-w-72 bg-background px-3 py-1.5">
									<button
										type="button"
										className="block max-w-full cursor-pointer truncate text-left underline-offset-2 hover:underline"
										title={page.url}
										onClick={() => setOpen(page)}
									>
										{pathOf(page.url)}
									</button>
									{page.priority.length > 0 && (
										<span className="mt-0.5 flex flex-wrap gap-1">
											{page.priority.map((reason) => (
												<Badge key={reason} variant="secondary" className="text-[10px]">
													{PRIORITY_LABELS[reason] ?? reason}
												</Badge>
											))}
										</span>
									)}
								</td>
								<td className="px-2 py-1.5 text-right tabular-nums">{failing(page.id)}</td>
								{view.pageChecks.map((check) => {
									const status = cells.get(`${page.id}:${check.id}`) as ResultStatus | undefined;
									return (
										<td
											key={check.id}
											className="px-1 py-1.5 text-center"
											title={`${check.title}: ${status ? STATUS_LABELS[status] : "No result"}`}
										>
											{status ? <StatusIcon status={status} /> : <span className="text-muted-foreground">·</span>}
										</td>
									);
								})}
							</tr>
						))}
					</tbody>
				</table>
			</div>
			<Sheet open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
				<SheetContent className="w-full gap-0 sm:max-w-xl">
					{open && <PagePanel brandId={brandId} auditId={auditId} page={open} />}
				</SheetContent>
			</Sheet>
		</>
	);
}
