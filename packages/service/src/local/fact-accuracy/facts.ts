import type { AreaShape } from "../service-areas/geo";

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** Local times as "HH:MM", 24-hour; a close of "24:00" is midnight at the end of the day. */
export interface OpenInterval {
	opens: string;
	closes: string;
}

/** Every day present; an empty list is closed all day. */
export type WeeklyHours = Record<Weekday, OpenInterval[]>;

export const OPERATING_STATUSES = ["operating", "temporarily_closed", "permanently_closed"] as const;
export type OperatingStatus = (typeof OPERATING_STATUSES)[number];

/** US dollars; a range with no high is a single price or a "from" price. */
export interface PriceRange {
	service: string;
	low: number;
	high: number | null;
}

export type FactsSource = "facts-api" | "entered";

/**
 * What the subject's own record says about it, which AI answers are checked against: the facts API's
 * for a linked client, or what staff entered. `null` and empty lists are facts nobody has given, so a
 * claim about them can't be checked.
 */
export interface BusinessFacts {
	source: FactsSource;
	/** E.164. */
	phones: string[];
	hours: WeeklyHours | null;
	/** Whether it answers calls around the clock, as many trades do for emergencies. */
	emergency24h: boolean | null;
	licensed: boolean | null;
	licenseNumbers: string[];
	insured: boolean | null;
	status: OperatingStatus | null;
	services: string[];
	servicesNotOffered: string[];
	prices: PriceRange[];
	areas: (AreaShape & { name: string })[];
}

export const NO_FACTS: Omit<BusinessFacts, "source"> = {
	phones: [],
	hours: null,
	emergency24h: null,
	licensed: null,
	licenseNumbers: [],
	insured: null,
	status: null,
	services: [],
	servicesNotOffered: [],
	prices: [],
	areas: [],
};

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** "8:00", "08:00" and "24:00" as "HH:MM"; anything else is null. */
export function clockTime(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (trimmed === "24:00") return "24:00";
	const match = TIME.exec(trimmed);
	return match ? `${match[1].padStart(2, "0")}:${match[2]}` : null;
}

export const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** "8:00 AM", "5:30 PM", "Midnight". */
export function displayTime(time: string): string {
	const minutes = minutesOf(time);
	if (minutes === 0 || minutes === 1440) return "Midnight";
	if (minutes === 720) return "Noon";
	const hour = Math.floor(minutes / 60) % 12 || 12;
	return `${hour}:${String(minutes % 60).padStart(2, "0")} ${minutes < 720 ? "AM" : "PM"}`;
}

export const DAY_NAMES: Record<Weekday, string> = {
	mon: "Mon",
	tue: "Tue",
	wed: "Wed",
	thu: "Thu",
	fri: "Fri",
	sat: "Sat",
	sun: "Sun",
};

export function displayIntervals(intervals: readonly OpenInterval[]): string {
	if (intervals.length === 0) return "Closed";
	return intervals.map(({ opens, closes }) => `${displayTime(opens)}–${displayTime(closes)}`).join(", ");
}

export function displayPrice({ low, high }: Pick<PriceRange, "low" | "high">): string {
	const dollars = (amount: number) => `$${amount.toLocaleString("en-US")}`;
	return high === null || high === low ? dollars(low) : `${dollars(low)}–${dollars(high)}`;
}
