CREATE TABLE "scratchpad" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"purpose" text,
	"body" text DEFAULT '' NOT NULL,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"revision" integer NOT NULL,
	"pinned_position" integer,
	"archived_at" timestamp with time zone,
	"created_by_kind" text NOT NULL,
	"created_by_user_id" uuid,
	"created_by_key_id" uuid,
	"updated_by_kind" text NOT NULL,
	"updated_by_user_id" uuid,
	"updated_by_key_id" uuid,
	"updated_session_id" uuid,
	"creation_fingerprint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scratchpad_project_id_key_unique" UNIQUE("project_id","key"),
	CONSTRAINT "scratchpad_id_project_id_unique" UNIQUE("id","project_id"),
	CONSTRAINT "scratchpad_kind_check" CHECK (kind in ('custom', 'project_plan')),
	CONSTRAINT "scratchpad_key_check" CHECK (key ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and length(key) <= 48 and ((kind = 'project_plan') = (key = 'project-plan')) and (kind = 'project_plan' or key not in ('active-threads', 'issues-backlog'))),
	CONSTRAINT "scratchpad_revision_check" CHECK (revision >= 0),
	CONSTRAINT "scratchpad_pinned_position_check" CHECK (pinned_position is null or (pinned_position >= 1 and kind = 'custom' and archived_at is null)),
	CONSTRAINT "scratchpad_archived_check" CHECK (archived_at is null or kind = 'custom'),
	CONSTRAINT "scratchpad_links_check" CHECK (jsonb_typeof(links) = 'array'),
	CONSTRAINT "scratchpad_created_by_check" CHECK ((created_by_kind = 'user' and created_by_user_id is not null and created_by_key_id is null) or (created_by_kind = 'project_key' and created_by_key_id is not null and created_by_user_id is null)),
	CONSTRAINT "scratchpad_updated_by_check" CHECK ((updated_by_kind = 'user' and updated_by_user_id is not null and updated_by_key_id is null) or (updated_by_kind = 'project_key' and updated_by_key_id is not null and updated_by_user_id is null)),
	CONSTRAINT "scratchpad_creation_fingerprint_check" CHECK (creation_fingerprint ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "scratchpad_note" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"project_id" uuid NOT NULL,
	"scratchpad_id" uuid NOT NULL,
	"text" text NOT NULL,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_user_id" uuid,
	"actor_key_id" uuid,
	"actor_session_id" uuid,
	"creation_fingerprint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scratchpad_note_seq_unique" UNIQUE("seq"),
	CONSTRAINT "scratchpad_note_actor_check" CHECK ((actor_kind = 'user' and actor_user_id is not null and actor_key_id is null) or (actor_kind = 'project_key' and actor_key_id is not null and actor_user_id is null)),
	CONSTRAINT "scratchpad_note_creation_fingerprint_check" CHECK (creation_fingerprint ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "scratchpad_revision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"scratchpad_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"change" text NOT NULL,
	"title" text NOT NULL,
	"purpose" text,
	"body" text NOT NULL,
	"links" jsonb NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_user_id" uuid,
	"actor_key_id" uuid,
	"actor_session_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scratchpad_revision_scratchpad_id_revision_unique" UNIQUE("scratchpad_id","revision"),
	CONSTRAINT "scratchpad_revision_revision_check" CHECK (revision >= 1),
	CONSTRAINT "scratchpad_revision_change_check" CHECK (change in ('created', 'edited', 'archived')),
	CONSTRAINT "scratchpad_revision_actor_check" CHECK ((actor_kind = 'user' and actor_user_id is not null and actor_key_id is null) or (actor_kind = 'project_key' and actor_key_id is not null and actor_user_id is null))
);
--> statement-breakpoint
ALTER TABLE "scratchpad" ADD CONSTRAINT "scratchpad_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratchpad" ADD CONSTRAINT "scratchpad_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratchpad" ADD CONSTRAINT "scratchpad_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratchpad" ADD CONSTRAINT "scratchpad_updated_session_fk" FOREIGN KEY ("updated_session_id","project_id") REFERENCES "public"."agent_session"("id","project_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratchpad_note" ADD CONSTRAINT "scratchpad_note_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratchpad_note" ADD CONSTRAINT "scratchpad_note_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratchpad_note" ADD CONSTRAINT "scratchpad_note_scratchpad_fk" FOREIGN KEY ("scratchpad_id","project_id") REFERENCES "public"."scratchpad"("id","project_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratchpad_note" ADD CONSTRAINT "scratchpad_note_actor_session_fk" FOREIGN KEY ("actor_session_id","project_id") REFERENCES "public"."agent_session"("id","project_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratchpad_revision" ADD CONSTRAINT "scratchpad_revision_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratchpad_revision" ADD CONSTRAINT "scratchpad_revision_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratchpad_revision" ADD CONSTRAINT "scratchpad_revision_scratchpad_fk" FOREIGN KEY ("scratchpad_id","project_id") REFERENCES "public"."scratchpad"("id","project_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratchpad_revision" ADD CONSTRAINT "scratchpad_revision_actor_session_fk" FOREIGN KEY ("actor_session_id","project_id") REFERENCES "public"."agent_session"("id","project_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scratchpad_project_id_pinned_position_idx" ON "scratchpad" USING btree ("project_id","pinned_position") WHERE "scratchpad"."pinned_position" is not null;--> statement-breakpoint
CREATE INDEX "scratchpad_note_scratchpad_id_seq_idx" ON "scratchpad_note" USING btree ("scratchpad_id","seq");