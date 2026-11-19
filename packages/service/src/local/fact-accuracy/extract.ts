import { z } from "zod";
import { e164, textOrNull } from "../answer-businesses/card";
import { clockTime, OPERATING_STATUSES, type OperatingStatus, WEEKDAYS, type Weekday } from "./facts";

/** Bump when extraction changes, so every branded answer's claims are listed again. */
export const FACT_CLAIMS_VERSION = 1;

export const FACT_KINDS = [
	"hours",
	"phone",
	"service_area",
	"service",
	"licensed",
	"insured",
	"status",
	"price",
] as const;
export type FactKind = (typeof FACT_KINDS)[number];

const MAX_ANSWER_CHARS = 30_000;
const MAX_CLAIMS = 40;
const INLINE_DATA = /data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;

export const factClaimsSchema = z.object({
	claims: z.array(
		z.object({
			kind: z.enum(FACT_KINDS),
			passage: z.string(),
			sourceUrl: z.string().nullable(),
			affirms: z.boolean(),
			days: z.array(z.enum(WEEKDAYS)),
			opens: z.string().nullable(),
			closes: z.string().nullable(),
			roundTheClock: z.boolean(),
			phone: z.string().nullable(),
			city: z.string().nullable(),
			state: z.string().nullable(),
			service: z.string().nullable(),
			priceLow: z.number().nullable(),
			priceHigh: z.number().nullable(),
			status: z.enum(OPERATING_STATUSES).nullable(),
			licenseNumber: z.string().nullable(),
		}),
	),
});

export type ExtractedClaims = z.infer<typeof factClaimsSchema>;

/** What an answer says about the business, one fact per claim. */
export type FactClaim =
	| {
			kind: "hours";
			/** Empty when the answer gives times without days. */
			days: Weekday[];
			/** False: the answer says it's closed on `days`. */
			open: boolean;
			opens: string | null;
			closes: string | null;
			roundTheClock: boolean;
	  }
	| { kind: "phone"; phone: string }
	| { kind: "service_area"; city: string; state: string | null; serves: boolean }
	| { kind: "service"; service: string; offers: boolean }
	| { kind: "licensed"; licensed: boolean; licenseNumber: string | null }
	| { kind: "insured"; insured: boolean }
	| { kind: "status"; status: OperatingStatus }
	| { kind: "price"; service: string | null; low: number; high: number | null };

export interface ExtractedClaim {
	position: number;
	kind: FactKind;
	/** The answer's own words, as it gives them. */
	passage: string;
	/** The link the answer gives for the passage, when it gives one. */
	sourceUrl: string | null;
	claim: FactClaim;
}

export interface ClaimSubject {
	business: string;
	aliases: readonly string[];
	/** Where the subject is, such as "Raleigh, NC", so a namesake elsewhere isn't taken for it. */
	place: string | null;
}

export function claimsPrompt(subject: ClaimSubject, question: string, answer: string): string {
	const text = answer.replace(INLINE_DATA, "").slice(0, MAX_ANSWER_CHARS);
	const names = [subject.business, ...subject.aliases].map((name) => `"${name}"`).join(" or ");
	const where = subject.place ? ` in ${subject.place}` : "";
	return `Someone asked an AI assistant: "${question}"

Below is its answer. List the factual claims the answer makes about one business: ${names}${where}. These claims will be checked against the business's own records, so list only what the answer actually states.

Kinds of claim:
- hours: when it's open or closed
- phone: a phone number for it
- service_area: a city or town it serves, or says it doesn't
- service: a service or job it does, or says it doesn't
- licensed: that it is licensed, or is not (a license number counts)
- insured: that it is insured, or is not
- status: that it's operating, temporarily closed or permanently closed
- price: a price or price range it charges

Rules:
- Only claims about this business. Skip other businesses, a namesake the answer places somewhere else, and statements about businesses in general or the law ("plumbers in North Carolina must be licensed").
- For a company with several locations, only claims about this location. Other branches and the cities they're in aren't places this business serves; skip them.
- Only what the answer states as fact. Skip advice to check or call, statements that it couldn't find or verify something, and guesses ("may", "might", "likely", "typically" said of businesses in general).
- If the answer says it found no license, or no record of one, for this business, that is a licensed claim with affirms false.
- One fact per claim: give each day range of hours, each service and each city its own claim.
- passage: copy the answer's words exactly, the shortest sentence or list item that states the claim.
- sourceUrl: the link the answer attaches to that passage, if it attaches one; otherwise null.
- affirms: true when the answer says it is, does, serves or is open; false when it says it isn't, doesn't, doesn't serve or is closed.

Fields by kind (set every other field to null, false or an empty list):
- hours: days (mon, tue, wed, thu, fri, sat, sun; empty if the answer gives times without days), opens and closes as 24-hour "HH:MM" ("24:00" for midnight at the end of the day), roundTheClock true for "24/7" or "24 hours". For "closed on Sundays", days ["sun"] and affirms false.
- phone: phone, as written.
- service_area: city, and state as its two-letter code if the answer gives or clearly implies it.
- service: service, in a few words ("water heater installation").
- licensed: licenseNumber if the answer gives one.
- price: service it's for, if given; priceLow and priceHigh in US dollars (priceHigh null for a single or "from" price).
- status: status.

If the answer makes no such claim about the business, return an empty list.

<answer>
${text}
</answer>`;
}

