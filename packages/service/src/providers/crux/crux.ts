const QUERY_RECORD_URL = "https://chromeuxreport.googleapis.com/v1/records:queryRecord";

const METRICS = ["largest_contentful_paint", "interaction_to_next_paint", "cumulative_layout_shift"] as const;

/** `ALL` is CrUX's record aggregated over every device, asked for by leaving the form factor out. */
export type CruxFormFactor = "PHONE" | "ALL";

export type CruxQuery = { origin: string } | { url: string };

/** The 75th percentile of each Core Web Vital over CrUX's 28-day window; null when CrUX has too little data for it. */
export interface CruxRecord {
	scope: "origin" | "url";
	/** The origin or URL CrUX matched, after its own normalization. */
	key: string;
	formFactor: CruxFormFactor;
	lcpMs: number | null;
	inpMs: number | null;
	cls: number | null;
	/** ISO dates of the collection window. */
	firstDate: string;
	lastDate: string;
}

export interface CruxProvider {
	/** Resolves null when CrUX has no record for the origin or URL. */
	queryRecord(query: CruxQuery, formFactor: CruxFormFactor, signal?: AbortSignal): Promise<CruxRecord | null>;
}

export class CruxApiError extends Error {
	override name = "CruxApiError";
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

interface ApiDate {
	year?: number;
	month?: number;
	day?: number;
}

interface ApiRecord {
	key?: { origin?: string; url?: string; formFactor?: string };
	metrics?: Partial<Record<(typeof METRICS)[number], { percentiles?: { p75?: number | string } }>>;
	collectionPeriod?: { firstDate?: ApiDate; lastDate?: ApiDate };
}

function p75(record: ApiRecord, metric: (typeof METRICS)[number]): number | null {
	const value = record.metrics?.[metric]?.percentiles?.p75;
	if (value === undefined || value === null) return null;
	const number = typeof value === "number" ? value : Number.parseFloat(value);
	return Number.isFinite(number) ? number : null;
}

function isoDate(date: ApiDate | undefined): string {
	if (!date?.year || !date.month || !date.day) return "";
	return `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
}

export function recordFrom(record: ApiRecord, query: CruxQuery, formFactor: CruxFormFactor): CruxRecord {
	const scope = "origin" in query ? "origin" : "url";
	return {
		scope,
		key: record.key?.[scope] ?? ("origin" in query ? query.origin : query.url),
		formFactor,
		lcpMs: p75(record, "largest_contentful_paint"),
		inpMs: p75(record, "interaction_to_next_paint"),
		cls: p75(record, "cumulative_layout_shift"),
		firstDate: isoDate(record.collectionPeriod?.firstDate),
		lastDate: isoDate(record.collectionPeriod?.lastDate),
	};
}

type Fetch = typeof fetch;

export interface CruxApiOptions {
	fetchImpl?: Fetch;
	/** Runs each query, so callers can hold every query to the project's quota. */
	pace?: <T>(query: () => Promise<T>) => Promise<T>;
}

export function cruxApiProvider(apiKey: string, options: CruxApiOptions = {}): CruxProvider {
	const fetchImpl = options.fetchImpl ?? fetch;
	const pace = options.pace ?? ((query) => query());

	return {
		async queryRecord(query, formFactor, signal) {
			const url = new URL(QUERY_RECORD_URL);
			url.searchParams.set("key", apiKey);
			const body = { ...query, ...(formFactor !== "ALL" && { formFactor }), metrics: METRICS };
			const timeout = AbortSignal.timeout(15_000);
			const response = await pace(() =>
				fetchImpl(url, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body),
					signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
				}),
			);
			if (response.status === 404) return null;
			if (!response.ok) {
				const error = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
				throw new CruxApiError(
					response.status,
					`CrUX returned ${response.status}: ${error?.error?.message ?? response.statusText}`,
				);
			}
			const { record } = (await response.json()) as { record?: ApiRecord };
			return record ? recordFrom(record, query, formFactor) : null;
		},
	};
}
