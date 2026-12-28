CREATE TABLE "room_policy_coverage" (
	"room_id" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"origin" text NOT NULL,
	CONSTRAINT "room_policy_coverage_room_id_started_at_pk" PRIMARY KEY("room_id","started_at"),
	CONSTRAINT "coverage_origin" CHECK ("room_policy_coverage"."origin" IN ('migration','creation','recovery')),
	CONSTRAINT "coverage_end" CHECK ("room_policy_coverage"."ended_at" IS NULL OR "room_policy_coverage"."ended_at" > "room_policy_coverage"."started_at")
);
--> statement-breakpoint
CREATE TABLE "room_policy_history" (
	"room_id" text NOT NULL,
	"coverage_start" timestamp with time zone NOT NULL,
	"version" integer NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"name" text NOT NULL,
	"active" boolean NOT NULL,
	"weekly" jsonb NOT NULL,
	"closures" jsonb NOT NULL,
	CONSTRAINT "room_policy_history_room_id_coverage_start_version_pk" PRIMARY KEY("room_id","coverage_start","version"),
	CONSTRAINT "policy_effective" CHECK ("room_policy_history"."effective_at" >= "room_policy_history"."coverage_start")
);
--> statement-breakpoint
ALTER TABLE "room_policy_history" ADD CONSTRAINT "room_policy_history_room_id_coverage_start_room_policy_coverage_room_id_started_at_fk" FOREIGN KEY ("room_id","coverage_start") REFERENCES "public"."room_policy_coverage"("room_id","started_at") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coverage_open" ON "room_policy_coverage" USING btree ("room_id") WHERE "room_policy_coverage"."ended_at" IS NULL;
--> statement-breakpoint
REVOKE ALL ON public.room_policy_history, public.room_policy_coverage FROM PUBLIC;
--> statement-breakpoint
-- Reserve a catalog guard before inserting any room, including a seed batch.
CREATE FUNCTION public.lock_room_catalog_for_creation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(7316, 1);
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.lock_room_catalog_for_creation() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER room_catalog_creation BEFORE INSERT ON public.rooms
FOR EACH STATEMENT EXECUTE FUNCTION public.lock_room_catalog_for_creation();
--> statement-breakpoint
CREATE FUNCTION public.record_room_policy(p_room text, p_effective timestamptz, p_origin text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_start timestamptz;
  v_previous timestamptz;
BEGIN
  IF p_origin IS NOT NULL THEN
    INSERT INTO public.room_policy_coverage(room_id,started_at,origin)
    VALUES (p_room,p_effective,p_origin);
  END IF;

  SELECT started_at INTO STRICT v_start FROM public.room_policy_coverage
  WHERE room_id=p_room AND ended_at IS NULL;
  SELECT effective_at INTO v_previous FROM public.room_policy_history
  WHERE room_id=p_room AND coverage_start=v_start ORDER BY version DESC LIMIT 1;
  IF p_effective < v_previous THEN
    RAISE EXCEPTION 'Room policy clock regression';
  END IF;

  INSERT INTO public.room_policy_history(room_id,coverage_start,version,effective_at,name,active,weekly,closures)
  SELECT r.id,v_start,r.version,p_effective,r.name,r.active,public.room_week(r.id),
    COALESCE((SELECT jsonb_agg(jsonb_build_object('date',to_char(c.date,'YYYY-MM-DD'),
      'startMinute',c.start_minute,'endMinute',c.end_minute) ORDER BY c.date,c.start_minute)
      FROM public.room_closures c WHERE c.room_id=r.id),'[]'::jsonb)
  FROM public.rooms r WHERE r.id=p_room;
  IF NOT FOUND THEN RAISE EXCEPTION 'Room missing during policy capture'; END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.record_room_policy(text,timestamptz,text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.capture_room_policy() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.record_room_policy(NEW.id,clock_timestamp(),'creation');
  ELSIF NEW.version IS DISTINCT FROM OLD.version THEN
    PERFORM public.record_room_policy(NEW.id,clock_timestamp(),NULL);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.capture_room_policy() FROM PUBLIC;
--> statement-breakpoint
-- PostgreSQL runs same-kind triggers alphabetically, after room_initial_hours.
CREATE TRIGGER room_policy_capture AFTER INSERT OR UPDATE OF version ON public.rooms
FOR EACH ROW EXECUTE FUNCTION public.capture_room_policy();
--> statement-breakpoint
LOCK TABLE public.rooms, public.room_weekly_windows, public.room_closures IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE
  v_cutoff timestamptz := clock_timestamp();
  v_room text;
BEGIN
  FOR v_room IN SELECT id FROM public.rooms ORDER BY id LOOP
    PERFORM public.record_room_policy(v_room,v_cutoff,'migration');
  END LOOP;
END $$;
