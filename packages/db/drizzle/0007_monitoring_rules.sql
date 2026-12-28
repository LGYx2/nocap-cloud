CREATE TABLE "address_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid,
	"url" text NOT NULL,
	"every_minutes" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alert_channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"hint" text NOT NULL,
	"secret_enc" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alert_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"project_id" uuid,
	"application_id" uuid,
	"threshold" real,
	"minutes" integer,
	"text" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"channels" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "uptime_days" (
	"day" text NOT NULL,
	"target" uuid NOT NULL,
	"total" integer NOT NULL,
	"failed" integer NOT NULL,
	"ms_sum" bigint NOT NULL,
	CONSTRAINT "uptime_days_target_day_pk" PRIMARY KEY("target","day")
);
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "health_path" text DEFAULT '/' NOT NULL;--> statement-breakpoint
ALTER TABLE "incidents" ADD COLUMN "rule_id" uuid;--> statement-breakpoint
ALTER TABLE "incidents" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "address_checks" ADD CONSTRAINT "address_checks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
INSERT INTO "alert_rules" ("kind", "threshold") VALUES ('down', NULL), ('deploy_failed', NULL), ('server_disk', 90), ('server_memory', 92);--> statement-breakpoint
INSERT INTO "alert_channels" ("type", "hint", "secret_enc") SELECT 'webhook', 'Saved webhook', "value" #>> '{}' FROM "settings" WHERE "key" = 'alert_webhook';--> statement-breakpoint
DELETE FROM "settings" WHERE "key" = 'alert_webhook';--> statement-breakpoint
INSERT INTO "uptime_days" ("day", "target", "total", "failed", "ms_sum") SELECT to_char("at" AT TIME ZONE 'UTC', 'YYYY-MM-DD'), "application_id", count(*), count(*) FILTER (WHERE NOT "ok"), coalesce(sum("ms") FILTER (WHERE "ok"), 0) FROM "uptime_checks" GROUP BY 1, 2;