/** Lowercase letters and digits only, so markdown, quotes and spacing don't hide a passage. */
const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const STATE = /^[A-Za-z]{2}$/;

type RawClaim = ExtractedClaims["claims"][number];

function hoursOf(raw: RawClaim): FactClaim | null {
	const opens = clockTime(raw.opens);
	const closes = clockTime(raw.closes);
	const days = WEEKDAYS.filter((day) => raw.days.includes(day));
	if (raw.roundTheClock) return { kind: "hours", days, open: true, opens: null, closes: null, roundTheClock: true };
	if (!raw.affirms)
		return days.length > 0
			? { kind: "hours", days, open: false, opens: null, closes: null, roundTheClock: false }
			: null;
	if (!opens && !closes && days.length === 0) return null;
	return { kind: "hours", days, open: true, opens, closes, roundTheClock: false };
}

function serviceAreaOf(raw: RawClaim): FactClaim | null {
	const city = textOrNull(raw.city);
	const state = textOrNull(raw.state);
	if (!city) return null;
	return {
		kind: "service_area",
		city,
		state: state && STATE.test(state) ? state.toUpperCase() : null,
		serves: raw.affirms,
	};
}

function priceOf(raw: RawClaim): FactClaim | null {
	const low = raw.priceLow ?? raw.priceHigh;
	if (low === null || !(low >= 0)) return null;
	const high = raw.priceHigh !== null && raw.priceHigh > low ? raw.priceHigh : null;
	return { kind: "price", service: textOrNull(raw.service), low, high };
}

const CLAIM_READERS: Record<FactKind, (raw: RawClaim) => FactClaim | null> = {
	hours: hoursOf,
	phone: (raw) => {
		const phone = e164(raw.phone);
		return phone ? { kind: "phone", phone } : null;
	},
	service_area: serviceAreaOf,
	service: (raw) => {
		const service = textOrNull(raw.service);
		return service ? { kind: "service", service, offers: raw.affirms } : null;
	},
	licensed: (raw) => ({ kind: "licensed", licensed: raw.affirms, licenseNumber: textOrNull(raw.licenseNumber) }),
	insured: (raw) => ({ kind: "insured", insured: raw.affirms }),
	status: (raw) => (raw.status ? { kind: "status", status: raw.status } : null),
	price: priceOf,
};

/**
 * The model's claims, kept only when their passage is the answer's own words, so a claim the model
 * made up never reaches a report. A link is kept only when the answer gives it.
 */
export function claimsFrom(extracted: ExtractedClaims, answer: string, citedUrls: readonly string[]): ExtractedClaim[] {
	const answerBare = bare(answer);
	const links = new Set(citedUrls);
	const seen = new Set<string>();
	const claims: ExtractedClaim[] = [];
	for (const raw of extracted.claims) {
		const passage = textOrNull(raw.passage);
		if (!passage || !answerBare.includes(bare(passage)) || bare(passage) === "") continue;
		const claim = CLAIM_READERS[raw.kind](raw);
		if (!claim) continue;
		const key = JSON.stringify(claim);
		if (seen.has(key)) continue;
		seen.add(key);
		const url = textOrNull(raw.sourceUrl);
		claims.push({
			position: claims.length + 1,
			kind: claim.kind,
			passage,
			sourceUrl: url && (links.has(url) || answer.includes(url)) ? url : null,
			claim,
		});
		if (claims.length === MAX_CLAIMS) break;
	}
	return claims;
}
