import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { createApiHandler, withMethodGuard } from "@/lib/api/handler";
import { requireBrandInScope } from "@/lib/api/scope";
import { requireCancelled } from "@/lib/api/site-audits";
import { cancelSiteAuditById } from "@/server/site-audit-core";

export const Route = createFileRoute("/api/v1/brands/$brandId/site-audits/$auditId/cancel")({
	server: {
		handlers: withMethodGuard({
			POST: createApiHandler({
				params: z.object({ brandId: z.string(), auditId: z.guid("Invalid site audit ID format") }),
				scopes: ["write"],
				handle: async ({ params, auth }) => {
					const brand = await requireBrandInScope(auth, params.brandId);
					return requireCancelled(await cancelSiteAuditById(brand.id, params.auditId), params.auditId);
				},
			}),
		}),
	},
});
