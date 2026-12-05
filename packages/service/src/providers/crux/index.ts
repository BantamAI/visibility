import type { CruxProvider } from "./crux";
import { cruxApiProvider } from "./crux";
import { paceAcrossWorkers } from "./pace";

export {
	CruxApiError,
	type CruxFormFactor,
	type CruxProvider,
	type CruxQuery,
	type CruxRecord,
	cruxApiProvider,
} from "./crux";
export { CRUX_QUERIES_PER_MINUTE, paceAcrossWorkers } from "./pace";

/** The CrUX API, paced across workers, or null when no key is configured. */
export function configuredCruxProvider(): CruxProvider | null {
	const key = process.env.CRUX_API_KEY;
	return key ? cruxApiProvider(key, { pace: paceAcrossWorkers }) : null;
}
