import type { LocalReport } from "@workspace/service/local/report-pages";
import { describe, expect, it } from "vitest";
import { keyFindings } from "../report-findings";

const proportion = (successes: number, trials: number) => ({
	successes,
	trials,
	rate: trials === 0 ? null : successes / trials,
	low: trials === 0 ? null : Math.max(0, successes / trials - 0.1),
	high: trials === 0 ? null : Math.min(1, successes / trials + 0.1),
});

const tiers = { T1: 0, T2: 0, T3: 0, T4: 0, T5: 0 };

function report(overrides: Partial<LocalReport> = {}): LocalReport {
	return {
		kind: "prospect",
		subject: { name: "Pipe Pros", website: "https://pipepros.example" },
		since: new Date("2026-11-01T00:00:00Z"),
		until: new Date("2026-12-01T00:00:00Z"),
		generatedAt: new Date("2026-11-30T12:00:00Z"),
		areas: [{ id: "raleigh", name: "Raleigh" }],
		metrics: null,
		engines: [],
		canaryWeeks: 4,
		heatMaps: [],
		competition: [],
		sources: [],
		gaps: [],
		facts: {
			source: "entered",
			answers: 0,
			total: { claims: 0, match: 0, mismatch: 0, unverified: 0 },
			mismatches: [],
		},
		actions: null,
		readiness: null,
		...overrides,
	};
}

const metrics = (successes: number, trials: number) =>
	({
		mentionRate: proportion(successes, trials),
		byEngine: [],
		byArea: [],
		byPhrasing: [],
		shareOfVoice: { subjectMentions: successes, totalMentions: successes, share: null, competitors: [] },
		position: { average: null, ranked: 0, byCard: 0 },
		sentiment: {
			mentions: 0,
			judged: 0,
			counts: { positive: 0, neutral: 0, negative: 0, mixed: 0 },
			positive: proportion(0, 0),
		},
		trend: [],
		tiers,
	}) satisfies LocalReport["metrics"];

describe("keyFindings", () => {
	it("says nothing about sections with no answers", () => {
		expect(keyFindings(report())).toEqual([]);
	});

	it("leads with the mention rate and its interval", () => {
		const [first] = keyFindings(report({ metrics: metrics(3, 12) }));
		expect(first).toEqual({
			tone: "bad",
			text: "AI answers in your service areas named you in 25% of 12 answers (95% interval 15%–35%).",
		});
	});

	it("names the engines that name the business most and least", () => {
		const engine = (model: string, successes: number, trials: number) => ({
			model,
			mentionRate: proportion(successes, trials),
			tiers,
			approximation: false,
			canary: null,
		});
		const findings = keyFindings(report({ engines: [engine("chatgpt", 1, 10), engine("gemini", 6, 10)] }));
		expect(findings.map((f) => f.text)).toContain("Gemini named you most often (60%) and ChatGPT least (10%).");
	});

	it("points out the competitor that most outnames the business in an area", () => {
		const area = (name: string, subject: number, competitor: string, mentions: number) => ({
			areaId: name,
			areaName: name,
			mentionRate: proportion(subject, 10),
			shareOfVoice: { subjectMentions: subject, totalMentions: subject + mentions, share: null, competitors: [] },
			competitors: [{ name: competitor, website: null, mentions, rate: proportion(mentions, 10) }],
		});
		const findings = keyFindings(
			report({ competition: [area("Raleigh", 2, "Ace Plumbing", 5), area("Durham", 1, "Bolt Drains", 8)] }),
		);
		expect(findings).toContainEqual({
			tone: "bad",
			text: "In Durham, Bolt Drains was named in 8 answers; you were named in 1.",
		});
	});

	it("credits an area the business leads when no competitor outnames it anywhere", () => {
		const findings = keyFindings(
			report({
				competition: [
					{
						areaId: "raleigh",
						areaName: "Raleigh",
						mentionRate: proportion(6, 10),
						shareOfVoice: { subjectMentions: 6, totalMentions: 8, share: 0.75, competitors: [] },
						competitors: [{ name: "Ace Plumbing", website: null, mentions: 2, rate: proportion(2, 10) }],
					},
				],
			}),
		);
		expect(findings).toContainEqual({
			tone: "good",
			text: "In Raleigh, no tracked competitor was named more often than you.",
		});
	});

	it("counts wrong facts and names the kinds", () => {
		const mismatch = (kind: "phone" | "hours") => ({
			model: "chatgpt",
			tier: "T4" as const,
			askedAt: "2026-11-20T00:00:00Z",
			question: "pipe pros raleigh",
			kind,
			passage: "…",
			claimed: "x",
			onRecord: "y",
			verdict: "mismatch" as const,
			sources: [],
		});
		const findings = keyFindings(
			report({
				facts: {
					source: "entered",
					answers: 4,
					total: { claims: 6, match: 3, mismatch: 3, unverified: 0 },
					mismatches: [mismatch("phone"), mismatch("phone"), mismatch("hours")],
				},
			}),
		);
		expect(findings).toContainEqual({
			tone: "bad",
			text: "3 of 6 claims AI answers made about your business were wrong, including your phone number and hours.",
		});
	});
});
