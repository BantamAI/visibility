import type { CheckStatus } from "@workspace/site-audit";
import { e164 } from "../../answer-businesses/card";
import { Quoter } from "../checks/markup";
import { type MarkedBusiness, textOf } from "./site";

export interface MarkupOutcome {
	status: CheckStatus;
	text: string;
	pages: string[];
}

/** Types more general than any trade; a home-services business has a more specific one (Plumber, HVACBusiness, or at least HomeAndConstructionBusiness). */
const GENERIC = new Set(["LocalBusiness", "Organization"]);

const isNode = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function decimals(value: unknown): number {
	const written = textOf(value);
	if (!written || !Number.isFinite(Number(written))) return -1;
	return written.split(".")[1]?.length ?? 0;
}

/** Google's recommended properties the node lacks or gets wrong, as short phrases. */
function gaps(business: MarkedBusiness): string[] {
	const { node } = business;
	const found: string[] = [];
	const telephone = textOf(node.telephone);
	if (!telephone) found.push("no `telephone`");
	else if (!telephone.startsWith("+") || !e164(telephone)) found.push("a `telephone` without the country code (+1)");
	if (node.openingHoursSpecification === undefined && node.openingHours === undefined) found.push("no opening hours");
	if (!textOf(node.url)) found.push("no `url`");
	const geo = isNode(node.geo) ? node.geo : null;
	if (!geo || decimals(geo.latitude) < 0 || decimals(geo.longitude) < 0) found.push("no `geo` coordinates");
	else if (decimals(geo.latitude) < 5 || decimals(geo.longitude) < 5)
		found.push("`geo` with fewer than 5 decimal places");
	return found;
}

function required(business: MarkedBusiness): string[] {
	const missing: string[] = [];
	if (!textOf(business.node.name)) missing.push("`name`");
	if (!isNode(business.address) || !textOf(business.address.streetAddress)) missing.push("a PostalAddress `address`");
	return missing;
}

const listed = (items: readonly string[]) =>
	items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/**
 * Whether the site marks itself up as a local business the way Google's local business guide asks:
 * the most specific type, `name` and a street `address` (required), and telephone with country code,
 * hours, url and five-decimal coordinates (recommended). Judged on the fullest LocalBusiness node the
 * audited pages have, the homepage's first.
 */
export function localBusinessMarkup(businesses: readonly MarkedBusiness[]): MarkupOutcome {
	const local = businesses.filter((business) => business.local);
	if (local.length === 0) {
		const organization = businesses[0];
		return organization
			? {
					status: "fail",
					text: `The site marks itself up only as ${organization.type}, not as a LocalBusiness type.`,
					pages: [organization.page],
				}
			: { status: "fail", text: "No audited page marks the business up as a LocalBusiness.", pages: [] };
	}
	const scored = local.map((business) => ({ business, missing: required(business), gaps: gaps(business) }));
	const shortfall = (entry: (typeof scored)[number]) => entry.missing.length * 10 + entry.gaps.length;
	const best = scored.reduce((kept, entry) => (shortfall(entry) < shortfall(kept) ? entry : kept));
	const { business } = best;
	const quoter = new Quoter();
	const name = textOf(business.node.name);
	const subject = `${business.type}${name ? ` ${quoter.quote(name, 60)}` : ""}`;
	const problems = [
		...(GENERIC.has(business.type) ? ["the generic type; use the most specific one that fits"] : []),
		...best.gaps,
	];
	if (best.missing.length > 0) {
		const also = problems.length > 0 ? ` It also has ${listed(problems)}.` : "";
		return {
			status: "fail",
			text: `${subject} has no ${listed(best.missing)}, which Google requires.${also}`,
			pages: [business.page],
		};
	}
	if (problems.length > 0) {
		return { status: "warn", text: `${subject} has ${listed(problems)}.`, pages: [business.page] };
	}
	return {
		status: "pass",
		text: `${subject} has the required and recommended local business properties.`,
		pages: [business.page],
	};
}
