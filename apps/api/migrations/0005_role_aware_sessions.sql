ALTER TABLE "employees" ADD COLUMN "access_generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "access_blocked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "access_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "access_role" text;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "last_admin_generation" integer;--> statement-breakpoint
ALTER TABLE "oidc_login_attempts" ADD COLUMN "started_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL;--> statement-breakpoint
ALTER TABLE "oidc_login_attempts" ADD COLUMN "step_up_subject" text;--> statement-breakpoint
CREATE INDEX "app_sessions_employee_idx" ON "app_sessions" USING btree (("sess"->>'employeeId'));--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_access_generation_nonnegative" CHECK ("employees"."access_generation" >= 0);--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_access_role_valid" CHECK ("employees"."access_role" IN ('employee', 'administrator'));--> statement-breakpoint
-- V1 cookies and unfinished authorization attempts lack the generation and assurance checks.
DELETE FROM "oidc_login_attempts";--> statement-breakpoint
DELETE FROM "app_sessions";
