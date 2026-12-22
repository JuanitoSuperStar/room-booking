CREATE TABLE "management_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operation_id" uuid NOT NULL,
	"actor_id" uuid,
	"target_id" uuid,
	"action" text NOT NULL,
	"event" text NOT NULL,
	"outcome_code" text,
	"reason" text,
	"details" jsonb,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "management_coordination" (
	"id" integer PRIMARY KEY NOT NULL,
	"active_operation" uuid,
	CONSTRAINT "management_coordination_singleton" CHECK ("management_coordination"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "management_operations" (
	"internal_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"target_id" uuid,
	"action" text NOT NULL,
	"marker" uuid DEFAULT gen_random_uuid() NOT NULL,
	"fingerprint" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"phase" text DEFAULT 'reserved' NOT NULL,
	"encrypted_payload" text,
	"receipt" jsonb,
	"http_status" integer,
	"reason" text,
	"lease_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"lease_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "management_operations_marker_unique" UNIQUE("marker"),
	CONSTRAINT "management_operations_actor_key_unique" UNIQUE("actor_id","operation_id"),
	CONSTRAINT "management_operations_state_valid" CHECK ("management_operations"."state" IN ('pending', 'completed', 'failed', 'needs_review'))
);
--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "setup_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "email_reverification_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "last_verified_sign_in_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "credential_email_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "email_uncertain" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "directory_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "management_coordination" ADD CONSTRAINT "management_coordination_active_operation_management_operations_internal_id_fk" FOREIGN KEY ("active_operation") REFERENCES "public"."management_operations"("internal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "management_audit_operation_idx" ON "management_audit" USING btree ("operation_id");--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_directory_revision_nonnegative" CHECK ("employees"."directory_revision" >= 0);--> statement-breakpoint
INSERT INTO public.management_coordination (id, active_operation) VALUES (1, NULL);
--> statement-breakpoint
CREATE FUNCTION public.employee_future_booking_count(p_employee_id uuid)
RETURNS integer
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT count(*)::integer
  FROM public.bookings
  WHERE employee_id = p_employee_id AND canceled_at IS NULL
    AND starts_at > clock_timestamp()
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.employee_future_booking_count(uuid) FROM PUBLIC;
