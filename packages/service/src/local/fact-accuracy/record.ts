import { db } from "@workspace/lib/db/db";
import { and, eq, isNull } from "drizzle-orm";
import { e164 } from "../answer-businesses/card";
import {
	businessContacts,
	type SubjectFactsRecord,
	subjectFacts,
	subjectServiceAreas,
	subjectServices,
} from "../schema";
import {
	type BusinessFacts,
	clockTime,
	minutesOf,
	NO_FACTS,
	OPERATING_STATUSES,
	type OpenInterval,
	type OperatingStatus,
	type PriceRange,
	WEEKDAYS,
	type WeeklyHours,
} from "./facts";

export class SubjectFactsError extends Error {
	override name = "SubjectFactsError";
}

/**
 * A linked client's facts as the platform's facts API serves them. The client isn't built yet
 * (platform E53-S9), so no subject has any and every subject is checked against entered facts.
 */
export type LoadApiFacts = (subjectId: string) => Promise<Partial<Omit<BusinessFacts, "source" | "areas">> | null>;

export interface EnteredFacts {
	hours: WeeklyHours | null;
	emergency24h: boolean | null;
	otherPhones: string[];
	licensed: boolean | null;
	licenseNumbers: string[];
	insured: boolean | null;
	status: OperatingStatus | null;
	otherServices: string[];
	servicesNotOffered: string[];
	prices: PriceRange[];
}

const NOTHING_ENTERED: EnteredFacts = {
	hours: null,
	emergency24h: null,
	otherPhones: [],
	licensed: null,
	licenseNumbers: [],
	insured: null,
	status: null,
	otherServices: [],
	servicesNotOffered: [],
	prices: [],
};

const entered = (row: SubjectFactsRecord | undefined): EnteredFacts =>
	row
		? {
				hours: row.hours,
				emergency24h: row.emergency24h,
				otherPhones: row.otherPhones,
				licensed: row.licensed,
				licenseNumbers: row.licenseNumbers,
				insured: row.insured,
				status: row.status,
				otherServices: row.otherServices,
				servicesNotOffered: row.servicesNotOffered,
				prices: row.prices,
			}
		: NOTHING_ENTERED;

export async function getEnteredFacts(subjectId: string): Promise<EnteredFacts & { updatedAt: Date | null }> {
	const [row] = await db.select().from(subjectFacts).where(eq(subjectFacts.subjectId, subjectId)).limit(1);
	return { ...entered(row), updatedAt: row?.updatedAt ?? null };
}

