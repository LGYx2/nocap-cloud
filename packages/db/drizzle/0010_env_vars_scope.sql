ALTER TABLE "env_vars" ADD COLUMN "build" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "env_vars" ADD COLUMN "run" boolean DEFAULT true NOT NULL;--> statement-breakpoint
UPDATE "env_vars" SET "build" = true WHERE "key" ~ '^(NEXT_PUBLIC|NUXT_PUBLIC|EXPO_PUBLIC|PUBLIC|VITE|REACT_APP|GATSBY)_';
