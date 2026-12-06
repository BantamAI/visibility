import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { createApiHandler, withMethodGuard } from "@/lib/api/handler";
import { requireBrandInScope } from "@/lib/api/scope";
import { auditNotFound } from "@/lib/api/site-audits";
import { siteAuditSummaryById } from "@/server/site-audit-core";

export const Route = createFileRoute("/api/v1/brands/$brandId/site-audits/$auditId")({
	server: {
		handlers: withMethodGuard({
			GET: createApiHandler({
				params: z.object({ brandId: z.string(), auditId: z.guid("Invalid site audit ID format") }),
				scopes: ["read"],
				handle: async ({ params, auth }) => {
					const brand = await requireBrandInScope(auth, params.brandId);
					const audit = await siteAuditSummaryById(brand.id, params.auditId);
					if (!audit) throw auditNotFound(params.auditId);
					return audit;
				},
			}),
		}),
	},
});
