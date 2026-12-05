import type { CheckStatus, Fetched } from "@workspace/site-audit";
import type { BusinessProfile } from "../../../providers/places";
import type { SiteAuditLocalComparison, SiteAuditLocalVerdict } from "../../schema";
import { Quoter } from "../checks/markup";
import {
	compareAddresses,
	formatAddress,
	fromPlaceAddress,
	type PostalParts,
	parseAddress,
	textShowsStreet,
} from "./address";
import type { LocalPage, SiteDetails } from "./site";

/** The Business Profile the subject is anchored on, while the audit holds it; or why there isn't one. */
export type ProfileLookup = { state: "found"; profile: BusinessProfile } | { state: "none"; reason: string };

/** What the subject's own record says: its name, and its contact's phone and address. */
export interface RecordedDetails {
	name: string;
	phones: string[];
	address: string | null;
}

export interface LocalOutcome {
	status: CheckStatus;
	text: string;
	comparisons: SiteAuditLocalComparison[];
}

const LEGAL_WORDS = new Set([
	"the",
	"llc",
	"inc",
	"co",
	"corp",
	"company",
	"ltd",
	"incorporated",
	"corporation",
	"pllc",
	"lp",
	"llp",
]);

function nameKey(name: string): string {
	return name
		.normalize("NFKD")
		.toLowerCase()
		.replace(/&/g, " and ")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim()
		.split(" ")
		.filter((word) => word && !LEGAL_WORDS.has(word))
		.join(" ");
}

/** The same name once legal suffixes and punctuation are set aside; close when one contains the other. */
export function compareNames(a: string, b: string): "match" | "close" | "mismatch" {
	const left = nameKey(a);
	const right = nameKey(b);
	if (!left || !right) return "mismatch";
	if (left === right) return "match";
	return ` ${left} `.includes(` ${right} `) || ` ${right} `.includes(` ${left} `) ? "close" : "mismatch";
}

const STATUS_OF: Record<SiteAuditLocalVerdict, CheckStatus> = {
	match: "pass",
	close: "warn",
	"unit-differs": "warn",
	missing: "warn",
	mismatch: "fail",
};
const RANK: Record<CheckStatus, number> = { fail: 3, warn: 2, pass: 1, info: 0, not_checked: 0 };

export function worst(statuses: readonly CheckStatus[]): CheckStatus | null {
	return statuses.reduce<CheckStatus | null>((acc, s) => (acc === null || RANK[s] > RANK[acc] ? s : acc), null);
}

const SOURCE_NAMES = { "business-profile": "the Business Profile's", record: "the one on record" } as const;

interface Line {
	comparison: SiteAuditLocalComparison;
	text: string;
}

function nameLine(
	site: SiteDetails,
	home: LocalPage | undefined,
	reference: string,
	against: SiteAuditLocalComparison["against"],
	quoter: Quoter,
): Line {
	const theirs = SOURCE_NAMES[against];
	const comparison = (verdict: SiteAuditLocalVerdict) => ({ part: "name" as const, against, verdict });
	if (site.name) {
		const verdict = compareNames(site.name, reference);
		const shown = quoter.quote(site.name, 60);
		const how = { match: "matches", close: "is close to, but not the same as,", mismatch: "differs from" }[verdict];
		return { comparison: comparison(verdict), text: `Name: the marked-up name ${shown} ${how} ${theirs}.` };
	}
	const onHome = home && nameKey(`${home.parsed.title} ${home.parsed.text}`).includes(nameKey(reference));
	return onHome
		? { comparison: comparison("match"), text: `Name: the homepage shows ${theirs} name; it isn't marked up.` }
		: { comparison: comparison("missing"), text: `Name: neither the markup nor the homepage shows ${theirs} name.` };
}

function phoneLine(
	site: SiteDetails,
	reference: readonly string[],
	recorded: readonly string[],
	against: SiteAuditLocalComparison["against"],
): Line {
	const theirs = SOURCE_NAMES[against];
	const comparison = (verdict: SiteAuditLocalVerdict) => ({ part: "phone" as const, against, verdict });
	if (site.phones.length === 0) {
		return { comparison: comparison("missing"), text: "Phone: the audited pages show no phone number." };
	}
	if (site.phones.some((phone) => reference.includes(phone))) {
		return { comparison: comparison("match"), text: `Phone: the site shows ${theirs} number.` };
	}
	const listed = site.phones.slice(0, 3).join(", ");
	if (against === "business-profile" && site.phones.some((phone) => recorded.includes(phone))) {
		return {
			comparison: comparison("close"),
			text: `Phone: the site shows a number on record (${listed}), but not the Business Profile's.`,
		};
	}
	return { comparison: comparison("mismatch"), text: `Phone: none of the site's numbers (${listed}) is ${theirs}.` };
}

