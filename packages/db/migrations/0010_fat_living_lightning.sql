ALTER TABLE "agent_session" ADD COLUMN "checkpoint" text;--> statement-breakpoint
ALTER TABLE "agent_session" ADD COLUMN "checkpoint_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_session" ADD COLUMN "activity_count" integer;