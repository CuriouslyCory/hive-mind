CREATE TABLE "backlog_revision" (
	"project_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"event_id" uuid PRIMARY KEY NOT NULL,
	"fingerprint" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	CONSTRAINT "backlog_project_revision_unique" UNIQUE("project_id","revision")
);
--> statement-breakpoint
ALTER TABLE "backlog_revision" ADD CONSTRAINT "backlog_revision_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backlog_revision" ADD CONSTRAINT "backlog_revision_event_id_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("id") ON DELETE restrict ON UPDATE no action;