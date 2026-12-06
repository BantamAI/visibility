/**
 * A started audit spends crawl requests and LLM calls, bounded by its flow's budget and by the
 * one audit a subject may have queued or running at a time.
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { clampedPaging } from "@/lib/api/analytics-range";
import { createApiHandler, withMethodGuard } from "@/lib/api/handler";
import { requireBrandInScope } from "@/lib/api/scope";
import { pagination, startRefusal } from "@/lib/api/site-audits";
import { principalActor } from "@/lib/auth/api-auth";
import { siteAuditHistory, startSiteAudit } from "@/server/site-audit-core";

export const Route = createFileRoute("/api/v1/brands/$brandId/site-audits/")({
	server: {
		handlers: withMethodGuard({
			GET: createApiHandler({
				scopes: ["read"],
				handle: async ({ params, request, auth }) => {
					const brand = await requireBrandInScope(auth, params.brandId);
					const { page, limit, offset } = clampedPaging(new URL(request.url).searchParams);
					const { data, total } = await siteAuditHistory(brand.id, { limit, offset });
					return { data, pagination: pagination(page, limit, total) };
				},
			}),

			POST: createApiHandler({
				body: z.object({ flow: z.enum(["quick", "full"]) }),
				status: 202,
				scopes: ["write"],
				mapError: startRefusal,
				handle: async ({ params, body, auth }) => {
					const brand = await requireBrandInScope(auth, params.brandId);
					return startSiteAudit(brand.id, body.flow, principalActor(auth));
				},
			}),
		}),
	},
});