const unique = (values: readonly string[]) => {
	const seen = new Set<string>();
	return values.filter((value) => {
		const key = value.toLowerCase();
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
};

/**
 * Everything the subject's record says: its contact's phone, its service areas and services, and the
 * facts staff entered, with the facts API's taking precedence for a linked client. Runs in the
 * caller's subject scope.
 */
export async function loadBusinessFacts(subjectId: string, loadApiFacts?: LoadApiFacts): Promise<BusinessFacts> {
	const [[row], [contact], areas, services, api] = await Promise.all([
		db.select().from(subjectFacts).where(eq(subjectFacts.subjectId, subjectId)).limit(1),
		db
			.select({ phone: businessContacts.phone })
			.from(businessContacts)
			.where(and(eq(businessContacts.subjectId, subjectId), isNull(businessContacts.competitorName)))
			.limit(1),
		db
			.select({
				name: subjectServiceAreas.name,
				centerLat: subjectServiceAreas.centerLat,
				centerLng: subjectServiceAreas.centerLng,
				radiusMeters: subjectServiceAreas.radiusMeters,
				polygon: subjectServiceAreas.polygon,
			})
			.from(subjectServiceAreas)
			.where(eq(subjectServiceAreas.subjectId, subjectId)),
		db
			.select({ name: subjectServices.name, jobs: subjectServices.jobs })
			.from(subjectServices)
			.where(eq(subjectServices.subjectId, subjectId)),
		loadApiFacts ? loadApiFacts(subjectId) : null,
	]);
	const facts = entered(row);
	const base: BusinessFacts = {
		...NO_FACTS,
		source: "entered",
		phones: unique([...(contact?.phone ? [contact.phone] : []), ...facts.otherPhones]),
		hours: facts.hours,
		emergency24h: facts.emergency24h,
		licensed: facts.licensed,
		licenseNumbers: facts.licenseNumbers,
		insured: facts.insured,
		status: facts.status,
		services: unique([...services.flatMap(({ name, jobs }) => [name, ...jobs]), ...facts.otherServices]),
		servicesNotOffered: facts.servicesNotOffered,
		prices: facts.prices,
		areas,
	};
	if (!api) return base;
	const fromApi = Object.fromEntries(Object.entries(api).filter(([, value]) => value !== undefined));
	return { ...base, ...fromApi, source: "facts-api" };
}

function interval(value: { opens: string; closes: string }): OpenInterval {
	const opens = clockTime(value.opens);
	const closes = clockTime(value.closes);
	if (!opens || !closes) throw new SubjectFactsError("Enter hours as times such as 08:00 and 17:00");
	if (minutesOf(closes) <= minutesOf(opens)) throw new SubjectFactsError("Each day has to close after it opens");
	return { opens, closes };
}

function weeklyHours(input: Record<string, { opens: string; closes: string }[]> | null): WeeklyHours | null {
	if (!input) return null;
	const hours = {} as WeeklyHours;
	for (const day of WEEKDAYS) {
		const intervals = (input[day] ?? []).map(interval).sort((a, b) => minutesOf(a.opens) - minutesOf(b.opens));
		if (intervals.some((current, i) => i > 0 && minutesOf(current.opens) < minutesOf(intervals[i - 1].closes)))
			throw new SubjectFactsError("A day's hours can't overlap");
		hours[day] = intervals;
	}
	return hours;
}

const list = (values: readonly string[]) => unique(values.map((value) => value.trim()).filter(Boolean));

function phones(values: readonly string[]): string[] {
	return unique(
		list(values).map((value) => {
			const phone = e164(value);
			if (!phone) throw new SubjectFactsError(`"${value}" isn't a phone number with its area code`);
			return phone;
		}),
	);
}

function prices(values: readonly PriceRange[]): PriceRange[] {
	return values
		.filter((price) => price.service.trim())
		.map(({ service, low, high }) => {
			if (!(low >= 0) || (high !== null && !(high >= low)))
				throw new SubjectFactsError(`Enter a price range for ${service.trim()} that starts at or below where it ends`);
			return { service: service.trim(), low, high: high === low ? null : high };
		});
}

export type FactsInput = Omit<EnteredFacts, "hours"> & {
	hours: Record<string, { opens: string; closes: string }[]> | null;
	updatedBy: string;
};

/** Records the facts staff know about the subject, replacing what was entered before. */
export async function saveEnteredFacts(subjectId: string, input: FactsInput): Promise<EnteredFacts> {
	if (input.status !== null && !OPERATING_STATUSES.includes(input.status))
		throw new SubjectFactsError("Pick whether the business is operating or closed");
	const values = {
		hours: weeklyHours(input.hours),
		emergency24h: input.emergency24h,
		otherPhones: phones(input.otherPhones),
		licensed: input.licensed,
		licenseNumbers: list(input.licenseNumbers),
		insured: input.insured,
		status: input.status,
		otherServices: list(input.otherServices),
		servicesNotOffered: list(input.servicesNotOffered),
		prices: prices(input.prices),
		updatedBy: input.updatedBy,
	};
	const [row] = await db
		.insert(subjectFacts)
		.values({ subjectId, ...values })
		.onConflictDoUpdate({ target: subjectFacts.subjectId, set: { ...values, updatedAt: new Date() } })
		.returning();
	return entered(row);
}
