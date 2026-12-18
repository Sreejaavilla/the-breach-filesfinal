
-- The Breach Files
-- Fresh Supabase project migration proposal
-- Target: PostgreSQL 17.12
--
-- IMPORTANT:
-- 1. Intended for a fresh project with no application tables.
-- 2. Review and test in staging before production use.
-- 3. Do not run against an existing populated database without a separate audit.

BEGIN;

-- ============================================================
-- 1. EXTENSION
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================
-- 2. APPLICATION TABLES
-- ============================================================

CREATE TABLE public.profiles (
    id uuid NOT NULL
        CONSTRAINT profiles_pkey PRIMARY KEY
        REFERENCES auth.users(id) ON DELETE CASCADE,

    username text NOT NULL
        CONSTRAINT profiles_username_key UNIQUE
        CONSTRAINT profiles_username_nonempty_check
            CHECK (btrim(username) <> '')
        CONSTRAINT profiles_username_length_check
            CHECK (char_length(username) BETWEEN 1 AND 64),

    role text NOT NULL DEFAULT 'participant'
        CONSTRAINT profiles_role_check
            CHECK (role IN ('participant', 'admin')),

    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE public.user_progress (
    user_id uuid NOT NULL
        CONSTRAINT user_progress_pkey PRIMARY KEY
        REFERENCES public.profiles(id) ON DELETE CASCADE,

    completed_stages integer[] NOT NULL DEFAULT '{}',

    current_stage integer NOT NULL DEFAULT 1
        CONSTRAINT user_progress_current_stage_check
            CHECK (current_stage BETWEEN 1 AND 5),

    stage_scores jsonb NOT NULL DEFAULT '{}'::jsonb,

    total_score integer NOT NULL DEFAULT 0
        CONSTRAINT user_progress_total_score_check
            CHECK (total_score BETWEEN 0 AND 500),

    case_concluded boolean NOT NULL DEFAULT false,

    last_activity_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE public.stage_submissions (
    id uuid NOT NULL DEFAULT gen_random_uuid()
        CONSTRAINT stage_submissions_pkey PRIMARY KEY,

    user_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,

    stage_id integer NOT NULL
        CONSTRAINT stage_submissions_stage_id_check
            CHECK (stage_id BETWEEN 1 AND 5),

    payload jsonb NOT NULL,

    score integer NOT NULL
        CONSTRAINT stage_submissions_score_check
            CHECK (score BETWEEN 0 AND 100),

    breakdown jsonb NOT NULL DEFAULT '{}'::jsonb,

    completion_status boolean NOT NULL DEFAULT false,

    submitted_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX idx_submissions_user_stage
    ON public.stage_submissions(user_id, stage_id);

CREATE INDEX idx_user_progress_leaderboard
    ON public.user_progress(total_score DESC, last_activity_at ASC);

-- ============================================================
-- 3. DETERMINISTIC USERNAME CANDIDATE GENERATOR
-- ============================================================

CREATE OR REPLACE FUNCTION public.make_username_candidate(
    p_base text,
    p_user_id uuid,
    p_attempt integer
)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
    SELECT CASE
        WHEN p_attempt = 1
            THEN pg_catalog.left(pg_catalog.btrim(p_base), 64)
        ELSE
            pg_catalog.left(pg_catalog.btrim(p_base), 24)
            || '_'
            || pg_catalog.replace(p_user_id::text, '-', '')
            || '_'
            || p_attempt::text
    END;
$$;

ALTER FUNCTION public.make_username_candidate(text, uuid, integer)
    OWNER TO postgres;

REVOKE ALL ON FUNCTION
    public.make_username_candidate(text, uuid, integer)
    FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.make_username_candidate(text, uuid, integer)
    TO postgres;

-- ============================================================
-- 4. PRIVILEGED SIGNUP PROVISIONER
-- ============================================================

CREATE OR REPLACE FUNCTION public.provision_auth_user(
    p_user_id uuid,
    p_base_username text
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_base text;
    v_candidate text;
    v_attempt integer;
    v_constraint text;
    v_profile_exists boolean;
BEGIN
    IF p_base_username IS NULL OR pg_catalog.btrim(p_base_username) = '' THEN
        v_base := 'investigator_' ||
            pg_catalog.substr(p_user_id::text, 1, 8);
    ELSE
        v_base := pg_catalog.btrim(p_base_username);
    END IF;

    IF pg_catalog.length(v_base) = 0 THEN
        v_base := 'investigator_' ||
            pg_catalog.substr(p_user_id::text, 1, 8);
    END IF;

    -- Existing profile: ensure progress exists and return.
    IF EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = p_user_id
    ) THEN
        INSERT INTO public.user_progress (user_id)
        VALUES (p_user_id)
        ON CONFLICT (user_id) DO NOTHING;

        RETURN;
    END IF;

    -- Bounded username allocation. The INSERT is authoritative;
    -- candidate generation alone does not guarantee uniqueness.
    FOR v_attempt IN 1..8 LOOP
        v_candidate :=
            public.make_username_candidate(
                v_base,
                p_user_id,
                v_attempt
            );

        BEGIN
            INSERT INTO public.profiles (id, username, role)
            VALUES (p_user_id, v_candidate, 'participant');

            EXIT;

        EXCEPTION
            WHEN unique_violation THEN
                GET STACKED DIAGNOSTICS
                    v_constraint = CONSTRAINT_NAME;

                IF v_constraint = 'profiles_username_key' THEN
                    CONTINUE;

                ELSIF v_constraint = 'profiles_pkey' THEN
                    SELECT EXISTS (
                        SELECT 1
                        FROM public.profiles AS p
                        WHERE p.id = p_user_id
                    )
                    INTO v_profile_exists;

                    IF v_profile_exists THEN
                        EXIT;
                    END IF;

                    RAISE;

                ELSE
                    RAISE;
                END IF;
        END;
    END LOOP;

    -- A successful insert or an existing profile must now exist.
    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = p_user_id
    ) THEN
        RAISE EXCEPTION
            'Unable to provision profile and unique username for auth user % after 8 attempts',
            p_user_id;
    END IF;

    INSERT INTO public.user_progress (user_id)
    VALUES (p_user_id)
    ON CONFLICT (user_id) DO NOTHING;
END;
$$;

ALTER FUNCTION public.provision_auth_user(uuid, text)
    OWNER TO postgres;

REVOKE ALL ON FUNCTION
    public.provision_auth_user(uuid, text)
    FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.provision_auth_user(uuid, text)
    TO postgres;

-- ============================================================
-- 5. AUTH SIGNUP TRIGGER
-- ============================================================

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_base text;
BEGIN
    v_base := COALESCE(
        NULLIF(
            pg_catalog.btrim(NEW.raw_user_meta_data->>'username'),
            ''
        ),
        NULLIF(
            pg_catalog.split_part(NEW.email, '@', 1),
            ''
        ),
        'investigator_' ||
            pg_catalog.substr(NEW.id::text, 1, 8)
    );

    PERFORM public.provision_auth_user(NEW.id, v_base);

    RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_new_user()
    OWNER TO postgres;

REVOKE ALL ON FUNCTION public.handle_new_user()
    FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.handle_new_user()
    TO postgres;

CREATE TRIGGER on_auth_user_created
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION public.handle_new_user();

-- ============================================================
-- 6. ADMIN AUTHORIZATION HELPER
-- ============================================================

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = auth.uid()
          AND p.role = 'admin'
    );
$$;

ALTER FUNCTION public.is_admin()
    OWNER TO postgres;

REVOKE ALL ON FUNCTION public.is_admin()
    FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.is_admin()
    TO authenticated;

-- ============================================================
-- 7. ROLE-PROTECTION TRIGGER
-- ============================================================
--
-- SECURITY INVOKER is intentional.
-- current_user must reflect the invoking database role.
--
-- Authorization for role changes is limited to verified database roles.

CREATE OR REPLACE FUNCTION public.prevent_role_tampering()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_privileged boolean;
BEGIN
    v_privileged :=
        current_user IN ('service_role', 'postgres', 'supabase_admin')
        OR session_user IN ('service_role', 'postgres', 'supabase_admin');

    IF NEW.role IS DISTINCT FROM OLD.role AND NOT v_privileged THEN
        RAISE EXCEPTION
            'Privilege escalation violation: Participants cannot alter user roles.';
    END IF;

    NEW.updated_at := pg_catalog.now();

    RETURN NEW;
END;
$$;

ALTER FUNCTION public.prevent_role_tampering()
    OWNER TO postgres;

REVOKE ALL ON FUNCTION public.prevent_role_tampering()
    FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER enforce_profile_immutability
BEFORE UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.prevent_role_tampering();

-- ============================================================
-- 8. ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stage_submissions ENABLE ROW LEVEL SECURITY;

-- Profiles: own row or administrator.

CREATE POLICY "Users can view own profile"
ON public.profiles
FOR SELECT
TO authenticated
USING (
    auth.uid() = id
    OR public.is_admin()
);

CREATE POLICY "Users can update own username only"
ON public.profiles
FOR UPDATE
TO authenticated
USING (auth.uid() = id)
WITH CHECK (auth.uid() = id);

CREATE POLICY "Deny direct profile insertion"
ON public.profiles
FOR INSERT
TO authenticated
WITH CHECK (false);

CREATE POLICY "Deny direct profile deletion"
ON public.profiles
FOR DELETE
TO authenticated
USING (false);

-- Progress: own row or administrator.

CREATE POLICY "Users can view own progress"
ON public.user_progress
FOR SELECT
TO authenticated
USING (
    auth.uid() = user_id
    OR public.is_admin()
);

CREATE POLICY "Deny direct client progress insertion"
ON public.user_progress
FOR INSERT
TO authenticated
WITH CHECK (false);

CREATE POLICY "Deny direct client progress update"
ON public.user_progress
FOR UPDATE
TO authenticated
USING (false)
WITH CHECK (false);

CREATE POLICY "Deny direct client progress deletion"
ON public.user_progress
FOR DELETE
TO authenticated
USING (false);

-- Submissions: own rows or administrator.

CREATE POLICY "Users can view own submissions"
ON public.stage_submissions
FOR SELECT
TO authenticated
USING (
    auth.uid() = user_id
    OR public.is_admin()
);

CREATE POLICY "Deny direct client submission insert"
ON public.stage_submissions
FOR INSERT
TO authenticated
WITH CHECK (false);

CREATE POLICY "Deny direct client submission update"
ON public.stage_submissions
FOR UPDATE
TO authenticated
USING (false)
WITH CHECK (false);

CREATE POLICY "Deny direct client submission deletion"
ON public.stage_submissions
FOR DELETE
TO authenticated
USING (false);

-- ============================================================
-- 9. EXPLICIT PRIVILEGES
-- ============================================================

GRANT USAGE ON SCHEMA public
    TO anon, authenticated, service_role;

-- Browser profile read contract.
GRANT SELECT (id, username, role)
    ON public.profiles
    TO authenticated;

-- Only username updates are directly permitted.
GRANT UPDATE (username)
    ON public.profiles
    TO authenticated;

-- Needed for own-progress reads and Realtime authorization.
GRANT SELECT
    ON public.user_progress
    TO authenticated;

-- Own/admin submission reads.
GRANT SELECT
    ON public.stage_submissions
    TO authenticated;

-- Server-side operations.
GRANT SELECT, INSERT, UPDATE, DELETE
    ON public.profiles
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON public.user_progress
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON public.stage_submissions
    TO service_role;

-- ============================================================
-- 10. BACKFILL EXISTING AUTH USERS
-- ============================================================

DO $$
DECLARE
    v_user auth.users%ROWTYPE;
    v_base text;
BEGIN
    FOR v_user IN
        SELECT u.*
        FROM auth.users AS u
        WHERE NOT EXISTS (
            SELECT 1
            FROM public.profiles AS p
            WHERE p.id = u.id
        )
    LOOP
        v_base := COALESCE(
            NULLIF(
                pg_catalog.btrim(v_user.raw_user_meta_data->>'username'),
                ''
            ),
            NULLIF(
                pg_catalog.split_part(v_user.email, '@', 1),
                ''
            ),
            'investigator_' ||
                pg_catalog.substr(v_user.id::text, 1, 8)
        );

        PERFORM public.provision_auth_user(v_user.id, v_base);
    END LOOP;
END;
$$;

-- Ensure every existing profile has a progress row.
INSERT INTO public.user_progress (user_id)
SELECT p.id
FROM public.profiles AS p
ON CONFLICT (user_id) DO NOTHING;

-- ============================================================
-- 11. PUBLIC LEADERBOARD VIEW
-- ============================================================
--
-- Definer-owned view. Its owner is postgres, which has BYPASSRLS.
-- Only the five intended public columns are exposed.

CREATE VIEW public.leaderboard_view
WITH (
    security_barrier = true,
    security_invoker = false
)
AS
SELECT
    p.username,
    COALESCE(up.total_score, 0) AS total_score,
    COALESCE(cardinality(up.completed_stages), 0) AS stages_completed,
    COALESCE(up.case_concluded, false) AS case_concluded,
    up.last_activity_at
FROM public.profiles AS p
LEFT JOIN public.user_progress AS up
    ON p.id = up.user_id
WHERE p.role <> 'admin'
ORDER BY
    COALESCE(up.total_score, 0) DESC,
    COALESCE(cardinality(up.completed_stages), 0) DESC,
    up.last_activity_at ASC;

ALTER VIEW public.leaderboard_view OWNER TO postgres;

GRANT SELECT ON public.leaderboard_view
    TO anon, authenticated, service_role;

-- ============================================================
-- 12. REALTIME PUBLICATION
-- ============================================================

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'user_progress'
    ) THEN
        ALTER PUBLICATION supabase_realtime
            ADD TABLE public.user_progress;
    END IF;
END;
$$;

COMMIT;
