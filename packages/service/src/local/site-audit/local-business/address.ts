import type { PlaceAddress } from "../../../providers/places";

/** A US postal address in comparable form: lowercase, USPS abbreviations, unit apart from the street. */
export interface PostalParts {
	streetNumber: string | null;
	/** Street name words, with directionals and the suffix abbreviated ("n main st"). */
	street: string[];
	/** Suite, unit or apartment identifier alone ("200"). */
	unit: string | null;
	city: string | null;
	region: string | null;
	/** Five digits. */
	postalCode: string | null;
}

export type AddressVerdict = "match" | "unit-differs" | "mismatch";

const SUFFIXES: Record<string, string> = {
	alley: "aly",
	avenue: "ave",
	av: "ave",
	boulevard: "blvd",
	circle: "cir",
	court: "ct",
	cove: "cv",
	crossing: "xing",
	drive: "dr",
	expressway: "expy",
	freeway: "fwy",
	highway: "hwy",
	lane: "ln",
	loop: "loop",
	parkway: "pkwy",
	pike: "pike",
	place: "pl",
	plaza: "plz",
	road: "rd",
	route: "rte",
	square: "sq",
	street: "st",
	terrace: "ter",
	trail: "trl",
	turnpike: "tpke",
	way: "way",
};
const SUFFIX_FORMS = new Set(Object.values(SUFFIXES));

const DIRECTIONALS: Record<string, string> = {
	north: "n",
	south: "s",
	east: "e",
	west: "w",
	northeast: "ne",
	northwest: "nw",
	southeast: "se",
	southwest: "sw",
};
const DIRECTIONAL_FORMS = new Set(Object.values(DIRECTIONALS));

