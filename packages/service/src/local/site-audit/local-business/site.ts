import {
	isHtmlResponse,
	isOk,
	type PageArtifacts,
	type ParsedPage,
	parsePage,
	type SiteArtifacts,
} from "@workspace/site-audit";
import { e164 } from "../../answer-businesses/card";
import { type PageMarkup, readMarkup } from "../checks/markup";
import { LOCAL_BUSINESS_TYPES, ORGANIZATION_TYPES } from "../checks/schema-types";
import { fromPostalAddress, type PostalParts } from "./address";

/** A fetched HTML page the local checks read. */
export interface LocalPage {
	url: string;
	home: boolean;
	/** The contact or about page the homepage links to. */
	trust: boolean;
	parsed: ParsedPage;
	markup: PageMarkup;
	html: string;
}

type Node = Record<string, unknown>;

/** A business marked up on the site: an Organization or one of its subtypes. */
export interface MarkedBusiness {
	page: string;
	type: string;
	local: boolean;
	node: Node;
	/** The node's `address`, followed when it's an `@id` reference. */
	address: unknown;
}

/** What the site itself says about the business, which is all of the comparison the audit stores. */
export interface SiteDetails {
	name: string | null;
	/** E.164: marked-up first, then `tel:` links, then numbers in the homepage and contact page text. */
	phones: string[];
	/** The marked-up street address. */
	address: PostalParts | null;
	/** The marked-up address as the site writes it. */
	addressText: string | null;
}

/** The audited pages that loaded, plus the contact and about pages upstream fetched from the homepage's links. */
export function localPages(site: SiteArtifacts, audited: readonly PageArtifacts[]): LocalPage[] {
	const pages: LocalPage[] = [];
	const add = (url: string, fetched: PageArtifacts["html"] | undefined, home: boolean, trust: boolean) => {
		if (!isOk(fetched) || !isHtmlResponse(fetched)) return;
		if (pages.some((page) => page.url === url || page.url === fetched.url)) {
			if (trust) for (const page of pages.filter((p) => p.url === url || p.url === fetched.url)) page.trust = true;
			return;
		}
		pages.push({
			url,
			home,
			trust,
			parsed: parsePage(fetched.url, fetched.body),
			markup: readMarkup(fetched.url, fetched.body, fetched.headers),
			html: fetched.body,
		});
	};
	// gatherSite always puts the homepage first.
	for (const [index, page] of audited.entries()) add(page.url, page.html, index === 0, false);
	for (const linked of [site.trust.contact, site.trust.about]) {
		if (linked.href) add(linked.href, linked.fetched, false, true);
	}
	return pages;
}

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && !Array.isArray(value);

export const textOf = (value: unknown): string | null => {
	if (typeof value === "string") return value.trim() || null;
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	return null;
};

export function typesOf(node: Node): string[] {
	const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
	return types
		.filter((type): type is string => typeof type === "string")
		.map((type) => type.replace(/^(https?:\/\/schema\.org\/|schema:)/i, "").trim());
}

function hostOf(url: string, base: string): string | null {
	try {
		return new URL(url, base).hostname.toLowerCase().replace(/^www\./, "");
	} catch {
		return null;
	}
}

/** A business with no URL of its own, or one on this site, is the site's; a partner or directory isn't. */
function isOwn(node: Node, page: string): boolean {
	const urls = [node.url, node["@id"]].flatMap((value) => textOf(value) ?? []);
	return urls.length === 0 || urls.some((url) => hostOf(url, page) === hostOf(page, page));
}

/** ["LocalBusiness", "Plumber"] is a Plumber: the most specific LocalBusiness type, else an Organization type. */
function businessType(node: Node): { type: string; local: boolean } | null {
	const types = typesOf(node);
	const localTypes = types.filter((type) => LOCAL_BUSINESS_TYPES.has(type));
	const local = localTypes.find((type) => type !== "LocalBusiness") ?? localTypes[0];
	if (local) return { type: local, local: true };
	const organization = types.find((type) => ORGANIZATION_TYPES.has(type));
	return organization ? { type: organization, local: false } : null;
}

/** The node's address, followed when it's only an `@id` reference to another node on the page. */
function addressOf(node: Node, byId: ReadonlyMap<string | null, Node>): unknown {
	const { address } = node;
	if (!isNode(address) || Object.keys(address).length !== 1) return address;
	return byId.get(textOf(address["@id"])) ?? address;
}

/** The site's own marked-up businesses: LocalBusiness types before plain Organizations, homepage first. */
export function markedBusinesses(pages: readonly LocalPage[]): MarkedBusiness[] {
	const found: MarkedBusiness[] = [];
	for (const page of [...pages].sort((a, b) => Number(b.home) - Number(a.home))) {
		const nodes = page.parsed.jsonLd.filter(isNode);
		const byId = new Map(nodes.map((node) => [textOf(node["@id"]), node] as const));
		for (const node of nodes) {
			const kind = businessType(node);
			if (!kind || !isOwn(node, page.url)) continue;
			found.push({ page: page.url, ...kind, node, address: addressOf(node, byId) });
		}
	}
	return found.sort((a, b) => Number(b.local) - Number(a.local));
}

const NANP = /(?:\+?1[\s.-]?)?\(?\b([2-9]\d{2})\)?[\s.-]?([2-9]\d{2})[\s.-]?(\d{4})\b/g;

function textPhones(text: string): string[] {
	return [...text.matchAll(NANP)].flatMap((match) => e164(`${match[1]}${match[2]}${match[3]}`) ?? []);
}

function postalLine(address: unknown): string | null {
	if (typeof address === "string") return address.trim() || null;
	if (!isNode(address)) return null;
	const parts = [address.streetAddress, address.addressLocality, address.addressRegion, address.postalCode];
	return parts.map(textOf).filter(Boolean).join(", ") || null;
}

/** Marked-up numbers first, then `tel:` links, then numbers written on the homepage and contact or about page. */
function sitePhones(pages: readonly LocalPage[], businesses: readonly MarkedBusiness[]): string[] {
	const written = [
		...businesses.map((business) => textOf(business.node.telephone)),
		...pages.flatMap((page) => page.markup.telephones),
	].flatMap((phone) => e164(phone) ?? []);
	const inText = pages.filter((page) => page.home || page.trust).flatMap((page) => textPhones(page.parsed.text));
	return [...new Set([...written, ...inText])];
}

export function siteDetails(pages: readonly LocalPage[], businesses: readonly MarkedBusiness[]): SiteDetails {
	const [main] = businesses;
	return {
		name: main ? textOf(main.node.name) : null,
		phones: sitePhones(pages, businesses),
		address: main && isNode(main.address) ? fromPostalAddress(main.address) : null,
		addressText: main ? postalLine(main.address) : null,
	};
}
