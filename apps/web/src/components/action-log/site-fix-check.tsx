import type { SiteFixComparison } from "@workspace/service/local/action-log";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@workspace/ui/components/table";
import { pathOf, StatusBadge } from "@/components/site-audit/shared";

function Status({ status }: { status: SiteFixComparison["before"] }) {
	if (status === null) return <span className="text-xs text-muted-foreground">–</span>;
	return <StatusBadge status={status} />;
}

function recheckText(siteFix: SiteFixComparison): string {
	const { recheck } = siteFix;
	if (!recheck) return "Its pages haven't been audited again yet.";
	const how = recheck.flow === "full" ? "A full audit" : "A re-audit of its pages";
	switch (recheck.status) {
		case "queued":
		case "running":
			return `${how} is running.`;
		case "complete":
			return `${how} checked it again.`;
		case "failed":
		case "cancelled":
			return `${how} didn't finish; it's tried again a day later.`;
	}
}

/** A site fix's check in the audit it was marked done from and in the audit that looked again. */
export function SiteFixCheck({ siteFix }: { siteFix: SiteFixComparison }) {
	return (
		<div className="space-y-2">
			<p className="text-sm text-muted-foreground">
				The audit check before the fix and after it. {recheckText(siteFix)}
			</p>
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Page</TableHead>
						<TableHead className="w-32">Before</TableHead>
						<TableHead className="w-32">After</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					<TableRow>
						<TableCell className="font-medium">{siteFix.pages.length === 0 ? "Whole Site" : "All Pages"}</TableCell>
						<TableCell>
							<Status status={siteFix.before} />
						</TableCell>
						<TableCell>
							<Status status={siteFix.after} />
						</TableCell>
					</TableRow>
					{siteFix.pages.map((page) => (
						<TableRow key={page.url}>
							<TableCell className="max-w-72 truncate font-mono text-xs" title={page.url}>
								{pathOf(page.url)}
							</TableCell>
							<TableCell>
								<Status status={page.before} />
							</TableCell>
							<TableCell>
								<Status status={page.after} />
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
			{siteFix.after !== null && siteFix.pages.some((page) => page.after === null) && (
				<p className="text-xs text-muted-foreground">A dash after means the page wasn&apos;t audited again.</p>
			)}
		</div>
	);
}
