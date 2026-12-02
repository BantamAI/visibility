import { getModelMeta } from "@workspace/config/models";
import type { LocalReport } from "@workspace/service/local/report-pages";

export interface Finding {
	tone: "good" | "bad" | "neutral";
	text: string;
}

const pct = (value: number | null) => (value === null ? "–" : `${Math.round(value * 100)}%`);
const answers = (count: number) => `${count.toLocaleString()} ${count === 1 ? "answer" : "answers"}`;

const FACT_NAMES: Record<string, string> = {
	hours: "hours",
	phone: "phone number",
	service_area: "service area",
	service: "services",
	licensed: "licensing",
	insured: "insurance",
	status: "open or closed status",
	price: "prices",
};

function mentionFinding(report: LocalReport): Finding | null {
	const rate = report.metrics?.mentionRate;
	if (!rate || rate.trials === 0) return null;
	return {
		tone: (rate.rate ?? 0) >= 0.5 ? "good" : "bad",
		text: `AI answers in your service areas named you in ${pct(rate.rate)} of ${answers(rate.trials)} (95% interval ${pct(rate.low)}–${pct(rate.high)}).`,
	};
}

function engineFinding(report: LocalReport): Finding | null {
	const engines = report.engines.filter((engine) => engine.mentionRate.trials > 0);
	if (engines.length < 2) return null;
	const byRate = [...engines].sort((a, b) => (b.mentionRate.rate ?? 0) - (a.mentionRate.rate ?? 0));
	const best = byRate[0];
	const worst = byRate[byRate.length - 1];
	if (best.mentionRate.rate === worst.mentionRate.rate) return null;
	return {
		tone: "neutral",
		text: `${getModelMeta(best.model).label} named you most often (${pct(best.mentionRate.rate)}) and ${getModelMeta(worst.model).label} least (${pct(worst.mentionRate.rate)}).`,
	};
}

/** The competitor that most outnames the subject in any one area, or else the area the subject leads. */
function competitorFinding(report: LocalReport): Finding | null {
	let ahead: { area: string; name: string; mentions: number; subject: number } | null = null;
	let leading: string | null = null;
	for (const area of report.competition) {
		const subject = area.shareOfVoice.subjectMentions;
		const top = area.competitors[0];
		if (!top || top.mentions === 0) continue;
		if (top.mentions > subject && (!ahead || top.mentions - subject > ahead.mentions - ahead.subject))
			ahead = { area: area.areaName, name: top.name, mentions: top.mentions, subject };
		else if (top.mentions <= subject) leading ??= area.areaName;
	}
	if (ahead)
		return {
			tone: "bad",
			text: `In ${ahead.area}, ${ahead.name} was named in ${answers(ahead.mentions)}; you were named in ${ahead.subject}.`,
		};
	if (leading) return { tone: "good", text: `In ${leading}, no tracked competitor was named more often than you.` };
	return null;
}

function gapFinding(report: LocalReport): Finding | null {
	const gaps = report.gaps.flatMap((area) => area.gaps);
	if (gaps.length === 0) return null;
	const top = [...gaps].sort((a, b) => b.score - a.score)[0];
	const domains = new Set(gaps.map((gap) => gap.domain)).size;
	return {
		tone: "bad",
		text: `${domains.toLocaleString()} ${domains === 1 ? "source cites" : "sources cite"} your competitors in AI answers but never you, led by ${top.domain}.`,
	};
}

function factFinding(report: LocalReport): Finding | null {
	const { total, mismatches } = report.facts;
	if (total.claims === 0) return null;
	if (total.mismatch === 0)
		return { tone: "good", text: "Every claim AI answers made about your business that we could check was right." };
	const kinds = [...new Set(mismatches.map((claim) => FACT_NAMES[claim.kind] ?? claim.kind))].slice(0, 2);
	return {
		tone: "bad",
		text: `${total.mismatch.toLocaleString()} of ${total.claims.toLocaleString()} claims AI answers made about your business were wrong${kinds.length > 0 ? `, including your ${kinds.join(" and ")}` : ""}.`,
	};
}

/** A prospect audit's headline points, each from one section of the report. */
export function keyFindings(report: LocalReport): Finding[] {
	return [
		mentionFinding(report),
		engineFinding(report),
		competitorFinding(report),
		gapFinding(report),
		factFinding(report),
	].filter((finding): finding is Finding => finding !== null);
}
