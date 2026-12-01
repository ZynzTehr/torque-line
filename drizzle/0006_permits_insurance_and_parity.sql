ALTER TYPE "public"."attachment_kind" ADD VALUE 'permit_document';--> statement-breakpoint
ALTER TYPE "public"."attachment_kind" ADD VALUE 'insurance_document';--> statement-breakpoint
ALTER TYPE "public"."attachment_kind" ADD VALUE 'unit_photo';--> statement-breakpoint
CREATE TABLE "insurance_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fleet_id" uuid NOT NULL,
	"equipment_id" uuid,
	"coverage_type" text NOT NULL,
	"carrier" text NOT NULL,
	"policy_number" text NOT NULL,
	"broker" text,
	"coverage_limit" numeric(12, 2),
	"deductible" numeric(12, 2),
	"annual_premium" numeric(12, 2),
	"effective_date" date,
	"expiration_date" date NOT NULL,
	"notes" text,
	"renewed_from_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "insurance_amounts_nonneg" CHECK (coalesce("insurance_policies"."coverage_limit", 0) >= 0 and coalesce("insurance_policies"."deductible", 0) >= 0 and coalesce("insurance_policies"."annual_premium", 0) >= 0),
	CONSTRAINT "insurance_date_order" CHECK ("insurance_policies"."effective_date" is null or "insurance_policies"."expiration_date" >= "insurance_policies"."effective_date"),
	CONSTRAINT "insurance_no_self_renew" CHECK ("insurance_policies"."renewed_from_id" is null or "insurance_policies"."renewed_from_id" <> "insurance_policies"."id")
);
--> statement-breakpoint
CREATE TABLE "permits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fleet_id" uuid NOT NULL,
	"equipment_id" uuid NOT NULL,
	"permit_type" text NOT NULL,
	"permit_number" text NOT NULL,
	"jurisdiction" text,
	"issue_date" date,
	"expiration_date" date,
	"permanent" boolean DEFAULT false NOT NULL,
	"fee" numeric(12, 2),
	"notes" text,
	"renewed_from_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "permits_fee_nonneg" CHECK (coalesce("permits"."fee", 0) >= 0),
	CONSTRAINT "permits_expiration_check" CHECK (("permits"."permanent" and "permits"."expiration_date" is null) or (not "permits"."permanent" and "permits"."expiration_date" is not null)),
	CONSTRAINT "permits_date_order" CHECK ("permits"."issue_date" is null or "permits"."expiration_date" is null or "permits"."expiration_date" >= "permits"."issue_date"),
	CONSTRAINT "permits_no_self_renew" CHECK ("permits"."renewed_from_id" is null or "permits"."renewed_from_id" <> "permits"."id")
);
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN "sample_loaded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "tour_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_fleet_id_fleets_id_fk" FOREIGN KEY ("fleet_id") REFERENCES "public"."fleets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_renewed_from_id_insurance_policies_id_fk" FOREIGN KEY ("renewed_from_id") REFERENCES "public"."insurance_policies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_equipment_fk" FOREIGN KEY ("fleet_id","equipment_id") REFERENCES "public"."equipment"("fleet_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permits" ADD CONSTRAINT "permits_renewed_from_id_permits_id_fk" FOREIGN KEY ("renewed_from_id") REFERENCES "public"."permits"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permits" ADD CONSTRAINT "permits_equipment_fk" FOREIGN KEY ("fleet_id","equipment_id") REFERENCES "public"."equipment"("fleet_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "insurance_fleet_equipment" ON "insurance_policies" USING btree ("fleet_id","equipment_id");--> statement-breakpoint
CREATE INDEX "insurance_fleet_expiration" ON "insurance_policies" USING btree ("fleet_id","expiration_date");--> statement-breakpoint
CREATE INDEX "permits_fleet_equipment" ON "permits" USING btree ("fleet_id","equipment_id");--> statement-breakpoint
CREATE INDEX "permits_fleet_expiration" ON "permits" USING btree ("fleet_id","expiration_date");