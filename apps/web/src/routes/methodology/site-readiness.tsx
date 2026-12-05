/**
 * /methodology/site-readiness - How the site readiness score is worked out, for anyone a report
 * reaches. Public: the weights and sources are published (ADR-34).
 */
import { createFileRoute } from "@tanstack/react-router";
import { Badge } from "@workspace/ui/components/badge";
import { Card, CardContent } from "@workspace/ui/components/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@workspace/ui/components/table";
import type { ReactNode } from "react";
import { TIER_LABELS, TierBadge } from "@/components/site-audit/shared";
import { getAppName } from "@/lib/route-head";
import { getReadinessMethodologyFn, type ReadinessMethodology } from "@/server/methodology";

export const Route = createFileRoute("/methodology/site-readiness")({
	loader: () => getReadinessMethodologyFn(),
	head: ({ match }) => ({
		meta: [
			{ title: `How the Site Readiness Score Works · ${getAppName(match)}` },
			{
				name: "description",
				content: "The tiers, weights and sources behind the site readiness score, check by check.",
			},
		],
	}),
	component: MethodologyPage,
});

type Check = ReadinessMethodology["checks"][number];

const TIER_MEANINGS: Record<Check["tier"], string> = {
	G1: "Without it a page can't be indexed, shown with a snippet, or stay clear of a spam policy.",
	G2: "Recommended in Google Search Central or Search Console documentation.",
	E: "Documented by another answer engine, or in guidance for AI agents.",
	I: "Industry practice backed by published evidence, which is correlational.",
	O: "Optional, or something Google says it ignores. Shown, never scored.",
};

const TIERS: Check["tier"][] = ["G1", "G2", "E", "I", "O"];
const FLOW_LABELS: Record<Check["scopes"][number]["flow"], string> = { quick: "Quick", full: "Full" };

function Part({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="space-y-3">
			<h2 className="text-lg font-semibold">{title}</h2>
			{children}
		</section>
	);
}

