ALTER TABLE "deployments" ADD COLUMN "port" integer;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "redirect_to" text;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "points_here" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "points_to" text;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "ipv6" text;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "has_certificate" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "pointed_at" timestamp with time zone;--> statement-breakpoint
-- Domains from before this version already work, so they keep their certificate.
UPDATE "domains" SET "points_here" = true, "pointed_at" = now();
