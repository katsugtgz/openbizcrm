CREATE TYPE "public"."candidate_stage" AS ENUM('applied', 'screening', 'interview', 'offer', 'hired', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."job_posting_status" AS ENUM('open', 'closed');--> statement-breakpoint
CREATE TYPE "public"."loan_status" AS ENUM('pending', 'active', 'paid', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."reimbursement_kind" AS ENUM('reimbursement', 'kasbon');--> statement-breakpoint
CREATE TYPE "public"."saving_kind" AS ENUM('deposit', 'withdrawal');--> statement-breakpoint
ALTER TYPE "public"."attendance_status" ADD VALUE IF NOT EXISTS 'wfa';--> statement-breakpoint
ALTER TYPE "public"."leave_type" ADD VALUE IF NOT EXISTS 'wfa';--> statement-breakpoint
CREATE TABLE "ai_meeting_recaps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid,
	"title" text NOT NULL,
	"transcript" text NOT NULL,
	"summary" text NOT NULL,
	"action_items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"audio_duration_sec" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ai_meeting_recaps_duration_check" CHECK (audio_duration_sec IS NULL OR audio_duration_sec >= 0)
);
--> statement-breakpoint
CREATE TABLE "canteen_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"menu_id" uuid,
	"item_name" text NOT NULL,
	"amount" bigint NOT NULL,
	"claim_date" date NOT NULL,
	"approval_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "canteen_claims_amount_check" CHECK (amount >= 0 AND amount <= 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "canteen_menus" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"price" bigint NOT NULL,
	"is_available" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "canteen_menus_id_org_key" UNIQUE("id","org_id"),
	CONSTRAINT "canteen_menus_price_check" CHECK (price >= 0 AND price <= 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "employee_loans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"principal_amount" bigint NOT NULL,
	"installments_total" integer NOT NULL,
	"installments_paid" integer DEFAULT 0 NOT NULL,
	"monthly_installment" bigint NOT NULL,
	"purpose" text,
	"approval_id" uuid,
	"status" "loan_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "employee_loans_amounts_check" CHECK (principal_amount > 0 AND principal_amount <= 9007199254740991 AND monthly_installment > 0 AND monthly_installment <= 9007199254740991),
	CONSTRAINT "employee_loans_installments_check" CHECK (installments_total >= 1 AND installments_total <= 120 AND installments_paid >= 0 AND installments_paid <= installments_total)
);
--> statement-breakpoint
CREATE TABLE "employee_savings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"kind" "saving_kind" NOT NULL,
	"amount" bigint NOT NULL,
	"note" text,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "employee_savings_amount_check" CHECK (amount > 0 AND amount <= 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "employee_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"branch_id" uuid,
	"effective_date" date NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "field_visits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"client_name" text NOT NULL,
	"location_label" text NOT NULL,
	"latitude" text,
	"longitude" text,
	"visited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text,
	"stage" "candidate_stage" DEFAULT 'applied' NOT NULL,
	"interview_at" timestamp with time zone,
	"notes" text,
	"employee_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_postings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"title" text NOT NULL,
	"department_id" uuid,
	"branch_id" uuid,
	"status" "job_posting_status" DEFAULT 'open' NOT NULL,
	"description" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "job_postings_id_org_key" UNIQUE("id","org_id")
);
--> statement-breakpoint
CREATE TABLE "reimbursements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"kind" "reimbursement_kind" DEFAULT 'reimbursement' NOT NULL,
	"title" text NOT NULL,
	"amount" bigint NOT NULL,
	"expense_date" date NOT NULL,
	"notes" text,
	"approval_id" uuid,
	"paid_at" timestamp with time zone,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "reimbursements_amount_check" CHECK (amount > 0 AND amount <= 9007199254740991)
);
--> statement-breakpoint
ALTER TABLE "employees" DROP CONSTRAINT "employees_base_salary_check";--> statement-breakpoint
ALTER TABLE "review_assignments" DROP CONSTRAINT "review_assignments_reviewer_member_fk";
--> statement-breakpoint
ALTER TABLE "review_assignments" DROP CONSTRAINT "review_assignments_reviewee_member_fk";
--> statement-breakpoint
ALTER TABLE "review_assignments" ADD COLUMN "public_token" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_outbox" ADD COLUMN "dedupe_key" text;--> statement-breakpoint
ALTER TABLE "ai_meeting_recaps" ADD CONSTRAINT "ai_meeting_recaps_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_meeting_recaps" ADD CONSTRAINT "ai_meeting_recaps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canteen_claims" ADD CONSTRAINT "canteen_claims_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canteen_claims" ADD CONSTRAINT "canteen_claims_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canteen_claims" ADD CONSTRAINT "canteen_claims_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canteen_claims" ADD CONSTRAINT "canteen_claims_menu_org_fk" FOREIGN KEY ("menu_id","org_id") REFERENCES "public"."canteen_menus"("id","org_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canteen_menus" ADD CONSTRAINT "canteen_menus_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_loans" ADD CONSTRAINT "employee_loans_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_loans" ADD CONSTRAINT "employee_loans_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_loans" ADD CONSTRAINT "employee_loans_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_savings" ADD CONSTRAINT "employee_savings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_savings" ADD CONSTRAINT "employee_savings_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_id_org_key" UNIQUE("id","org_id");--> statement-breakpoint
ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_shift_org_fk" FOREIGN KEY ("shift_id","org_id") REFERENCES "public"."shifts"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_branch_org_fk" FOREIGN KEY ("branch_id","org_id") REFERENCES "public"."branches"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_visits" ADD CONSTRAINT "field_visits_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_candidates" ADD CONSTRAINT "job_candidates_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_candidates" ADD CONSTRAINT "job_candidates_job_org_fk" FOREIGN KEY ("job_id","org_id") REFERENCES "public"."job_postings"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_candidates" ADD CONSTRAINT "job_candidates_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_department_org_fk" FOREIGN KEY ("department_id","org_id") REFERENCES "public"."departments"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_branch_org_fk" FOREIGN KEY ("branch_id","org_id") REFERENCES "public"."branches"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD CONSTRAINT "reimbursements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD CONSTRAINT "reimbursements_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD CONSTRAINT "reimbursements_employee_org_fk" FOREIGN KEY ("employee_id","org_id") REFERENCES "public"."employees"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_meeting_recaps_org_created_idx" ON "ai_meeting_recaps" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "canteen_claims_org_date_idx" ON "canteen_claims" USING btree ("org_id","claim_date");--> statement-breakpoint
CREATE INDEX "canteen_menus_org_idx" ON "canteen_menus" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "employee_loans_org_emp_idx" ON "employee_loans" USING btree ("org_id","employee_id","status");--> statement-breakpoint
CREATE INDEX "employee_savings_org_emp_idx" ON "employee_savings" USING btree ("org_id","employee_id","recorded_at");--> statement-breakpoint
CREATE INDEX "employee_shifts_org_emp_idx" ON "employee_shifts" USING btree ("org_id","employee_id","effective_date");--> statement-breakpoint
CREATE INDEX "field_visits_org_visited_idx" ON "field_visits" USING btree ("org_id","visited_at");--> statement-breakpoint
CREATE INDEX "job_candidates_org_job_idx" ON "job_candidates" USING btree ("org_id","job_id","stage");--> statement-breakpoint
CREATE INDEX "job_postings_org_status_idx" ON "job_postings" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "reimbursements_org_created_idx" ON "reimbursements" USING btree ("org_id","created_at");--> statement-breakpoint
UPDATE "leave_requests" SET "approval_id" = NULL WHERE "approval_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "approval_requests" ar WHERE ar."id" = "leave_requests"."approval_id");--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_assignments" ADD CONSTRAINT "review_assignments_reviewer_member_fk" FOREIGN KEY ("org_id","reviewer_user_id") REFERENCES "public"."org_memberships"("org_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_assignments" ADD CONSTRAINT "review_assignments_reviewee_member_fk" FOREIGN KEY ("org_id","reviewee_user_id") REFERENCES "public"."org_memberships"("org_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_outbox_org_dedupe_unique" ON "whatsapp_outbox" USING btree ("org_id","dedupe_key") WHERE dedupe_key IS NOT NULL;--> statement-breakpoint
ALTER TABLE "review_assignments" ADD CONSTRAINT "review_assignments_public_token_unique" UNIQUE("public_token");--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_base_salary_check" CHECK (base_salary >= 0 AND base_salary <= 9007199254740991);