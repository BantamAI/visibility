import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, createApiHandler, withMethodGuard } from "@/lib/api/handler";
import { requireBrandInScope } from "@/lib/api/scope";
import { siteAuditPageDetail } from "@/server/site-audit-core";

export const Route = createFileRoute("/api/v1/brands/$brandId/site-audits/$auditId/pages/$pageId")({
	server: {
		handlers: withMethodGuard({
			GET: createApiHandler({
				params: z.object({
					brandId: z.string(),
					auditId: z.guid("Invalid site audit ID format"),
					pageId: z.guid("Invalid page ID format"),
				}),
				scopes: ["read"],
				handle: async ({ params, auth }) => {
					const brand = await requireBrandInScope(auth, params.brandId);
					const page = await siteAuditPageDetail(brand.id, params.auditId, params.pageId);
					if (!page) throw new ApiError(404, "Not Found", `Page with ID '${params.pageId}' not found in this audit`);
					return page;
				},
			}),
		}),
	},
});