const UNIT_WORDS = /^(suite|ste|unit|apt|apartment|bldg|building|fl|floor|rm|room|#)$/;

/** Lowercase words with USPS suffix and directional abbreviations, so "North Main Street" reads as "n main st". */
export function addressWords(text: string): string[] {
	return text
		.normalize("NFKD")
		.toLowerCase()
		.replace(/#/g, " # ")
		.replace(/[^\p{L}\p{N}#]+/gu, " ")
		.trim()
		.split(" ")
		.filter(Boolean)
		.map((word) => SUFFIXES[word] ?? DIRECTIONALS[word] ?? word);
}

/** Splits "123 Main St Ste 200" into the number, the street words and the unit. */
function streetLine(line: string): Pick<PostalParts, "streetNumber" | "street" | "unit"> {
	const words = addressWords(line);
	const unitAt = words.findIndex((word) => UNIT_WORDS.test(word));
	const streetWords = unitAt === -1 ? words : words.slice(0, unitAt);
	const unit = unitAt === -1 ? null : (words.slice(unitAt + 1).find((word) => word !== "#") ?? null);
	const [first, ...rest] = streetWords;
	const numbered = first !== undefined && /^\d+[a-z]?$/.test(first);
	return { streetNumber: numbered ? first : null, street: numbered ? rest : streetWords, unit };
}

const TRAILING_COUNTRY = /^(usa|us|united states( of america)?)$/i;
const REGION_AND_ZIP = /^(.*?)[\s,]*\b([A-Za-z]{2})\.?\s*(\d{5})(?:-\d{4})?$/;
const REGION_ONLY = /^(.*?)[\s,]*\b([A-Za-z]{2})$/;

/** City, state and ZIP from what follows the street line: "Raleigh, NC 27601" or "Raleigh NC". */
function placeLine(rest: readonly string[]): Pick<PostalParts, "city" | "region" | "postalCode"> {
	const last = rest.at(-1) ?? "";
	const match = REGION_AND_ZIP.exec(last) ?? REGION_ONLY.exec(last);
	if (!match) return { city: rest[0] ?? null, region: null, postalCode: null };
	const city = match[1]?.trim() || (rest.length > 1 ? (rest.at(-2) ?? null) : null);
	return { city, region: (match[2] as string).toLowerCase(), postalCode: match[3] ?? null };
}

/** Reads a one-line US address such as "123 Main St, Suite 200, Raleigh, NC 27601". Null when it has no street number. */
export function parseAddress(text: string): PostalParts | null {
	const segments = text
		.split(/,|\n/)
		.map((segment) => segment.trim())
		.filter(Boolean);
	while (TRAILING_COUNTRY.test(segments.at(-1) ?? "")) segments.pop();
	const streetAt = segments.findIndex((segment) => /^\d+[A-Za-z]?\s+\S/.test(segment));
	if (streetAt === -1) return null;
	const street = streetLine(segments[streetAt] as string);
	const rest = segments.slice(streetAt + 1);
	const unitSegment = rest[0] && UNIT_WORDS.test(addressWords(rest[0])[0] ?? "") ? rest.shift() : undefined;
	const unit = street.unit ?? (unitSegment ? streetLine(unitSegment).unit : null);
	const place = placeLine(rest);
	return { ...street, unit, ...place, city: place.city ? addressWords(place.city).join(" ") : null };
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

/** A schema.org PostalAddress, or null when it gives no street address. */
export function fromPostalAddress(node: Record<string, unknown>): PostalParts | null {
	const line = text(node.streetAddress);
	if (!line) return null;
	const street = streetLine(line);
	const zip = text(node.postalCode)?.match(/\d{5}/)?.[0] ?? null;
	const city = text(node.addressLocality);
	return {
		...street,
		city: city ? addressWords(city).join(" ") : null,
		region: text(node.addressRegion)?.toLowerCase().slice(0, 2) ?? null,
		postalCode: zip,
	};
}

/** Google's address parts; null for a listing that shows no street address, as service-area businesses often don't. */
export function fromPlaceAddress(address: PlaceAddress): PostalParts | null {
	if (!address.streetNumber || !address.route) return address.formatted ? parseAddress(address.formatted) : null;
	return {
		streetNumber: address.streetNumber.toLowerCase(),
		street: addressWords(address.route),
		unit: address.subpremise ? (addressWords(address.subpremise).find((word) => !UNIT_WORDS.test(word)) ?? null) : null,
		city: address.locality ? addressWords(address.locality).join(" ") : null,
		region: address.region?.toLowerCase() ?? null,
		postalCode: address.postalCode?.match(/\d{5}/)?.[0] ?? null,
	};
}

/** The street name without its directional and suffix: "n main st" is "main". */
function core(street: readonly string[]): string {
	return street.filter((word) => !SUFFIX_FORMS.has(word) && !DIRECTIONAL_FORMS.has(word)).join(" ");
}

const differs = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b && a !== b);

function marker(street: readonly string[], forms: ReadonlySet<string>): string | undefined {
	return street.find((word) => forms.has(word));
}

/**
 * Whether two addresses name the same place. The street number and name must agree, and the ZIP
 * code (or, without one, the city) where both give it; a suite or unit on only one side, or a
 * different one, is a smaller difference.
 */
export function compareAddresses(a: PostalParts, b: PostalParts): AddressVerdict {
	if (a.streetNumber !== b.streetNumber || core(a.street) !== core(b.street)) return "mismatch";
	if (differs(marker(a.street, SUFFIX_FORMS), marker(b.street, SUFFIX_FORMS))) return "mismatch";
	if (differs(marker(a.street, DIRECTIONAL_FORMS), marker(b.street, DIRECTIONAL_FORMS))) return "mismatch";
	if (differs(a.postalCode, b.postalCode)) return "mismatch";
	if (!(a.postalCode && b.postalCode) && differs(a.city, b.city)) return "mismatch";
	return (a.unit ?? null) === (b.unit ?? null) ? "match" : "unit-differs";
}

/** Whether text shows the address's street number and name, however its suffix is written. */
export function textShowsStreet(pageText: string, address: PostalParts): boolean {
	const name = core(address.street);
	if (!address.streetNumber || !name) return false;
	const words = ` ${addressWords(pageText)
		.filter((word) => !SUFFIX_FORMS.has(word) && !DIRECTIONAL_FORMS.has(word))
		.join(" ")} `;
	return words.includes(` ${address.streetNumber} ${name} `);
}

export function formatAddress(parts: PostalParts): string {
	const street = [parts.streetNumber, ...parts.street].filter(Boolean).join(" ");
	const unit = parts.unit ? ` # ${parts.unit}` : "";
	const place = [parts.city, [parts.region?.toUpperCase(), parts.postalCode].filter(Boolean).join(" ")]
		.filter(Boolean)
		.join(", ");
	return [`${street}${unit}`, place].filter(Boolean).join(", ");
}
