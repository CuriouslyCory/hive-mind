CREATE TABLE "token_usage" (
	"project_id" uuid NOT NULL,
	"measurement_id" uuid NOT NULL,
	"session_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"encoding" text NOT NULL,
	"context_tokens" integer NOT NULL,
	"report_tokens" integer NOT NULL,
	"overlaps" integer NOT NULL,
	"held_steps" integer NOT NULL,
	"handoffs" integer NOT NULL,
	"avoided" text,
	CONSTRAINT "token_usage_project_id_measurement_id_pk" PRIMARY KEY("project_id","measurement_id"),
	CONSTRAINT "token_usage_counts_check" CHECK ("token_usage"."context_tokens" >= 0 and "token_usage"."report_tokens" >= 0 and "token_usage"."overlaps" >= 0 and "token_usage"."held_steps" >= 0 and "token_usage"."handoffs" >= 0)
);
--> statement-breakpoint
ALTER TABLE "token_usage" ADD CONSTRAINT "token_usage_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_usage" ADD CONSTRAINT "token_usage_session_id_project_id_agent_session_id_project_id_fk" FOREIGN KEY ("session_id","project_id") REFERENCES "public"."agent_session"("id","project_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "token_usage_project_time_idx" ON "token_usage" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "token_usage_session_time_idx" ON "token_usage" USING btree ("session_id","created_at");