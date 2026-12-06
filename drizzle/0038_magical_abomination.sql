CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
CREATE TYPE "public"."org_invitation_status" AS ENUM('pending', 'accepted', 'revoked');--> statement-breakpoint
CREATE TABLE "org_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" "role" DEFAULT 'member' NOT NULL,
	"invited_by" uuid,
	"token" uuid DEFAULT gen_random_uuid() NOT NULL,
	"status" "org_invitation_status" DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_invitations_token_unique" UNIQUE("token")
);
--> statement-breakpoint
ALTER TABLE "ai_meeting_recaps" DROP CONSTRAINT "ai_meeting_recaps_duration_check";--> statement-breakpoint
ALTER TABLE "budgets" DROP CONSTRAINT "budgets_amount_check";--> statement-breakpoint
ALTER TABLE "crm_deals" DROP CONSTRAINT "crm_deals_value_check";--> statement-breakpoint
ALTER TABLE "fixed_assets" DROP CONSTRAINT "fixed_assets_depreciable_check";--> statement-breakpoint
ALTER TABLE "fixed_assets" DROP CONSTRAINT "fixed_assets_amounts_check";--> statement-breakpoint
ALTER TABLE "invoice_items" DROP CONSTRAINT "invoice_items_amounts_check";--> statement-breakpoint
ALTER TABLE "invoice_payments" DROP CONSTRAINT "invoice_payments_amount_check";--> statement-breakpoint
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_amounts_check";--> statement-breakpoint
ALTER TABLE "pos_sale_items" DROP CONSTRAINT "pos_sale_items_amounts_check";--> statement-breakpoint
ALTER TABLE "pos_sales" DROP CONSTRAINT "pos_sales_amounts_check";--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT "products_price_check";--> statement-breakpoint
ALTER TABLE "canteen_claims" DROP CONSTRAINT "canteen_claims_approval_id_approval_requests_id_fk";
--> statement-breakpoint
ALTER TABLE "canteen_claims" DROP CONSTRAINT "canteen_claims_employee_org_fk";
--> statement-breakpoint
ALTER TABLE "canteen_claims" DROP CONSTRAINT "canteen_claims_menu_org_fk";
--> statement-breakpoint
ALTER TABLE "employee_loans" DROP CONSTRAINT "employee_loans_approval_id_approval_requests_id_fk";
--> statement-breakpoint
ALTER TABLE "employee_loans" DROP CONSTRAINT "employee_loans_employee_org_fk";
--> statement-breakpoint
ALTER TABLE "employee_savings" DROP CONSTRAINT "employee_savings_employee_org_fk";
--> statement-breakpoint
ALTER TABLE "job_candidates" DROP CONSTRAINT "job_candidates_employee_org_fk";
--> statement-breakpoint
ALTER TABLE "leave_requests" DROP CONSTRAINT "leave_requests_approval_id_approval_requests_id_fk";
--> statement-breakpoint
ALTER TABLE "reimbursements" DROP CONSTRAINT "reimbursements_approval_id_approval_requests_id_fk";
--> statement-breakpoint
ALTER TABLE "reimbursements" DROP CONSTRAINT "reimbursements_employee_org_fk";
--> statement-breakpoint
ALTER TABLE "review_assignments" DROP CONSTRAINT "review_assignments_reviewer_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "review_assignments" DROP CONSTRAINT "review_assignments_reviewee_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "canteen_claims" ADD COLUMN "is_active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_conversations" ADD COLUMN "meeting_token" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD COLUMN "is_active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "org_memberships" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "whatsapp_outbox" ADD COLUMN "claim_token" text;--> statement-breakpoint
ALTER TABLE "whatsapp_sessions" ADD COLUMN "desired_status" text DEFAULT 'connected' NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_sessions" ADD COLUMN "worker_heartbeat_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "org_invitations" ADD CONSTRAINT "org_invitations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_invitations" ADD CONSTRAINT "org_invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "org_invitations_org_email_pending_unique" ON "org_invitations" USING btree ("org_id",lower("email")) WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "org_invitations_lower_email_status_idx" ON "org_invitations" USING btree (lower("email"),"status");--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_id_org_key" UNIQUE("id","organization_id");--> statement-breakpoint
UPDATE "canteen_claims" SET "approval_id" = NULL WHERE "approval_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "approval_requests" ar WHERE ar."id" = "canteen_claims"."approval_id" AND ar."organization_id" = "canteen_claims"."org_id");--> statement-breakpoint
UPDATE "employee_loans" SET "approval_id" = NULL WHERE "approval_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "approval_requests" ar WHERE ar."id" = "employee_loans"."approval_id" AND ar."organization_id" = "employee_loans"."org_id");--> statement-breakpoint
UPDATE "leave_requests" SET "approval_id" = NULL WHERE "approval_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "approval_requests" ar WHERE ar."id" = "leave_requests"."approval_id" AND ar."organization_id" = "leave_requests"."org_id");--> statement-breakpoint
UPDATE "reimbursements" SET "approval_id" = NULL WHERE "approval_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "approval_requests" ar WHERE ar."id" = "reimbursements"."approval_id" AND ar."organization_id" = "reimbursements"."org_id");--> statement-breakpoint
UPDATE "canteen_claims" cc SET "is_active" = false FROM "approval_requests" ar WHERE cc."approval_id" = ar."id" AND cc."org_id" = ar."organization_id" AND ar."state"->>'status' = 'rejected';--> statement-breakpoint
UPDATE "canteen_claims" cc SET "is_active" = false WHERE cc."is_active" = true AND EXISTS (SELECT 1 FROM "canteen_claims" prev WHERE prev."org_id" = cc."org_id" AND prev."employee_id" = cc."employee_id" AND prev."claim_date" = cc."claim_date" AND prev."is_active" = true AND (prev."created_at", prev."id") < (cc."created_at", cc."id"));--> statement-breakpoint
UPDATE "leave_requests" lr SET "is_active" = false FROM "approval_requests" ar WHERE lr."approval_id" = ar."id" AND lr."org_id" = ar."organization_id" AND ar."state"->>'status' = 'rejected';--> statement-breakpoint
UPDATE "leave_requests" lr SET "is_active" = false WHERE lr."is_active" = true AND EXISTS (SELECT 1 FROM "leave_requests" prev WHERE prev."org_id" = lr."org_id" AND prev."employee_id" = lr."employee_id" AND prev."is_active" = true AND daterange(prev."start_date", prev."end_date", '[]') && daterange(lr."start_date", lr."end_date", '[]') AND (prev."created_at", prev."id") < (lr."created_at", lr."id"));--> statement-breakpoint
ALTER TABLE "canteen_claims" ADD CONSTRAINT "canteen_claims_approval_org_fk" FOREIGN KEY ("approval_id","org_id") REFERENCES "public"."approval_requests"("id","organization_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canteen_claims" ADD CONSTRAINT "canteen_claims_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canteen_claims" ADD CONSTRAINT "canteen_claims_menu_org_fk" FOREIGN KEY ("menu_id","org_id") REFERENCES "public"."canteen_menus"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_loans" ADD CONSTRAINT "employee_loans_approval_org_fk" FOREIGN KEY ("approval_id","org_id") REFERENCES "public"."approval_requests"("id","organization_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_loans" ADD CONSTRAINT "employee_loans_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_savings" ADD CONSTRAINT "employee_savings_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_candidates" ADD CONSTRAINT "job_candidates_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_approval_org_fk" FOREIGN KEY ("approval_id","org_id") REFERENCES "public"."approval_requests"("id","organization_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD CONSTRAINT "reimbursements_approval_org_fk" FOREIGN KEY ("approval_id","org_id") REFERENCES "public"."approval_requests"("id","organization_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD CONSTRAINT "reimbursements_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_assignments" ADD CONSTRAINT "review_assignments_reviewer_user_id_users_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_assignments" ADD CONSTRAINT "review_assignments_reviewee_user_id_users_id_fk" FOREIGN KEY ("reviewee_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "canteen_claims_org_emp_date_active_unique" ON "canteen_claims" USING btree ("org_id","employee_id","claim_date") WHERE is_active = true;--> statement-breakpoint
UPDATE "employees" e SET "employee_no" = e."employee_no" || '-dup-' || e."id"::text WHERE EXISTS (SELECT 1 FROM "employees" prev WHERE prev."org_id" = e."org_id" AND lower(prev."employee_no") = lower(e."employee_no") AND (prev."created_at", prev."id") < (e."created_at", e."id"));--> statement-breakpoint
CREATE UNIQUE INDEX "employees_org_no_lower_unique" ON "employees" USING btree ("org_id",lower("employee_no"));--> statement-breakpoint
CREATE INDEX "leave_requests_org_emp_dates_idx" ON "leave_requests" USING btree ("org_id","employee_id","start_date","end_date");--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_no_overlap" EXCLUDE USING gist ("org_id" WITH =, "employee_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&) WHERE ("is_active" = true);--> statement-breakpoint
DELETE FROM "employee_shifts" es WHERE EXISTS (SELECT 1 FROM "employee_shifts" newer WHERE newer."org_id" = es."org_id" AND newer."employee_id" = es."employee_id" AND newer."effective_date" = es."effective_date" AND (newer."created_at", newer."id") > (es."created_at", es."id"));--> statement-breakpoint
ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_org_emp_date_unique" UNIQUE("org_id","employee_id","effective_date");--> statement-breakpoint
ALTER TABLE "ai_meeting_recaps" ADD CONSTRAINT "ai_meeting_recaps_duration_check" CHECK (audio_duration_sec IS NULL OR (audio_duration_sec >= 0 AND audio_duration_sec <= 86400));--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_amount_check" CHECK (amount >= 0 AND amount <= 9007199254740991);--> statement-breakpoint
ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_value_check" CHECK (value >= 0 AND value <= 9007199254740991);--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_depreciable_check" CHECK (salvage_value <= cost AND useful_life_months >= 1 AND useful_life_months <= 1200);--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_amounts_check" CHECK (cost >= 0 AND cost <= 9007199254740991 AND salvage_value >= 0 AND salvage_value <= 9007199254740991 AND total_depreciated >= 0 AND total_depreciated <= 9007199254740991);--> statement-breakpoint
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_amounts_check" CHECK (unit_price >= 0 AND unit_price <= 9007199254740991 AND line_total >= 0 AND line_total <= 9007199254740991);--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_amount_check" CHECK (amount >= 0 AND amount <= 9007199254740991);--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_amounts_check" CHECK (subtotal >= 0 AND subtotal <= 9007199254740991 AND tax_amount >= 0 AND tax_amount <= 9007199254740991 AND total >= 0 AND total <= 9007199254740991 AND paid_amount >= 0 AND paid_amount <= 9007199254740991);--> statement-breakpoint
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_net_amount_check" CHECK (net_amount >= 0 AND net_amount <= 9007199254740991);--> statement-breakpoint
ALTER TABLE "pos_sale_items" ADD CONSTRAINT "pos_sale_items_amounts_check" CHECK (unit_price >= 0 AND unit_price <= 9007199254740991 AND line_total >= 0 AND line_total <= 9007199254740991);--> statement-breakpoint
ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_amounts_check" CHECK (subtotal >= 0 AND subtotal <= 9007199254740991 AND tax_amount >= 0 AND tax_amount <= 9007199254740991 AND total >= 0 AND total <= 9007199254740991);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_price_check" CHECK (price >= 0 AND price <= 9007199254740991);--> statement-breakpoint
ALTER TABLE "whatsapp_sessions" ADD CONSTRAINT "whatsapp_sessions_desired_status_check" CHECK (desired_status IN ('connected', 'disconnected'));