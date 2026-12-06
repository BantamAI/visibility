import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { clampedPaging } from "@/lib/api/analytics-range";
import { createApiHandler, withMethodGuard } from "@/lib/api/handler";
import { requireBrandInScope } from "@/lib/api/scope";
import { pagination, requireCompleted } from "@/lib/api/site-audits";
import { siteAuditPageResults } from "@/server/site-audit-core";

export const Route = createFileRoute("/api/v1/brands/$brandId/site-audits/$auditId/pages/")({
	server: {
		handlers: withMethodGuard({
			GET: createApiHandler({
				params: z.object({ brandId: z.string(), auditId: z.guid("Invalid site audit ID format") }),
				scopes: ["read"],
				handle: async ({ params, request, auth }) => {
					const brand = await requireBrandInScope(auth, params.brandId);
					const { page, limit, offset } = clampedPaging(new URL(request.url).searchParams);
					const read = await siteAuditPageResults(brand.id, params.auditId, { limit, offset });
					const { checks, data, total } = requireCompleted(read, params.auditId);
					return { checks, data, pagination: pagination(page, limit, total) };
				},
			}),
		}),
	},
});
