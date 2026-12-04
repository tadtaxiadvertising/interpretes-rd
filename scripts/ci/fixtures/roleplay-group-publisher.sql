-- Synthetic subset of prisma/schema.prisma for the isolated publisher.
-- Never apply to a live database.
CREATE TYPE public."RoleplayStatus" AS ENUM ('DRAFT','INVITED','STARTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW','EVALUATED','PASSED','FAILED','EXPIRED','CANCELLED');
CREATE TYPE public."RecruitmentApplicationStatus" AS ENUM ('APPLIED','PROFILE_PENDING','DOCUMENTS_PENDING','LANGUAGE_PENDING','TECHNICAL_PENDING','INDUCTION_PENDING','ROLEPLAY_PENDING','ROLEPLAY_IN_PROGRESS','ROLEPLAY_REVIEW','INTERVIEW_PENDING','INTERVIEW_SCHEDULED','INTERVIEW_REVIEW','OFFER_PENDING','OFFER_SENT','OFFER_ACCEPTED','CONTRACT_PENDING','BANKING_PENDING','TECH_SETUP_PENDING','TRAINING_PENDING','READY_FOR_ACTIVATION','HIRING','HIRED','REJECTED','WITHDRAWN','EXPIRED');
CREATE TABLE public.recruitment_candidates(id integer PRIMARY KEY);
CREATE TABLE public.interpreters(id integer PRIMARY KEY,status text);
CREATE TABLE public.recruitment_applications(id text PRIMARY KEY,candidate_id integer UNIQUE NOT NULL REFERENCES public.recruitment_candidates(id),status public."RecruitmentApplicationStatus" NOT NULL);
CREATE TABLE public.roleplay_sessions(
 id text PRIMARY KEY,interpreter_id integer REFERENCES public.interpreters(id) ON DELETE SET NULL,
 recruitment_candidate_id integer REFERENCES public.recruitment_candidates(id) ON DELETE SET NULL,
 base_audio_url text NOT NULL,base_audio_path text,status public."RoleplayStatus" NOT NULL DEFAULT 'DRAFT',
 current_scenario_index integer NOT NULL DEFAULT 0,created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at timestamp(3) NOT NULL,review_priority integer DEFAULT 0
);
CREATE UNIQUE INDEX roleplay_candidate_active_session_key ON public.roleplay_sessions(recruitment_candidate_id)
WHERE recruitment_candidate_id IS NOT NULL AND status IN ('DRAFT','INVITED','STARTED','IN_PROGRESS','SUBMITTED','UNDER_REVIEW');
CREATE TABLE public.roleplay_scenarios(
 id text PRIMARY KEY,session_id text NOT NULL REFERENCES public.roleplay_sessions(id) ON DELETE CASCADE,
 "order" integer NOT NULL,title text NOT NULL,base_audio_url text NOT NULL,duration_limit_sec integer,
 script_prompt text,studio_turn integer,studio_speaker text,studio_language text,
 source_start_sec double precision,source_end_sec double precision,expected_keys text[] NOT NULL,
 created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX ON public.roleplay_scenarios(session_id,"order");
CREATE TABLE public.roleplay_access(
 id text PRIMARY KEY,session_id text UNIQUE NOT NULL REFERENCES public.roleplay_sessions(id) ON DELETE CASCADE,
 token_hash text UNIQUE NOT NULL,invite_code text UNIQUE,expires_at timestamp(3) NOT NULL,
 used_at timestamp(3),validated_at timestamp(3),started_at timestamp(3),created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO public.recruitment_candidates VALUES (1),(2),(3),(4),(5);
INSERT INTO public.interpreters VALUES (1,'Activo'),(2,'Inactivo');
INSERT INTO public.recruitment_applications VALUES ('app1',1,'ROLEPLAY_PENDING'),('app2',2,'ROLEPLAY_PENDING'),('app3',3,'REJECTED'),('app4',4,'ROLEPLAY_PENDING'),('app5',5,'ROLEPLAY_PENDING');
INSERT INTO public.roleplay_sessions(id,interpreter_id,recruitment_candidate_id,base_audio_url,status,updated_at)
VALUES ('legacy-candidate',1,2,'https://fixture.invalid/legacy','DRAFT',CURRENT_TIMESTAMP);
-- Deliberate failure in the second recipient's scenario write, not before
-- the first recipient's complete session/scenario/access inserts.
CREATE FUNCTION public.fixture_fail_second_recipient() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
 IF EXISTS (SELECT 1 FROM public.roleplay_sessions WHERE id=NEW.session_id AND recruitment_candidate_id=5) THEN
   RAISE EXCEPTION 'Synthetic second-recipient scenario failure';
 END IF;
 RETURN NEW;
END
$f$;
CREATE TRIGGER fixture_fail_second_recipient BEFORE INSERT ON public.roleplay_scenarios
FOR EACH ROW EXECUTE FUNCTION public.fixture_fail_second_recipient();
