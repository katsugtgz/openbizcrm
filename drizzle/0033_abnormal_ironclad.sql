CREATE TYPE "public"."penalty_severity" AS ENUM('ringan', 'sedang', 'berat');--> statement-breakpoint
CREATE TABLE "chat_voice_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"duration_sec" integer DEFAULT 0 NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "chat_voice_notes_message_unique" UNIQUE("message_id"),
	CONSTRAINT "chat_voice_notes_duration_check" CHECK (duration_sec >= 0),
	CONSTRAINT "chat_voice_notes_size_check" CHECK (size_bytes > 0)
);
--> statement-breakpoint
CREATE TABLE "employee_penalties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"severity" "penalty_severity" DEFAULT 'ringan' NOT NULL,
	"points" integer NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"issued_by" uuid,
	"issued_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "employee_penalties_points_check" CHECK (points >= 1 AND points <= 100)
);
--> statement-breakpoint
ALTER TABLE "chat_voice_notes" ADD CONSTRAINT "chat_voice_notes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_voice_notes" ADD CONSTRAINT "chat_voice_notes_message_id_chat_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."chat_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_voice_notes" ADD CONSTRAINT "chat_voice_notes_file_id_drive_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."drive_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_penalties" ADD CONSTRAINT "employee_penalties_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_penalties" ADD CONSTRAINT "employee_penalties_issued_by_users_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_penalties" ADD CONSTRAINT "employee_penalties_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_voice_notes_org_idx" ON "chat_voice_notes" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "employee_penalties_org_employee_idx" ON "employee_penalties" USING btree ("org_id","employee_id");