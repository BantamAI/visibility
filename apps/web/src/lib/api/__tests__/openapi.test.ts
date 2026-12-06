import { describe, expect, it } from "vitest";
import { deploymentOpenApiSpec, mergeOpenApiSpecs, type OpenApiDocument } from "../openapi";

const ELMO = { name: "ChatSpy", url: "https://chatspy.example.com" };
const AGENCY = { name: "Acme Visibility", url: "https://visibility.acme.com" };

describe("deploymentOpenApiSpec", () => {
	it("answers with the host the spec was fetched from", () => {
		const spec = deploymentOpenApiSpec(ELMO, "https://chatspy.example.com");

		expect(spec.servers).toEqual([{ url: "https://chatspy.example.com/api/v1", description: "ChatSpy API" }]);
	});

	it("does not leak the vendor into a whitelabel deployment", () => {
		const spec = deploymentOpenApiSpec(AGENCY, "https://visibility.acme.com");

		expect(spec.info.title).toBe("Acme Visibility API");
		expect(spec.info.contact).toEqual({ name: "Acme Visibility", url: "https://visibility.acme.com" });
		expect(spec.servers?.[0]).toEqual({
			url: "https://visibility.acme.com/api/v1",
			description: "Acme Visibility API",
		});
	});

	it("serves a self-hosted instance its own address, port and all", () => {
		const spec = deploymentOpenApiSpec({ name: "ChatSpy", url: "http://localhost:3000" }, "http://localhost:3000");

		expect(spec.servers?.[0].url).toBe("http://localhost:3000/api/v1");
	});

	// The operator's canonical URL is a separate question from where this
	// request landed, and a stale one must not send callers somewhere they
	// cannot reach.
	it("takes the server from the request even when the configured URL differs", () => {
		const spec = deploymentOpenApiSpec(ELMO, "https://staging.chatspy.example.com");

		expect(spec.servers?.[0].url).toBe("https://staging.chatspy.example.com/api/v1");
		expect(spec.info.contact).toEqual(ELMO);
	});

	it("leaves the operations alone", () => {
		const spec = deploymentOpenApiSpec(ELMO, "https://chatspy.example.com");

		expect(Object.keys(spec.paths as object)).toContain("/brands");
	});

	it("serves the service's own operations beside upstream's", () => {
		const spec = deploymentOpenApiSpec(ELMO, "https://chatspy.example.com");

		expect(Object.keys(spec.paths as object)).toEqual(
			expect.arrayContaining([
				"/brands",
				"/brands/{brandId}/site-audits",
				"/brands/{brandId}/site-audits/{auditId}/fixes",
			]),
		);
		expect(spec.components?.schemas).toHaveProperty("SiteAudit");
		expect(spec.components?.schemas).toHaveProperty("Brand");
		expect(spec.tags?.map((tag) => tag.name)).toEqual(expect.arrayContaining(["Brands", "Site Audits"]));
	});

	it("resolves every reference the service spec makes", () => {
		const spec = deploymentOpenApiSpec(ELMO, "https://chatspy.example.com");
		const refs = JSON.stringify(spec).match(/"\$ref":"#\/[^"]+"/g) ?? [];

		for (const ref of new Set(refs)) {
			const path = ref.slice('"$ref":"#/'.length, -1).split("/");
			const target = path.reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], spec);
			expect(target, ref).toBeDefined();
		}
	});
});

describe("mergeOpenApiSpecs", () => {
	const base: OpenApiDocument = {
		info: { title: "Base" },
		paths: { "/brands": {} },
		components: { schemas: { Brand: {} } },
		tags: [{ name: "Brands" }],
	};

	it("refuses a service path that redefines an upstream one", () => {
		expect(() => mergeOpenApiSpecs(base, { info: {}, paths: { "/brands": {} } })).toThrow(/path "\/brands"/);
	});

	it("refuses a service component that redefines an upstream one", () => {
		expect(() => mergeOpenApiSpecs(base, { info: {}, components: { schemas: { Brand: {} } } })).toThrow(
			/component schemas "Brand"/,
		);
	});

	it("keeps the upstream document's info and servers", () => {
		const merged = mergeOpenApiSpecs({ ...base, servers: [{ url: "/api/v1" }] }, { info: { title: "Service" } });

		expect(merged.info).toEqual({ title: "Base" });
		expect(merged.servers).toEqual([{ url: "/api/v1" }]);
	});
});