function TierTable({ weights }: { weights: ReadinessMethodology["tierWeights"] }) {
	return (
		<Table>
			<TableHeader>
				<TableRow>
					<TableHead>Tier</TableHead>
					<TableHead>Meaning</TableHead>
					<TableHead className="text-right">Weight</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{TIERS.map((tier) => (
					<TableRow key={tier}>
						<TableCell className="whitespace-nowrap">
							<span className="font-mono text-xs">{tier}</span> {TIER_LABELS[tier]}
						</TableCell>
						<TableCell className="whitespace-normal text-muted-foreground">{TIER_MEANINGS[tier]}</TableCell>
						<TableCell className="text-right tabular-nums">{weights[tier]}</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

function CheckRow({ check }: { check: Check }) {
	return (
		<TableRow>
			<TableCell className="whitespace-normal align-top">
				<p className="font-medium">{check.title}</p>
				{check.parked && <p className="text-xs text-muted-foreground">Not scored yet. {check.parked}</p>}
			</TableCell>
			<TableCell className="align-top">
				<TierBadge tier={check.tier} optional={!check.scored} />
			</TableCell>
			<TableCell className="text-right align-top tabular-nums">{check.weight}</TableCell>
			<TableCell className="align-top text-xs text-muted-foreground">
				{check.scopes.map(({ flow, scope }) => (
					<p key={flow}>
						{FLOW_LABELS[flow]}, {scope === "page" ? "each page" : "whole site"}
					</p>
				))}
			</TableCell>
			<TableCell className="whitespace-normal align-top">
				<ul className="space-y-1 text-xs">
					{check.sources.map((source) => (
						<li key={source.url}>
							<a href={source.url} target="_blank" rel="noreferrer" className="underline underline-offset-2">
								{source.title}
							</a>
							<span className="text-muted-foreground"> · verified {source.verified}</span>
						</li>
					))}
				</ul>
			</TableCell>
		</TableRow>
	);
}

function MethodologyPage() {
	const methodology = Route.useLoaderData();
	const { tierWeights, cappedScore } = methodology;
	return (
		<main className="mx-auto min-h-screen max-w-5xl space-y-10 px-4 py-10 sm:px-6">
			<header className="space-y-2 border-b pb-6">
				<p className="text-sm font-medium text-muted-foreground">Methodology</p>
				<h1 className="text-3xl font-semibold">How the Site Readiness Score Works</h1>
				<p className="text-muted-foreground">
					The score, from 0 to 100, measures whether a business&apos;s website gives Google and other answer engines
					what their own documentation asks for. It scores the website, not how often AI names the business, and is
					never combined with those figures.
				</p>
			</header>

			<Part title="Evidence Tiers">
				<p className="text-sm text-muted-foreground">
					Every check rests on published sources, and its weight comes from how strong they are. Google&apos;s own
					requirements weigh most, since its AI features run on core Search.
				</p>
				<Card>
					<CardContent>
						<TierTable weights={tierWeights} />
					</CardContent>
				</Card>
			</Part>

			<Part title="How Checks Become a Score">
				<ul className="list-disc space-y-2 pl-5 text-sm">
					<li>A pass earns a check&apos;s full weight, a warning half, and a failure nothing.</li>
					<li>
						A check run on each page scores the share of audited pages that pass. Priority pages count double: the
						homepage, pages AI answers cite, pages for services where the business is losing to competitors and, when
						Search Console is connected, the pages it sends the most clicks to.
					</li>
					<li>
						A check that couldn&apos;t run, such as Core Web Vitals for a site without enough visitors, is left out
						rather than counted as a failure. Each score shows the share of total weight that was actually checked.
					</li>
					<li>
						If the site blocks the audit, what couldn&apos;t be checked counts as failing, and the report says why.
					</li>
				</ul>
			</Part>

			<Part title={`The Cap at ${cappedScore}`}>
				<p className="text-sm">
					A failed Google requirement (G1) on the homepage, on more than 1 in 5 priority pages, or across the whole site
					holds the score at {cappedScore} or below, however well everything else does. Problems like these can keep a
					site out of Google Search, so nothing else makes up for them.
				</p>
			</Part>

			<Part title="Quick and Full Audits">
				<ul className="list-disc space-y-2 pl-5 text-sm">
					<li>
						<span className="font-medium">Quick Audit:</span> the homepage, a sample of the site&apos;s pages and the
						pages AI answers cite, up to 15 in all, in a few minutes.
					</li>
					<li>
						<span className="font-medium">Full Audit:</span> every page up to a limit, run monthly, with checks only a
						whole-site crawl can make.
					</li>
				</ul>
				<p className="text-sm text-muted-foreground">
					A full audit checks more, so scores from the two are never compared. A score trend only joins audits of the
					same kind under the same scorecard version; this is version {methodology.scorecardVersion}.
				</p>
			</Part>

			<Part title="Why llms.txt and Markdown Don't Count">
				<p className="text-sm">
					Google says its AI features need no llms.txt file, Markdown copies of pages, special markup or content cut
					into chunks, and that Search ignores them. Some other engines and AI agents do use them, so they&apos;re
					listed as optional checks, but they never move the score.
				</p>
			</Part>

			<Part title="Every Check">
				<div className="flex flex-wrap gap-1.5">
					{TIERS.map((tier) => (
						<Badge key={tier} variant="outline">
							{tier}: {methodology.checks.filter((check) => check.tier === tier).length}
						</Badge>
					))}
				</div>
				<Card>
					<CardContent>
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Check</TableHead>
									<TableHead>Tier</TableHead>
									<TableHead className="text-right">Weight</TableHead>
									<TableHead>Audits</TableHead>
									<TableHead>Sources</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{TIERS.flatMap((tier) =>
									methodology.checks
										.filter((check) => check.tier === tier)
										.map((check) => <CheckRow key={check.id} check={check} />),
								)}
							</TableBody>
						</Table>
					</CardContent>
				</Card>
			</Part>
		</main>
	);
}
