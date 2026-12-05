ALTER TABLE "site_audit_crawl_urls" ADD COLUMN "in_sitemap" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "site_audit_pages" ADD COLUMN "canonical_url" text;--> statement-breakpoint
ALTER TABLE "site_audit_pages" ADD COLUMN "indexable" boolean;--> statement-breakpoint
ALTER TABLE "site_audit_pages" ADD COLUMN "links" text[];--> statement-breakpoint
ALTER TABLE "site_audit_pages" ADD COLUMN "text_hash" text;--> statement-breakpoint
ALTER TABLE "site_audit_pages" ADD COLUMN "text_signature" integer[];--> statement-breakpoint
ALTER TABLE "site_audit_pages" ADD COLUMN "layout_signature" integer[];--> statement-breakpoint
ALTER TABLE "site_audit_pages" ADD COLUMN "template_url" text;--> statement-breakpoint
ALTER TABLE "site_audit_pages" ADD CONSTRAINT "site_audit_pages_text_hash_check" CHECK ("site_audit_pages"."text_hash" ~ '^[0-9a-f]{64}$');