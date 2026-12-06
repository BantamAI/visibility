/**
 * The spec on disk names no host and no operator — it is the shape of the API,
 * not of any one deployment. Both get filled in when an instance serves it, so
 * a whitelabel or self-hosted client reads its own address instead of ours.
 */
import upstreamSpec from "@workspace/api-spec";
import serviceSpecSource from "@workspace/service/api/v1/openapi.yaml?raw";
import { parse } from "yaml";

interface OpenApiServer {
	url: string;
	description?: string;
}

export interface OpenApiDocument {
	info: Record<string, unknown>;
	servers?: OpenApiServer[];
	paths?: Record<string, unknown>;
	components?: Record<string, Record<string, unknown> | undefined>;
	tags?: { name: string }[];
	[key: string]: unknown;
}

function addAll(into: Record<string, unknown>, from: Record<string, unknown>, where: string) {
	for (const [key, value] of Object.entries(from)) {
		if (key in into) throw new Error(`The service spec redefines ${where} "${key}"`);
		into[key] = value;
	}
}

/**
 * The service's operations join the upstream document rather than replace any of it, so a clash
 * is a mistake to fix, not an override. Only paths, components and tags are taken.
 */
export function mergeOpenApiSpecs(base: OpenApiDocument, service: OpenApiDocument): OpenApiDocument {
	const paths = { ...base.paths };
	addAll(paths, service.paths ?? {}, "path");
	const components: Record<string, Record<string, unknown>> = {};
	for (const [section, entries] of Object.entries(base.components ?? {})) components[section] = { ...entries };
	for (const [section, entries] of Object.entries(service.components ?? {})) {
		components[section] ??= {};
		addAll(components[section], entries ?? {}, `component ${section}`);
	}
	const tags = [...(base.tags ?? [])];
	for (const tag of service.tags ?? []) {
		if (tags.some((existing) => existing.name === tag.name))
			throw new Error(`The service spec redefines tag "${tag.name}"`);
		tags.push(tag);
	}
	return { ...base, paths, components, tags };
}

/** The whole `/api/v1` surface: upstream's operations and the service's own. */
export const spec = mergeOpenApiSpecs(
	upstreamSpec as unknown as OpenApiDocument,
	parse(serviceSpecSource) as OpenApiDocument,
);

/**
 * `origin` is where this request arrived, not the configured app URL: whoever
 * just fetched the spec from that host can reach the API on it, which is not
 * true of a stale `APP_URL`. The operator's own URL still names the contact.
 */
export function deploymentOpenApiSpec(branding: { name: string; url: string }, origin: string): OpenApiDocument {
	return {
		...spec,
		info: {
			...spec.info,
			title: `${branding.name} API`,
			// The license stays as it is: the software really is the one it names.
			contact: { name: branding.name, url: branding.url },
		},
		// Named after the deployment too: a client picking a server sees the app
		// it is calling, not the word "API".
		servers: (spec.servers ?? []).map((server) => ({
			...server,
			url: new URL(server.url, origin).href,
			description: `${branding.name} API`,
		})),
	};
}