function addressLine(
	site: SiteDetails,
	pages: readonly LocalPage[],
	reference: PostalParts,
	against: SiteAuditLocalComparison["against"],
	quoter: Quoter,
): Line {
	const theirs = SOURCE_NAMES[against];
	const comparison = (verdict: SiteAuditLocalVerdict) => ({ part: "address" as const, against, verdict });
	if (site.address) {
		const verdict = compareAddresses(site.address, reference);
		const shown = quoter.quote(site.addressText ?? formatAddress(site.address), 80);
		const how = {
			match: "matches",
			"unit-differs": "is the same street address but a different suite or unit from",
			mismatch: "is a different address from",
		}[verdict];
		return { comparison: comparison(verdict), text: `Address: the marked-up address ${shown} ${how} ${theirs}.` };
	}
	const showing = pages.find((page) => (page.home || page.trust) && textShowsStreet(page.parsed.text, reference));
	if (showing) {
		return {
			comparison: comparison("match"),
			text: `Address: ${showing.home ? "the homepage" : "the contact or about page"} shows ${theirs} street address; it isn't marked up.`,
		};
	}
	return {
		comparison: comparison("missing"),
		text: `Address: neither the markup nor the homepage, contact or about page shows ${theirs} street address.`,
	};
}

function outcomeOf(lines: readonly Line[], notes: readonly string[]): LocalOutcome {
	const status = worst(lines.map((line) => STATUS_OF[line.comparison.verdict]));
	return {
		status: status ?? "not_checked",
		text: [...lines.map((line) => line.text), ...notes].join("\n"),
		comparisons: lines.map((line) => line.comparison),
	};
}

/**
 * Compares the name, address and phone the site shows with the Business Profile's and the record's.
 * Google's values are compared here and never written into the result.
 */
export function napConsistency(
	pages: readonly LocalPage[],
	site: SiteDetails,
	profile: ProfileLookup,
	recorded: RecordedDetails,
): LocalOutcome {
	const quoter = new Quoter();
	const home = pages.find((page) => page.home);
	const lines: Line[] = [];
	const notes: string[] = [];

	if (profile.state === "found") {
		const { name, phone, address } = profile.profile;
		if (name) lines.push(nameLine(site, home, name, "business-profile", quoter));
		if (phone) lines.push(phoneLine(site, [phone], recorded.phones, "business-profile"));
		const street = fromPlaceAddress(address);
		if (street) lines.push(addressLine(site, pages, street, "business-profile", quoter));
		else
			notes.push(
				"The Business Profile shows no street address, as service-area businesses often don't, so the site's address wasn't compared with it.",
			);
	} else {
		notes.push(`Not compared with the Business Profile: ${profile.reason}`);
	}

	if (recorded.phones.length > 0) lines.push(phoneLine(site, recorded.phones, recorded.phones, "record"));
	const recordedStreet = recorded.address ? parseAddress(recorded.address) : null;
	if (recordedStreet) lines.push(addressLine(site, pages, recordedStreet, "record", quoter));
	if (profile.state !== "found") lines.unshift(nameLine(site, home, recorded.name, "record", quoter));

	if (lines.length === 0) {
		return { status: "not_checked", text: notes.join("\n") || "Nothing to compare with.", comparisons: [] };
	}
	return outcomeOf(lines, notes);
}

export interface WebsiteFetcher {
	get(url: string): Promise<Fetched>;
}

const bareHost = (url: string) => {
	try {
		return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
	} catch {
		return null;
	}
};

/** Whether the Business Profile's website is the audited site, or an address that redirects there. */
export async function gbpWebsite(
	profile: ProfileLookup,
	origin: string,
	aliasHosts: readonly string[],
	fetcher: WebsiteFetcher,
): Promise<LocalOutcome> {
	if (profile.state !== "found") return { status: "not_checked", text: profile.reason, comparisons: [] };
	const comparison = (verdict: SiteAuditLocalVerdict) => [
		{ part: "website" as const, against: "business-profile" as const, verdict },
	];
	const { website } = profile.profile;
	if (!website) {
		return { status: "fail", text: "The Business Profile lists no website.", comparisons: comparison("missing") };
	}
	const host = bareHost(website);
	const siteHost = bareHost(origin);
	if (host && (host === siteHost || aliasHosts.includes(host))) {
		const path = new URL(website).pathname;
		const where = path === "/" || path === "" ? "the homepage" : "a page";
		return {
			status: "pass",
			text: `The Business Profile links to ${where} on the audited site.`,
			comparisons: comparison("match"),
		};
	}
	const fetched = /^https?:\/\//i.test(website) ? await fetcher.get(website) : undefined;
	if (fetched?.kind === "response" && bareHost(fetched.url) === siteHost) {
		return {
			status: "warn",
			text: "The Business Profile links to another address that redirects to the audited site. Link to the site directly.",
			comparisons: comparison("close"),
		};
	}
	return {
		status: "fail",
		text: "The Business Profile links to a different website, not the audited site.",
		comparisons: comparison("mismatch"),
	};
}
