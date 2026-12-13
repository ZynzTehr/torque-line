CREATE TABLE "ai_global_usage" (
	"day" date PRIMARY KEY NOT NULL,
	"requests" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purge_failed_objects" (
	"storage_key" text PRIMARY KEY NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_tried_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone DEFAULT now() NOT NULL,
	"count" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE INDEX "purge_failed_objects_tried" ON "purge_failed_objects" USING btree ("last_tried_at");--> statement-breakpoint
CREATE INDEX "rate_limits_window_start" ON "rate_limits" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "ai_usage_day" ON "ai_usage" USING btree ("day");--> statement-breakpoint
CREATE INDEX "attachments_parent_created" ON "attachments" USING btree ("fleet_id","kind","parent_id","created_at");--> statement-breakpoint
CREATE INDEX "diagnostic_causes_fleet_session" ON "diagnostic_causes" USING btree ("fleet_id","session_id");--> statement-breakpoint
CREATE INDEX "diagnostic_sessions_equipment" ON "diagnostic_sessions" USING btree ("equipment_id");--> statement-breakpoint
CREATE INDEX "diagnostic_turns_fleet_session" ON "diagnostic_turns" USING btree ("fleet_id","session_id");--> statement-breakpoint
CREATE INDEX "fuel_lines_fleet_equipment" ON "fuel_lines" USING btree ("fleet_id","equipment_id");--> statement-breakpoint
CREATE INDEX "fuel_lines_equipment" ON "fuel_lines" USING btree ("equipment_id");--> statement-breakpoint
CREATE INDEX "insurance_renewed_from" ON "insurance_policies" USING btree ("renewed_from_id");--> statement-breakpoint
CREATE INDEX "schedules_fleet" ON "maintenance_schedules" USING btree ("fleet_id");--> statement-breakpoint
CREATE INDEX "permits_renewed_from" ON "permits" USING btree ("renewed_from_id");--> statement-breakpoint
CREATE INDEX "readings_fleet_observed" ON "readings" USING btree ("fleet_id","observed_at");--> statement-breakpoint
CREATE INDEX "service_fleet_date" ON "service_records" USING btree ("fleet_id","date","created_at");--> statement-breakpoint
CREATE INDEX "service_fleet_schedule" ON "service_records" USING btree ("fleet_id","schedule_id");