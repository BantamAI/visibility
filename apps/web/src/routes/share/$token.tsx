/**
 * /share/$token - A subject's local report, for whoever holds a live report link. No sign-in: the
 * token is the access, and revoking the link stops it working.
 */
import { createFileRoute } from "@tanstack/react-router";
import { LocalReportView } from "@/components/local-report/local-report";
import { getAppName } from "@/lib/route-head";
import { getSharedReportFn } from "@/server/report-links";

export const Route = createFileRoute("/share/$token")({
	loader: ({ params }) => getSharedReportFn({ data: { token: params.token } }),
	head: ({ loaderData, match }) => {
		const title = loaderData
			? `${loaderData.kind === "prospect" ? "AI Visibility Audit" : "AI Visibility Report"} | ${loaderData.subject.name}`
			: "Report Unavailable";
		return {
			meta: [
				{ title: `${title} · ${getAppName(match)}` },
				{ name: "robots", content: "noindex, nofollow" },
				// The token is in the URL, so the report's outbound source links mustn't carry it as a referrer.
				{ name: "referrer", content: "no-referrer" },
			],
		};
	},
	component: SharedReportPage,
});

function SharedReportPage() {
	const report = Route.useLoaderData();
	return (
		<main className="mx-auto min-h-screen max-w-6xl px-4 py-10 sm:px-6">
			{report ? (
				<LocalReportView report={report} />
			) : (
				<div className="mx-auto max-w-md space-y-2 py-24 text-center">
					<h1 className="text-xl font-semibold">This Report Isn&apos;t Available</h1>
					<p className="text-sm text-muted-foreground">
						The link may have been revoked, or copied incompletely. Ask whoever sent it for a new one.
					</p>
				</div>
			)}
		</main>
	);
}
