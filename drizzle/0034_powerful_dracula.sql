CREATE TYPE "public"."whatsapp_match_type" AS ENUM('exact', 'contains', 'prefix', 'regex');--> statement-breakpoint
CREATE TABLE "whatsapp_auto_reply_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"keyword" text NOT NULL,
	"match_type" "whatsapp_match_type" DEFAULT 'contains' NOT NULL,
	"reply" text NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "whatsapp_auto_reply_rules" ADD CONSTRAINT "whatsapp_auto_reply_rules_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "whatsapp_auto_reply_rules_org_idx" ON "whatsapp_auto_reply_rules" USING btree ("org_id","is_active","priority");