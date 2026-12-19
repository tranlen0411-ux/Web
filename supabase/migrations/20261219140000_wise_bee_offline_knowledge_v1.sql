-- ============================================================================
-- MIGRATION: 20261219140000_wise_bee_offline_knowledge_v1.sql
-- DESCRIPTION: Wise Bee Offline Knowledge Assistant V1 (Phase 3 + Phase 4 Hardening)
--              Independent private schema, knowledge base, immutable revisions,
--              teacher class/subject scope governance, strict workflow
--              (DRAFT -> REVIEW -> PUBLISHED -> ARCHIVED), independent safety
--              gates (ALL OFF by default), rate limiting & concurrency leases.
-- RPC SECURITY MODEL (PHASE 4 SERVER-ONLY):
--   * ALL 9 public.rpc_wbk_* functions are SERVER-ONLY:
--     REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT EXECUTE TO service_role ONLY.
--   * Eliminates direct PostgREST RPC bypass of Edge Function ENV gates & guardrails.
--   * Edge Function MUST verify caller JWT via Supabase Auth (`getUser(jwt)`),
--     then pass verified `p_actor_id` to RPC. RPC independently verifies role,
--     is_disabled, class ownership, grade_level, and active teacher scope in DB.
-- INDEPENDENCE: 100% isolated from wise_bee_internal.* (Gemini schema untouched).
-- SEED POLICY: Zero knowledge rows seeded or published by this migration.
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ----------------------------------------------------------------------------
-- 0. DROP LEGACY PHASE-3 AUTHENTICATED SIGNATURES (PREVENT STALE OVERLOADS)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.rpc_wbk_admin_set_config(BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, INT, INT, INT, INT, INT, INT);
DROP FUNCTION IF EXISTS public.rpc_wbk_admin_set_teacher_scope(UUID, UUID, TEXT, BOOLEAN, BOOLEAN);
DROP FUNCTION IF EXISTS public.rpc_wbk_upsert_draft(UUID, INT, TEXT, TEXT, INT, TEXT, TEXT, TEXT, UUID, TEXT[], TEXT, TEXT, TEXT[], TEXT[], TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.rpc_wbk_transition_status(UUID, INT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.rpc_wbk_list_manageable_entries(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.rpc_wbk_get_entry_revisions(UUID);
DROP FUNCTION IF EXISTS public.rpc_wbk_fetch_published_knowledge(TEXT);
DROP FUNCTION IF EXISTS public.rpc_wbk_acquire_query_lease(UUID);
DROP FUNCTION IF EXISTS public.rpc_wbk_release_query_lease(UUID, TEXT, TEXT, TEXT);

-- ----------------------------------------------------------------------------
-- 1. PRIVATE SCHEMA (ZERO DIRECT ACCESS FOR ALL ROLES)
-- ----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS wise_bee_knowledge_internal;
REVOKE ALL ON SCHEMA wise_bee_knowledge_internal FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. INDEPENDENT SAFETY GATES & RATE-LIMIT CONFIG (SINGLETON, ALL GATES OFF)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wise_bee_knowledge_internal.knowledge_config (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  offline_knowledge_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  allow_admin BOOLEAN NOT NULL DEFAULT FALSE,
  allow_teacher BOOLEAN NOT NULL DEFAULT FALSE,
  allow_student BOOLEAN NOT NULL DEFAULT FALSE,
  admin_daily_limit INT NOT NULL DEFAULT 100 CHECK (admin_daily_limit BETWEEN 0 AND 1000),
  teacher_daily_limit INT NOT NULL DEFAULT 80 CHECK (teacher_daily_limit BETWEEN 0 AND 1000),
  student_daily_limit INT NOT NULL DEFAULT 30 CHECK (student_daily_limit BETWEEN 0 AND 200),
  max_concurrent_per_user INT NOT NULL DEFAULT 1 CHECK (max_concurrent_per_user BETWEEN 1 AND 5),
  request_lease_seconds INT NOT NULL DEFAULT 15 CHECK (request_lease_seconds BETWEEN 5 AND 60),
  daily_global_request_cap INT NOT NULL DEFAULT 500 CHECK (daily_global_request_cap >= 0),
  current_quota_date DATE NOT NULL DEFAULT (pg_catalog.now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
  daily_global_requests_used INT NOT NULL DEFAULT 0 CHECK (daily_global_requests_used >= 0),
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

INSERT INTO wise_bee_knowledge_internal.knowledge_config (
  id,
  offline_knowledge_enabled,
  allow_admin,
  allow_teacher,
  allow_student
) VALUES (
  1,
  FALSE,
  FALSE,
  FALSE,
  FALSE
) ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 3. TEACHER KNOWLEDGE SCOPES (EXPLICIT ADMIN GRANT & CLASS-PUBLISH CONTROL)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wise_bee_knowledge_internal.teacher_knowledge_scopes (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  teacher_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  subject TEXT NOT NULL CHECK (subject IN ('toan', 'tieng-viet', 'ky-nang-hoc-tap', 'huong-dan-web', 'khac')),
  can_publish_class BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  granted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  revoked_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  revoked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_wbk_teacher_class_subject UNIQUE (teacher_id, class_id, subject),
  CONSTRAINT chk_wbk_inactive_scope_no_publish CHECK (is_active = TRUE OR can_publish_class = FALSE)
);

CREATE INDEX IF NOT EXISTS idx_wbk_teacher_scopes_active
  ON wise_bee_knowledge_internal.teacher_knowledge_scopes (teacher_id, class_id, subject)
  WHERE is_active = TRUE AND revoked_at IS NULL;

-- ----------------------------------------------------------------------------
-- 4. KNOWLEDGE ENTRIES (CURATED OFFLINE KB — DEFAULT DRAFT)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wise_bee_knowledge_internal.knowledge_entries (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  knowledge_code TEXT NOT NULL UNIQUE CHECK (char_length(btrim(knowledge_code)) BETWEEN 3 AND 64),
  subject TEXT NOT NULL CHECK (subject IN ('toan', 'tieng-viet', 'ky-nang-hoc-tap', 'huong-dan-web', 'khac')),
  grade_level INT NOT NULL DEFAULT 0 CHECK (grade_level BETWEEN 0 AND 5),
  topic TEXT NOT NULL CHECK (char_length(btrim(topic)) BETWEEN 2 AND 160),
  lesson_code TEXT CHECK (lesson_code IS NULL OR char_length(btrim(lesson_code)) BETWEEN 2 AND 80),
  scope_type TEXT NOT NULL CHECK (scope_type IN ('school', 'class')),
  class_id UUID REFERENCES public.classes(id) ON DELETE CASCADE,
  target_roles TEXT[] NOT NULL DEFAULT ARRAY['student', 'teacher', 'admin']::TEXT[]
    CHECK (cardinality(target_roles) >= 1 AND target_roles <@ ARRAY['student', 'teacher', 'admin']::TEXT[]),
  intent_type TEXT NOT NULL DEFAULT 'knowledge' CHECK (intent_type IN ('greeting', 'site_guide', 'knowledge', 'formula')),
  canonical_question TEXT NOT NULL CHECK (char_length(btrim(canonical_question)) BETWEEN 2 AND 300),
  question_variants TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  keywords TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[] CHECK (cardinality(keywords) >= 1),
  answer_markdown TEXT NOT NULL CHECK (char_length(btrim(answer_markdown)) BETWEEN 5 AND 4000),
  study_hint TEXT CHECK (study_hint IS NULL OR char_length(btrim(study_hint)) <= 500),
  source_citation TEXT NOT NULL CHECK (char_length(btrim(source_citation)) BETWEEN 3 AND 300),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'review', 'published', 'archived')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  submitted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  submitted_at TIMESTAMPTZ,
  approved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  published_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ,
  archived_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT chk_wbk_scope_class CHECK (
    (scope_type = 'school' AND class_id IS NULL)
    OR (scope_type = 'class' AND class_id IS NOT NULL)
  ),
  CONSTRAINT chk_wbk_published_has_approval CHECK (
    status <> 'published'
    OR (approved_by IS NOT NULL AND approved_at IS NOT NULL AND published_by IS NOT NULL AND published_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_wbk_entries_published_lookup
  ON wise_bee_knowledge_internal.knowledge_entries (status, scope_type, subject, grade_level, class_id);

-- ----------------------------------------------------------------------------
-- 5. IMMUTABLE KNOWLEDGE REVISIONS (APPEND-ONLY AUDIT & VERSION SNAPSHOTS)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wise_bee_knowledge_internal.knowledge_revisions (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  entry_id UUID NOT NULL REFERENCES wise_bee_knowledge_internal.knowledge_entries(id) ON DELETE CASCADE,
  version INT NOT NULL CHECK (version >= 1),
  action TEXT NOT NULL CHECK (action IN (
    'CREATE_DRAFT',
    'UPDATE_DRAFT',
    'SUBMIT_REVIEW',
    'REQUEST_CHANGES',
    'APPROVE_PUBLISH',
    'ARCHIVE',
    'RESTORE_DRAFT'
  )),
  from_status TEXT CHECK (from_status IS NULL OR from_status IN ('draft', 'review', 'published', 'archived')),
  to_status TEXT NOT NULL CHECK (to_status IN ('draft', 'review', 'published', 'archived')),
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('admin', 'teacher', 'system_seed')),
  review_note TEXT CHECK (review_note IS NULL OR char_length(review_note) <= 500),
  content_snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_wbk_entry_revision_version UNIQUE (entry_id, version)
);

CREATE INDEX IF NOT EXISTS idx_wbk_revisions_entry
  ON wise_bee_knowledge_internal.knowledge_revisions (entry_id, version DESC);

CREATE OR REPLACE FUNCTION wise_bee_knowledge_internal.prevent_revision_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'wise_bee_knowledge_internal.knowledge_revisions is append-only (UPDATE/DELETE forbidden)';
END;
$$;

DROP TRIGGER IF EXISTS trg_wbk_revisions_no_update ON wise_bee_knowledge_internal.knowledge_revisions;
CREATE TRIGGER trg_wbk_revisions_no_update
  BEFORE UPDATE OR DELETE ON wise_bee_knowledge_internal.knowledge_revisions
  FOR EACH ROW EXECUTE FUNCTION wise_bee_knowledge_internal.prevent_revision_mutation();

-- ----------------------------------------------------------------------------
-- 6. RATE-LIMIT BUCKETS & CONCURRENCY LEASES (ZERO CHAT CONTENT STORED)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wise_bee_knowledge_internal.offline_quota_buckets (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  quota_date DATE NOT NULL DEFAULT (pg_catalog.now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
  daily_requests_used INT NOT NULL DEFAULT 0 CHECK (daily_requests_used >= 0),
  active_leases_count INT NOT NULL DEFAULT 0 CHECK (active_leases_count >= 0),
  last_request_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE IF NOT EXISTS wise_bee_knowledge_internal.offline_request_leases (
  lease_id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  request_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  caller_role TEXT NOT NULL CHECK (caller_role IN ('admin', 'teacher', 'student')),
  quota_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'IN_FLIGHT',
    'COMPLETED',
    'RELEASED_ON_ERROR',
    'EXPIRED_RECLAIMED'
  )),
  match_tier TEXT,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  lease_expires_at TIMESTAMPTZ NOT NULL,
  finalized_at TIMESTAMPTZ,
  CONSTRAINT uq_wbk_user_request UNIQUE (user_id, request_id)
);

CREATE INDEX IF NOT EXISTS idx_wbk_leases_user_inflight
  ON wise_bee_knowledge_internal.offline_request_leases (user_id, status, lease_expires_at);

-- ----------------------------------------------------------------------------
-- 7. ENABLE + FORCE RLS & REVOKE ALL DIRECT TABLE ACCESS FROM ALL ROLES
-- ----------------------------------------------------------------------------
ALTER TABLE wise_bee_knowledge_internal.knowledge_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE wise_bee_knowledge_internal.teacher_knowledge_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE wise_bee_knowledge_internal.knowledge_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE wise_bee_knowledge_internal.knowledge_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE wise_bee_knowledge_internal.offline_quota_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE wise_bee_knowledge_internal.offline_request_leases ENABLE ROW LEVEL SECURITY;

ALTER TABLE wise_bee_knowledge_internal.knowledge_config FORCE ROW LEVEL SECURITY;
ALTER TABLE wise_bee_knowledge_internal.teacher_knowledge_scopes FORCE ROW LEVEL SECURITY;
ALTER TABLE wise_bee_knowledge_internal.knowledge_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE wise_bee_knowledge_internal.knowledge_revisions FORCE ROW LEVEL SECURITY;
ALTER TABLE wise_bee_knowledge_internal.offline_quota_buckets FORCE ROW LEVEL SECURITY;
ALTER TABLE wise_bee_knowledge_internal.offline_request_leases FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE wise_bee_knowledge_internal.knowledge_config FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE wise_bee_knowledge_internal.teacher_knowledge_scopes FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE wise_bee_knowledge_internal.knowledge_entries FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE wise_bee_knowledge_internal.knowledge_revisions FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE wise_bee_knowledge_internal.offline_quota_buckets FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE wise_bee_knowledge_internal.offline_request_leases FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 8. INTERNAL PURE HELPER (SECURITY INVOKER): SNAPSHOT BUILDER
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION wise_bee_knowledge_internal.build_entry_snapshot(
  p_entry wise_bee_knowledge_internal.knowledge_entries
) RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'knowledgeCode', p_entry.knowledge_code,
    'subject', p_entry.subject,
    'gradeLevel', p_entry.grade_level,
    'topic', p_entry.topic,
    'lessonCode', p_entry.lesson_code,
    'scopeType', p_entry.scope_type,
    'classId', p_entry.class_id,
    'targetRoles', p_entry.target_roles,
    'intentType', p_entry.intent_type,
    'canonicalQuestion', p_entry.canonical_question,
    'questionVariants', p_entry.question_variants,
    'keywords', p_entry.keywords,
    'answerMarkdown', p_entry.answer_markdown,
    'studyHint', p_entry.study_hint,
    'sourceCitation', p_entry.source_citation,
    'status', p_entry.status,
    'version', p_entry.version
  );
$$;

REVOKE ALL ON FUNCTION wise_bee_knowledge_internal.build_entry_snapshot(wise_bee_knowledge_internal.knowledge_entries)
  FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 9. INTERNAL HELPER: LOCKED TEACHER SCOPE VERIFICATION (IN-TRANSACTION)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION wise_bee_knowledge_internal.assert_teacher_scope_in_tx(
  p_teacher_id UUID,
  p_class_id UUID,
  p_subject TEXT,
  p_require_publish BOOLEAN
) RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_class_owner UUID;
  v_scope wise_bee_knowledge_internal.teacher_knowledge_scopes%ROWTYPE;
BEGIN
  IF p_teacher_id IS NULL OR p_class_id IS NULL OR p_subject IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Lock class assignment row FOR SHARE to detect concurrent reassignment immediately
  SELECT c.teacher_id INTO v_class_owner
  FROM public.classes c
  WHERE c.id = p_class_id
  FOR SHARE;

  IF v_class_owner IS DISTINCT FROM p_teacher_id THEN
    RETURN FALSE;
  END IF;

  -- Lock teacher scope row FOR SHARE to detect concurrent permission revocation immediately
  SELECT s.* INTO v_scope
  FROM wise_bee_knowledge_internal.teacher_knowledge_scopes s
  WHERE s.teacher_id = p_teacher_id
    AND s.class_id = p_class_id
    AND s.subject = p_subject
  FOR SHARE;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF v_scope.is_active IS DISTINCT FROM TRUE OR v_scope.revoked_at IS NOT NULL THEN
    RETURN FALSE;
  END IF;

  IF p_require_publish AND v_scope.can_publish_class IS DISTINCT FROM TRUE THEN
    RETURN FALSE;
  END IF;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION wise_bee_knowledge_internal.assert_teacher_scope_in_tx(UUID, UUID, TEXT, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 10. SERVER-ONLY RPC: ADMIN SET SAFETY GATES & LIMITS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_wbk_admin_set_config(
  p_actor_id UUID,
  p_offline_knowledge_enabled BOOLEAN DEFAULT NULL,
  p_allow_admin BOOLEAN DEFAULT NULL,
  p_allow_teacher BOOLEAN DEFAULT NULL,
  p_allow_student BOOLEAN DEFAULT NULL,
  p_admin_daily_limit INT DEFAULT NULL,
  p_teacher_daily_limit INT DEFAULT NULL,
  p_student_daily_limit INT DEFAULT NULL,
  p_max_concurrent_per_user INT DEFAULT NULL,
  p_request_lease_seconds INT DEFAULT NULL,
  p_daily_global_request_cap INT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_profile RECORD;
  v_cfg wise_bee_knowledge_internal.knowledge_config%ROWTYPE;
BEGIN
  IF p_actor_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'AUTH_REQUIRED');
  END IF;

  SELECT p.role, COALESCE(p.is_disabled, false) AS is_disabled
  INTO v_profile
  FROM public.profiles p
  WHERE p.id = p_actor_id;

  IF NOT FOUND OR v_profile.is_disabled THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ACCOUNT_DISABLED');
  END IF;

  IF v_profile.role IS DISTINCT FROM 'admin' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ADMIN_REQUIRED');
  END IF;

  SELECT * INTO v_cfg
  FROM wise_bee_knowledge_internal.knowledge_config
  WHERE id = 1
  FOR UPDATE;

  UPDATE wise_bee_knowledge_internal.knowledge_config
  SET offline_knowledge_enabled = COALESCE(p_offline_knowledge_enabled, offline_knowledge_enabled),
      allow_admin = COALESCE(p_allow_admin, allow_admin),
      allow_teacher = COALESCE(p_allow_teacher, allow_teacher),
      allow_student = COALESCE(p_allow_student, allow_student),
      admin_daily_limit = COALESCE(p_admin_daily_limit, admin_daily_limit),
      teacher_daily_limit = COALESCE(p_teacher_daily_limit, teacher_daily_limit),
      student_daily_limit = COALESCE(p_student_daily_limit, student_daily_limit),
      max_concurrent_per_user = COALESCE(p_max_concurrent_per_user, max_concurrent_per_user),
      request_lease_seconds = COALESCE(p_request_lease_seconds, request_lease_seconds),
      daily_global_request_cap = COALESCE(p_daily_global_request_cap, daily_global_request_cap),
      updated_by = p_actor_id,
      updated_at = pg_catalog.now()
  WHERE id = 1
  RETURNING * INTO v_cfg;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'config', pg_catalog.jsonb_build_object(
      'offlineKnowledgeEnabled', v_cfg.offline_knowledge_enabled,
      'allowAdmin', v_cfg.allow_admin,
      'allowTeacher', v_cfg.allow_teacher,
      'allowStudent', v_cfg.allow_student,
      'adminDailyLimit', v_cfg.admin_daily_limit,
      'teacherDailyLimit', v_cfg.teacher_daily_limit,
      'studentDailyLimit', v_cfg.student_daily_limit,
      'maxConcurrentPerUser', v_cfg.max_concurrent_per_user,
      'requestLeaseSeconds', v_cfg.request_lease_seconds,
      'dailyGlobalRequestCap', v_cfg.daily_global_request_cap
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wbk_admin_set_config(UUID, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, INT, INT, INT, INT, INT, INT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_wbk_admin_set_config(UUID, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, INT, INT, INT, INT, INT, INT)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 11. SERVER-ONLY RPC: ADMIN GRANT / REVOKE TEACHER SCOPE
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_wbk_admin_set_teacher_scope(
  p_actor_id UUID,
  p_teacher_id UUID,
  p_class_id UUID,
  p_subject TEXT,
  p_is_active BOOLEAN,
  p_can_publish_class BOOLEAN DEFAULT FALSE
) RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_caller RECORD;
  v_target RECORD;
  v_class_owner UUID;
  v_effective_publish BOOLEAN;
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_scope_id UUID;
BEGIN
  IF p_actor_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'AUTH_REQUIRED');
  END IF;

  SELECT p.role, COALESCE(p.is_disabled, false) AS is_disabled
  INTO v_caller
  FROM public.profiles p
  WHERE p.id = p_actor_id;

  IF NOT FOUND OR v_caller.is_disabled OR v_caller.role IS DISTINCT FROM 'admin' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ADMIN_REQUIRED');
  END IF;

  IF p_subject IS NULL OR p_subject NOT IN ('toan', 'tieng-viet', 'ky-nang-hoc-tap', 'huong-dan-web', 'khac') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'INVALID_SUBJECT');
  END IF;

  SELECT p.role, COALESCE(p.is_disabled, false) AS is_disabled
  INTO v_target
  FROM public.profiles p
  WHERE p.id = p_teacher_id;

  IF NOT FOUND OR v_target.role IS DISTINCT FROM 'teacher' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'TARGET_NOT_TEACHER');
  END IF;

  SELECT c.teacher_id INTO v_class_owner
  FROM public.classes c
  WHERE c.id = p_class_id
  FOR SHARE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'CLASS_NOT_FOUND');
  END IF;

  IF COALESCE(p_is_active, false) = TRUE AND v_class_owner IS DISTINCT FROM p_teacher_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'TEACHER_NOT_ASSIGNED_TO_CLASS');
  END IF;

  v_effective_publish := CASE WHEN COALESCE(p_is_active, false) = TRUE THEN COALESCE(p_can_publish_class, false) ELSE FALSE END;

  INSERT INTO wise_bee_knowledge_internal.teacher_knowledge_scopes (
    teacher_id,
    class_id,
    subject,
    can_publish_class,
    is_active,
    granted_by,
    granted_at,
    revoked_by,
    revoked_at,
    updated_at
  ) VALUES (
    p_teacher_id,
    p_class_id,
    p_subject,
    v_effective_publish,
    COALESCE(p_is_active, false),
    p_actor_id,
    v_now,
    CASE WHEN COALESCE(p_is_active, false) = FALSE THEN p_actor_id ELSE NULL END,
    CASE WHEN COALESCE(p_is_active, false) = FALSE THEN v_now ELSE NULL END,
    v_now
  )
  ON CONFLICT (teacher_id, class_id, subject) DO UPDATE
  SET can_publish_class = EXCLUDED.can_publish_class,
      is_active = EXCLUDED.is_active,
      granted_by = CASE WHEN EXCLUDED.is_active = TRUE THEN p_actor_id ELSE teacher_knowledge_scopes.granted_by END,
      granted_at = CASE WHEN EXCLUDED.is_active = TRUE THEN v_now ELSE teacher_knowledge_scopes.granted_at END,
      revoked_by = CASE WHEN EXCLUDED.is_active = FALSE THEN p_actor_id ELSE NULL END,
      revoked_at = CASE WHEN EXCLUDED.is_active = FALSE THEN v_now ELSE NULL END,
      updated_at = v_now
  RETURNING id INTO v_scope_id;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'scopeId', v_scope_id,
    'teacherId', p_teacher_id,
    'classId', p_class_id,
    'subject', p_subject,
    'isActive', COALESCE(p_is_active, false),
    'canPublishClass', v_effective_publish
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wbk_admin_set_teacher_scope(UUID, UUID, UUID, TEXT, BOOLEAN, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_wbk_admin_set_teacher_scope(UUID, UUID, UUID, TEXT, BOOLEAN, BOOLEAN)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 12. SERVER-ONLY RPC: CREATE / UPDATE DRAFT
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_wbk_upsert_draft(
  p_actor_id UUID,
  p_entry_id UUID DEFAULT NULL,
  p_expected_version INT DEFAULT NULL,
  p_knowledge_code TEXT DEFAULT NULL,
  p_subject TEXT DEFAULT NULL,
  p_grade_level INT DEFAULT 0,
  p_topic TEXT DEFAULT NULL,
  p_lesson_code TEXT DEFAULT NULL,
  p_scope_type TEXT DEFAULT 'school',
  p_class_id UUID DEFAULT NULL,
  p_target_roles TEXT[] DEFAULT ARRAY['student', 'teacher', 'admin']::TEXT[],
  p_intent_type TEXT DEFAULT 'knowledge',
  p_canonical_question TEXT DEFAULT NULL,
  p_question_variants TEXT[] DEFAULT ARRAY[]::TEXT[],
  p_keywords TEXT[] DEFAULT ARRAY[]::TEXT[],
  p_answer_markdown TEXT DEFAULT NULL,
  p_study_hint TEXT DEFAULT NULL,
  p_source_citation TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_caller RECORD;
  v_existing wise_bee_knowledge_internal.knowledge_entries%ROWTYPE;
  v_saved wise_bee_knowledge_internal.knowledge_entries%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_eff_scope TEXT;
  v_eff_class UUID;
  v_eff_subject TEXT;
BEGIN
  IF p_actor_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'AUTH_REQUIRED');
  END IF;

  SELECT p.role, COALESCE(p.is_disabled, false) AS is_disabled
  INTO v_caller
  FROM public.profiles p
  WHERE p.id = p_actor_id;

  IF NOT FOUND OR v_caller.is_disabled THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ACCOUNT_DISABLED');
  END IF;

  IF v_caller.role NOT IN ('admin', 'teacher') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'FORBIDDEN');
  END IF;

  -- Branch A: CREATE NEW DRAFT
  IF p_entry_id IS NULL THEN
    IF v_caller.role = 'teacher' THEN
      IF p_scope_type IS DISTINCT FROM 'class' OR p_class_id IS NULL THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'TEACHER_SCHOOL_SCOPE_FORBIDDEN');
      END IF;
      IF NOT wise_bee_knowledge_internal.assert_teacher_scope_in_tx(p_actor_id, p_class_id, p_subject, FALSE) THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'TEACHER_SCOPE_FORBIDDEN');
      END IF;
    END IF;

    INSERT INTO wise_bee_knowledge_internal.knowledge_entries (
      knowledge_code,
      subject,
      grade_level,
      topic,
      lesson_code,
      scope_type,
      class_id,
      target_roles,
      intent_type,
      canonical_question,
      question_variants,
      keywords,
      answer_markdown,
      study_hint,
      source_citation,
      status,
      version,
      created_by,
      updated_by,
      created_at,
      updated_at
    ) VALUES (
      btrim(p_knowledge_code),
      p_subject,
      COALESCE(p_grade_level, 0),
      btrim(p_topic),
      NULLIF(btrim(COALESCE(p_lesson_code, '')), ''),
      p_scope_type,
      CASE WHEN p_scope_type = 'class' THEN p_class_id ELSE NULL END,
      COALESCE(p_target_roles, ARRAY['student', 'teacher', 'admin']::TEXT[]),
      COALESCE(p_intent_type, 'knowledge'),
      btrim(p_canonical_question),
      COALESCE(p_question_variants, ARRAY[]::TEXT[]),
      COALESCE(p_keywords, ARRAY[]::TEXT[]),
      btrim(p_answer_markdown),
      NULLIF(btrim(COALESCE(p_study_hint, '')), ''),
      btrim(p_source_citation),
      'draft',
      1,
      p_actor_id,
      p_actor_id,
      v_now,
      v_now
    )
    RETURNING * INTO v_saved;

    INSERT INTO wise_bee_knowledge_internal.knowledge_revisions (
      entry_id,
      version,
      action,
      from_status,
      to_status,
      actor_id,
      actor_role,
      review_note,
      content_snapshot,
      created_at
    ) VALUES (
      v_saved.id,
      v_saved.version,
      'CREATE_DRAFT',
      NULL,
      'draft',
      p_actor_id,
      v_caller.role,
      NULL,
      wise_bee_knowledge_internal.build_entry_snapshot(v_saved),
      v_now
    );

    RETURN pg_catalog.jsonb_build_object(
      'ok', true,
      'entryId', v_saved.id,
      'knowledgeCode', v_saved.knowledge_code,
      'status', v_saved.status,
      'version', v_saved.version
    );
  END IF;

  -- Branch B: UPDATE EXISTING DRAFT (REQUIRES p_expected_version & ROW LOCK)
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'EXPECTED_VERSION_REQUIRED');
  END IF;

  SELECT * INTO v_existing
  FROM wise_bee_knowledge_internal.knowledge_entries e
  WHERE e.id = p_entry_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ENTRY_NOT_FOUND');
  END IF;

  IF v_existing.status <> 'draft' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ONLY_DRAFT_EDITABLE');
  END IF;

  IF v_existing.version <> p_expected_version THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'errorCode', 'VERSION_CONFLICT',
      'currentVersion', v_existing.version
    );
  END IF;

  v_eff_scope := COALESCE(p_scope_type, v_existing.scope_type);
  v_eff_class := CASE WHEN v_eff_scope = 'class' THEN COALESCE(p_class_id, v_existing.class_id) ELSE NULL END;
  v_eff_subject := COALESCE(p_subject, v_existing.subject);

  IF v_caller.role = 'teacher' THEN
    IF v_existing.scope_type <> 'class' OR v_eff_scope <> 'class' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'TEACHER_SCHOOL_SCOPE_FORBIDDEN');
    END IF;
    IF NOT wise_bee_knowledge_internal.assert_teacher_scope_in_tx(p_actor_id, v_existing.class_id, v_existing.subject, FALSE) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'TEACHER_SCOPE_FORBIDDEN');
    END IF;
    IF NOT wise_bee_knowledge_internal.assert_teacher_scope_in_tx(p_actor_id, v_eff_class, v_eff_subject, FALSE) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'TEACHER_SCOPE_FORBIDDEN');
    END IF;
  END IF;

  UPDATE wise_bee_knowledge_internal.knowledge_entries
  SET subject = v_eff_subject,
      grade_level = COALESCE(p_grade_level, grade_level),
      topic = COALESCE(NULLIF(btrim(p_topic), ''), topic),
      lesson_code = CASE WHEN p_lesson_code IS NULL THEN lesson_code ELSE NULLIF(btrim(p_lesson_code), '') END,
      scope_type = v_eff_scope,
      class_id = v_eff_class,
      target_roles = COALESCE(p_target_roles, target_roles),
      intent_type = COALESCE(p_intent_type, intent_type),
      canonical_question = COALESCE(NULLIF(btrim(p_canonical_question), ''), canonical_question),
      question_variants = COALESCE(p_question_variants, question_variants),
      keywords = COALESCE(p_keywords, keywords),
      answer_markdown = COALESCE(NULLIF(btrim(p_answer_markdown), ''), answer_markdown),
      study_hint = CASE WHEN p_study_hint IS NULL THEN study_hint ELSE NULLIF(btrim(p_study_hint), '') END,
      source_citation = COALESCE(NULLIF(btrim(p_source_citation), ''), source_citation),
      version = version + 1,
      updated_by = p_actor_id,
      updated_at = v_now
  WHERE id = v_existing.id
  RETURNING * INTO v_saved;

  INSERT INTO wise_bee_knowledge_internal.knowledge_revisions (
    entry_id,
    version,
    action,
    from_status,
    to_status,
    actor_id,
    actor_role,
    review_note,
    content_snapshot,
    created_at
  ) VALUES (
    v_saved.id,
    v_saved.version,
    'UPDATE_DRAFT',
    'draft',
    'draft',
    p_actor_id,
    v_caller.role,
    NULL,
    wise_bee_knowledge_internal.build_entry_snapshot(v_saved),
    v_now
  );

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'entryId', v_saved.id,
    'knowledgeCode', v_saved.knowledge_code,
    'status', v_saved.status,
    'version', v_saved.version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wbk_upsert_draft(UUID, UUID, INT, TEXT, TEXT, INT, TEXT, TEXT, TEXT, UUID, TEXT[], TEXT, TEXT, TEXT[], TEXT[], TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_wbk_upsert_draft(UUID, UUID, INT, TEXT, TEXT, INT, TEXT, TEXT, TEXT, UUID, TEXT[], TEXT, TEXT, TEXT[], TEXT[], TEXT, TEXT, TEXT)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 13. SERVER-ONLY RPC: STRICT WORKFLOW TRANSITION
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_wbk_transition_status(
  p_actor_id UUID,
  p_entry_id UUID,
  p_expected_version INT,
  p_target_status TEXT,
  p_review_note TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_caller RECORD;
  v_entry wise_bee_knowledge_internal.knowledge_entries%ROWTYPE;
  v_saved wise_bee_knowledge_internal.knowledge_entries%ROWTYPE;
  v_action TEXT;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF p_actor_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'AUTH_REQUIRED');
  END IF;

  SELECT p.role, COALESCE(p.is_disabled, false) AS is_disabled
  INTO v_caller
  FROM public.profiles p
  WHERE p.id = p_actor_id;

  IF NOT FOUND OR v_caller.is_disabled THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ACCOUNT_DISABLED');
  END IF;

  IF v_caller.role NOT IN ('admin', 'teacher') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'FORBIDDEN');
  END IF;

  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'EXPECTED_VERSION_REQUIRED');
  END IF;

  IF p_target_status IS NULL OR p_target_status NOT IN ('draft', 'review', 'published', 'archived') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'INVALID_TARGET_STATUS');
  END IF;

  SELECT * INTO v_entry
  FROM wise_bee_knowledge_internal.knowledge_entries e
  WHERE e.id = p_entry_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ENTRY_NOT_FOUND');
  END IF;

  IF v_entry.version <> p_expected_version THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'errorCode', 'VERSION_CONFLICT',
      'currentVersion', v_entry.version
    );
  END IF;

  IF v_entry.status = 'draft' AND p_target_status = 'review' THEN
    v_action := 'SUBMIT_REVIEW';
  ELSIF v_entry.status = 'review' AND p_target_status = 'draft' THEN
    v_action := 'REQUEST_CHANGES';
  ELSIF v_entry.status = 'review' AND p_target_status = 'published' THEN
    v_action := 'APPROVE_PUBLISH';
  ELSIF v_entry.status = 'published' AND p_target_status = 'archived' THEN
    v_action := 'ARCHIVE';
  ELSIF v_entry.status = 'archived' AND p_target_status = 'draft' THEN
    v_action := 'RESTORE_DRAFT';
  ELSE
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'errorCode', 'INVALID_STATUS_TRANSITION',
      'fromStatus', v_entry.status,
      'toStatus', p_target_status
    );
  END IF;

  IF v_caller.role = 'teacher' THEN
    IF v_entry.scope_type <> 'class' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'TEACHER_SCHOOL_SCOPE_FORBIDDEN');
    END IF;

    IF v_action = 'RESTORE_DRAFT' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ADMIN_REQUIRED');
    END IF;

    IF v_action IN ('SUBMIT_REVIEW', 'REQUEST_CHANGES') THEN
      IF NOT wise_bee_knowledge_internal.assert_teacher_scope_in_tx(p_actor_id, v_entry.class_id, v_entry.subject, FALSE) THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'TEACHER_SCOPE_FORBIDDEN');
      END IF;
    ELSIF v_action IN ('APPROVE_PUBLISH', 'ARCHIVE') THEN
      IF NOT wise_bee_knowledge_internal.assert_teacher_scope_in_tx(p_actor_id, v_entry.class_id, v_entry.subject, TRUE) THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'TEACHER_PUBLISH_FORBIDDEN');
      END IF;
    END IF;
  END IF;

  UPDATE wise_bee_knowledge_internal.knowledge_entries
  SET status = p_target_status,
      version = version + 1,
      updated_by = p_actor_id,
      updated_at = v_now,
      submitted_by = CASE WHEN v_action = 'SUBMIT_REVIEW' THEN p_actor_id ELSE submitted_by END,
      submitted_at = CASE WHEN v_action = 'SUBMIT_REVIEW' THEN v_now ELSE submitted_at END,
      approved_by = CASE WHEN v_action = 'APPROVE_PUBLISH' THEN p_actor_id ELSE approved_by END,
      approved_at = CASE WHEN v_action = 'APPROVE_PUBLISH' THEN v_now ELSE approved_at END,
      published_by = CASE WHEN v_action = 'APPROVE_PUBLISH' THEN p_actor_id ELSE published_by END,
      published_at = CASE WHEN v_action = 'APPROVE_PUBLISH' THEN v_now ELSE published_at END,
      archived_by = CASE WHEN v_action = 'ARCHIVE' THEN p_actor_id ELSE archived_by END,
      archived_at = CASE WHEN v_action = 'ARCHIVE' THEN v_now ELSE archived_at END
  WHERE id = v_entry.id
  RETURNING * INTO v_saved;

  INSERT INTO wise_bee_knowledge_internal.knowledge_revisions (
    entry_id,
    version,
    action,
    from_status,
    to_status,
    actor_id,
    actor_role,
    review_note,
    content_snapshot,
    created_at
  ) VALUES (
    v_saved.id,
    v_saved.version,
    v_action,
    v_entry.status,
    v_saved.status,
    p_actor_id,
    v_caller.role,
    NULLIF(btrim(COALESCE(p_review_note, '')), ''),
    wise_bee_knowledge_internal.build_entry_snapshot(v_saved),
    v_now
  );

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'entryId', v_saved.id,
    'action', v_action,
    'fromStatus', v_entry.status,
    'toStatus', v_saved.status,
    'version', v_saved.version,
    'approvedBy', v_saved.approved_by,
    'publishedBy', v_saved.published_by
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wbk_transition_status(UUID, UUID, INT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_wbk_transition_status(UUID, UUID, INT, TEXT, TEXT)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 14. SERVER-ONLY RPC: LIST MANAGEABLE ENTRIES (ADMIN ALL / TEACHER ACTIVE SCOPE)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_wbk_list_manageable_entries(
  p_actor_id UUID,
  p_status TEXT DEFAULT NULL,
  p_subject TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_caller RECORD;
  v_rows JSONB;
BEGIN
  IF p_actor_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'AUTH_REQUIRED', 'entries', '[]'::jsonb);
  END IF;

  SELECT p.role, COALESCE(p.is_disabled, false) AS is_disabled
  INTO v_caller
  FROM public.profiles p
  WHERE p.id = p_actor_id;

  IF NOT FOUND OR v_caller.is_disabled THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ACCOUNT_DISABLED', 'entries', '[]'::jsonb);
  END IF;

  IF v_caller.role = 'admin' THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', e.id,
      'knowledgeCode', e.knowledge_code,
      'subject', e.subject,
      'gradeLevel', e.grade_level,
      'topic', e.topic,
      'lessonCode', e.lesson_code,
      'scopeType', e.scope_type,
      'classId', e.class_id,
      'targetRoles', e.target_roles,
      'intentType', e.intent_type,
      'canonicalQuestion', e.canonical_question,
      'questionVariants', e.question_variants,
      'keywords', e.keywords,
      'answerMarkdown', e.answer_markdown,
      'studyHint', e.study_hint,
      'sourceCitation', e.source_citation,
      'status', e.status,
      'version', e.version,
      'approvedBy', e.approved_by,
      'publishedBy', e.published_by,
      'updatedAt', e.updated_at
    ) ORDER BY e.knowledge_code), '[]'::jsonb)
    INTO v_rows
    FROM wise_bee_knowledge_internal.knowledge_entries e
    WHERE (p_status IS NULL OR e.status = p_status)
      AND (p_subject IS NULL OR e.subject = p_subject);

    RETURN pg_catalog.jsonb_build_object('ok', true, 'role', 'admin', 'entries', v_rows);
  END IF;

  IF v_caller.role = 'teacher' THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', e.id,
      'knowledgeCode', e.knowledge_code,
      'subject', e.subject,
      'gradeLevel', e.grade_level,
      'topic', e.topic,
      'lessonCode', e.lesson_code,
      'scopeType', e.scope_type,
      'classId', e.class_id,
      'targetRoles', e.target_roles,
      'intentType', e.intent_type,
      'canonicalQuestion', e.canonical_question,
      'questionVariants', e.question_variants,
      'keywords', e.keywords,
      'answerMarkdown', e.answer_markdown,
      'studyHint', e.study_hint,
      'sourceCitation', e.source_citation,
      'status', e.status,
      'version', e.version,
      'canPublishClass', s.can_publish_class,
      'updatedAt', e.updated_at
    ) ORDER BY e.knowledge_code), '[]'::jsonb)
    INTO v_rows
    FROM wise_bee_knowledge_internal.knowledge_entries e
    JOIN public.classes c ON c.id = e.class_id AND c.teacher_id = p_actor_id
    JOIN wise_bee_knowledge_internal.teacher_knowledge_scopes s
      ON s.teacher_id = p_actor_id
     AND s.class_id = e.class_id
     AND s.subject = e.subject
     AND s.is_active = TRUE
     AND s.revoked_at IS NULL
    WHERE e.scope_type = 'class'
      AND (p_status IS NULL OR e.status = p_status)
      AND (p_subject IS NULL OR e.subject = p_subject);

    RETURN pg_catalog.jsonb_build_object('ok', true, 'role', 'teacher', 'entries', v_rows);
  END IF;

  RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'FORBIDDEN', 'entries', '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wbk_list_manageable_entries(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_wbk_list_manageable_entries(UUID, TEXT, TEXT)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 15. SERVER-ONLY RPC: GET ENTRY REVISIONS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_wbk_get_entry_revisions(
  p_actor_id UUID,
  p_entry_id UUID
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_caller RECORD;
  v_entry wise_bee_knowledge_internal.knowledge_entries%ROWTYPE;
  v_allowed BOOLEAN := FALSE;
  v_revs JSONB;
BEGIN
  IF p_actor_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'AUTH_REQUIRED', 'revisions', '[]'::jsonb);
  END IF;

  SELECT p.role, COALESCE(p.is_disabled, false) AS is_disabled
  INTO v_caller
  FROM public.profiles p
  WHERE p.id = p_actor_id;

  IF NOT FOUND OR v_caller.is_disabled THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ACCOUNT_DISABLED', 'revisions', '[]'::jsonb);
  END IF;

  IF v_caller.role NOT IN ('admin', 'teacher') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'FORBIDDEN', 'revisions', '[]'::jsonb);
  END IF;

  SELECT * INTO v_entry
  FROM wise_bee_knowledge_internal.knowledge_entries e
  WHERE e.id = p_entry_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ENTRY_NOT_FOUND', 'revisions', '[]'::jsonb);
  END IF;

  IF v_caller.role = 'admin' THEN
    v_allowed := TRUE;
  ELSIF v_caller.role = 'teacher' AND v_entry.scope_type = 'class' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.classes c
      JOIN wise_bee_knowledge_internal.teacher_knowledge_scopes s
        ON s.class_id = c.id
       AND s.teacher_id = p_actor_id
       AND s.subject = v_entry.subject
       AND s.is_active = TRUE
       AND s.revoked_at IS NULL
      WHERE c.id = v_entry.class_id
        AND c.teacher_id = p_actor_id
    ) INTO v_allowed;
  END IF;

  IF NOT v_allowed THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'FORBIDDEN', 'revisions', '[]'::jsonb);
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'version', r.version,
    'action', r.action,
    'fromStatus', r.from_status,
    'toStatus', r.to_status,
    'actorId', r.actor_id,
    'actorRole', r.actor_role,
    'reviewNote', r.review_note,
    'createdAt', r.created_at
  ) ORDER BY r.version ASC), '[]'::jsonb)
  INTO v_revs
  FROM wise_bee_knowledge_internal.knowledge_revisions r
  WHERE r.entry_id = v_entry.id;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'entryId', v_entry.id, 'revisions', v_revs);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wbk_get_entry_revisions(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_wbk_get_entry_revisions(UUID, UUID)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 16. SERVER-ONLY RPC: FETCH PUBLISHED KNOWLEDGE (DB-DERIVED SCOPE & GATES)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_wbk_fetch_published_knowledge(
  p_actor_id UUID,
  p_subject TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_profile RECORD;
  v_cfg wise_bee_knowledge_internal.knowledge_config%ROWTYPE;
  v_student_class_id UUID;
  v_rows JSONB;
BEGIN
  IF p_actor_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'AUTH_REQUIRED', 'entries', '[]'::jsonb);
  END IF;

  SELECT p.role, p.grade_level, COALESCE(p.is_disabled, false) AS is_disabled
  INTO v_profile
  FROM public.profiles p
  WHERE p.id = p_actor_id;

  IF NOT FOUND OR v_profile.is_disabled THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ACCOUNT_DISABLED', 'entries', '[]'::jsonb);
  END IF;

  IF v_profile.role NOT IN ('admin', 'teacher', 'student') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'FORBIDDEN', 'entries', '[]'::jsonb);
  END IF;

  SELECT * INTO v_cfg
  FROM wise_bee_knowledge_internal.knowledge_config
  WHERE id = 1;

  IF NOT FOUND OR v_cfg.offline_knowledge_enabled IS DISTINCT FROM TRUE THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'OFFLINE_FEATURE_DISABLED', 'entries', '[]'::jsonb);
  END IF;

  IF (v_profile.role = 'admin' AND v_cfg.allow_admin IS DISTINCT FROM TRUE)
     OR (v_profile.role = 'teacher' AND v_cfg.allow_teacher IS DISTINCT FROM TRUE)
     OR (v_profile.role = 'student' AND v_cfg.allow_student IS DISTINCT FROM TRUE) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ROLE_NOT_ALLOWED', 'entries', '[]'::jsonb);
  END IF;

  IF v_profile.role = 'student' THEN
    SELECT cm.class_id INTO v_student_class_id
    FROM public.class_members cm
    WHERE cm.student_id = p_actor_id
      AND cm.is_active = TRUE
    LIMIT 1;

    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'knowledgeCode', e.knowledge_code,
      'subject', e.subject,
      'gradeLevel', e.grade_level,
      'topic', e.topic,
      'lessonCode', e.lesson_code,
      'scopeType', e.scope_type,
      'classId', e.class_id,
      'targetRoles', e.target_roles,
      'intentType', e.intent_type,
      'canonicalQuestion', e.canonical_question,
      'questionVariants', e.question_variants,
      'keywords', e.keywords,
      'answerMarkdown', e.answer_markdown,
      'studyHint', e.study_hint,
      'sourceCitation', e.source_citation,
      'status', e.status
    ) ORDER BY e.knowledge_code), '[]'::jsonb)
    INTO v_rows
    FROM wise_bee_knowledge_internal.knowledge_entries e
    WHERE e.status = 'published'
      AND 'student' = ANY(e.target_roles)
      AND (p_subject IS NULL OR e.subject = p_subject)
      AND (e.grade_level = 0 OR (v_profile.grade_level IS NOT NULL AND e.grade_level = v_profile.grade_level))
      AND (
        e.scope_type = 'school'
        OR (e.scope_type = 'class' AND v_student_class_id IS NOT NULL AND e.class_id = v_student_class_id)
      );
  ELSIF v_profile.role = 'teacher' THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'knowledgeCode', e.knowledge_code,
      'subject', e.subject,
      'gradeLevel', e.grade_level,
      'topic', e.topic,
      'lessonCode', e.lesson_code,
      'scopeType', e.scope_type,
      'classId', e.class_id,
      'targetRoles', e.target_roles,
      'intentType', e.intent_type,
      'canonicalQuestion', e.canonical_question,
      'questionVariants', e.question_variants,
      'keywords', e.keywords,
      'answerMarkdown', e.answer_markdown,
      'studyHint', e.study_hint,
      'sourceCitation', e.source_citation,
      'status', e.status
    ) ORDER BY e.knowledge_code), '[]'::jsonb)
    INTO v_rows
    FROM wise_bee_knowledge_internal.knowledge_entries e
    WHERE e.status = 'published'
      AND 'teacher' = ANY(e.target_roles)
      AND (p_subject IS NULL OR e.subject = p_subject)
      AND (
        e.scope_type = 'school'
        OR (e.scope_type = 'class' AND EXISTS (
          SELECT 1 FROM public.classes c WHERE c.id = e.class_id AND c.teacher_id = p_actor_id
        ))
      );
  ELSE
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'knowledgeCode', e.knowledge_code,
      'subject', e.subject,
      'gradeLevel', e.grade_level,
      'topic', e.topic,
      'lessonCode', e.lesson_code,
      'scopeType', e.scope_type,
      'classId', e.class_id,
      'targetRoles', e.target_roles,
      'intentType', e.intent_type,
      'canonicalQuestion', e.canonical_question,
      'questionVariants', e.question_variants,
      'keywords', e.keywords,
      'answerMarkdown', e.answer_markdown,
      'studyHint', e.study_hint,
      'sourceCitation', e.source_citation,
      'status', e.status
    ) ORDER BY e.knowledge_code), '[]'::jsonb)
    INTO v_rows
    FROM wise_bee_knowledge_internal.knowledge_entries e
    WHERE e.status = 'published'
      AND 'admin' = ANY(e.target_roles)
      AND (p_subject IS NULL OR e.subject = p_subject);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'callerRole', v_profile.role,
    'callerGradeLevel', v_profile.grade_level,
    'callerClassId', v_student_class_id,
    'entries', v_rows
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wbk_fetch_published_knowledge(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_wbk_fetch_published_knowledge(UUID, TEXT)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 17. SERVER-ONLY RPC: ATOMIC RATE-LIMIT & CONCURRENCY LEASE ACQUIRE
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_wbk_acquire_query_lease(
  p_actor_id UUID,
  p_request_id UUID
) RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_today_vn DATE := (v_now AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  v_profile RECORD;
  v_cfg wise_bee_knowledge_internal.knowledge_config%ROWTYPE;
  v_bucket wise_bee_knowledge_internal.offline_quota_buckets%ROWTYPE;
  v_existing wise_bee_knowledge_internal.offline_request_leases%ROWTYPE;
  v_reclaimed INT := 0;
  v_user_daily_limit INT;
  v_lease_id UUID;
  v_lease_expires TIMESTAMPTZ;
BEGIN
  IF p_actor_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'AUTH_REQUIRED');
  END IF;

  IF p_request_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'INVALID_REQUEST_ID');
  END IF;

  SELECT p.role, p.grade_level, COALESCE(p.is_disabled, false) AS is_disabled
  INTO v_profile
  FROM public.profiles p
  WHERE p.id = p_actor_id;

  IF NOT FOUND OR v_profile.is_disabled THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ACCOUNT_DISABLED');
  END IF;

  IF v_profile.role NOT IN ('admin', 'teacher', 'student') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'FORBIDDEN');
  END IF;

  SELECT * INTO v_cfg
  FROM wise_bee_knowledge_internal.knowledge_config
  WHERE id = 1
  FOR UPDATE;

  IF NOT FOUND OR v_cfg.offline_knowledge_enabled IS DISTINCT FROM TRUE THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'OFFLINE_FEATURE_DISABLED');
  END IF;

  IF (v_profile.role = 'admin' AND v_cfg.allow_admin IS DISTINCT FROM TRUE)
     OR (v_profile.role = 'teacher' AND v_cfg.allow_teacher IS DISTINCT FROM TRUE)
     OR (v_profile.role = 'student' AND v_cfg.allow_student IS DISTINCT FROM TRUE) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'ROLE_NOT_ALLOWED');
  END IF;

  IF v_cfg.current_quota_date <> v_today_vn THEN
    UPDATE wise_bee_knowledge_internal.knowledge_config
    SET current_quota_date = v_today_vn,
        daily_global_requests_used = 0,
        updated_at = v_now
    WHERE id = 1
    RETURNING * INTO v_cfg;
  END IF;

  INSERT INTO wise_bee_knowledge_internal.offline_quota_buckets (user_id, quota_date, daily_requests_used, active_leases_count, updated_at)
  VALUES (p_actor_id, v_today_vn, 0, 0, v_now)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_bucket
  FROM wise_bee_knowledge_internal.offline_quota_buckets b
  WHERE b.user_id = p_actor_id
  FOR UPDATE;

  IF v_bucket.quota_date <> v_today_vn THEN
    UPDATE wise_bee_knowledge_internal.offline_quota_buckets
    SET quota_date = v_today_vn,
        daily_requests_used = 0,
        updated_at = v_now
    WHERE user_id = p_actor_id
    RETURNING * INTO v_bucket;
  END IF;

  SELECT * INTO v_existing
  FROM wise_bee_knowledge_internal.offline_request_leases l
  WHERE l.user_id = p_actor_id AND l.request_id = p_request_id
  FOR UPDATE;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'errorCode', 'DUPLICATE_REQUEST_ID',
      'existingLeaseId', v_existing.lease_id,
      'existingStatus', v_existing.status
    );
  END IF;

  WITH expired AS (
    UPDATE wise_bee_knowledge_internal.offline_request_leases l
    SET status = 'EXPIRED_RECLAIMED',
        error_code = COALESCE(l.error_code, 'LEASE_TIMEOUT_RECLAIMED'),
        finalized_at = v_now
    WHERE l.user_id = p_actor_id
      AND l.status = 'IN_FLIGHT'
      AND l.lease_expires_at <= v_now
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_reclaimed FROM expired;

  IF v_reclaimed > 0 THEN
    UPDATE wise_bee_knowledge_internal.offline_quota_buckets
    SET active_leases_count = GREATEST(0, active_leases_count - v_reclaimed),
        updated_at = v_now
    WHERE user_id = p_actor_id
    RETURNING * INTO v_bucket;
  END IF;

  IF v_bucket.active_leases_count >= v_cfg.max_concurrent_per_user THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'errorCode', 'CONCURRENCY_LIMIT_EXCEEDED',
      'activeLeases', v_bucket.active_leases_count,
      'maxConcurrent', v_cfg.max_concurrent_per_user
    );
  END IF;

  v_user_daily_limit := CASE v_profile.role
    WHEN 'admin' THEN v_cfg.admin_daily_limit
    WHEN 'teacher' THEN v_cfg.teacher_daily_limit
    ELSE v_cfg.student_daily_limit
  END;

  IF v_bucket.daily_requests_used >= v_user_daily_limit THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'errorCode', 'DAILY_LIMIT_EXCEEDED',
      'dailyUsed', v_bucket.daily_requests_used,
      'dailyLimit', v_user_daily_limit
    );
  END IF;

  IF v_cfg.daily_global_requests_used >= v_cfg.daily_global_request_cap THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'errorCode', 'GLOBAL_DAILY_CAP_EXCEEDED',
      'globalUsed', v_cfg.daily_global_requests_used,
      'globalCap', v_cfg.daily_global_request_cap
    );
  END IF;

  v_lease_expires := v_now + make_interval(secs => v_cfg.request_lease_seconds);

  INSERT INTO wise_bee_knowledge_internal.offline_request_leases (
    request_id,
    user_id,
    caller_role,
    quota_date,
    status,
    created_at,
    lease_expires_at
  ) VALUES (
    p_request_id,
    p_actor_id,
    v_profile.role,
    v_today_vn,
    'IN_FLIGHT',
    v_now,
    v_lease_expires
  )
  RETURNING lease_id INTO v_lease_id;

  UPDATE wise_bee_knowledge_internal.offline_quota_buckets
  SET daily_requests_used = daily_requests_used + 1,
      active_leases_count = active_leases_count + 1,
      last_request_at = v_now,
      updated_at = v_now
  WHERE user_id = p_actor_id
  RETURNING * INTO v_bucket;

  UPDATE wise_bee_knowledge_internal.knowledge_config
  SET daily_global_requests_used = daily_global_requests_used + 1,
      updated_at = v_now
  WHERE id = 1;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'leaseId', v_lease_id,
    'callerRole', v_profile.role,
    'dailyUsed', v_bucket.daily_requests_used,
    'dailyLimit', v_user_daily_limit,
    'activeLeases', v_bucket.active_leases_count,
    'reclaimedExpired', v_reclaimed,
    'leaseExpiresAt', v_lease_expires
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wbk_acquire_query_lease(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_wbk_acquire_query_lease(UUID, UUID)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 18. SERVER-ONLY RPC: RELEASE / FINALIZE LEASE
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_wbk_release_query_lease(
  p_actor_id UUID,
  p_lease_id UUID,
  p_outcome TEXT,
  p_match_tier TEXT DEFAULT NULL,
  p_error_code TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_cfg wise_bee_knowledge_internal.knowledge_config%ROWTYPE;
  v_bucket wise_bee_knowledge_internal.offline_quota_buckets%ROWTYPE;
  v_lease wise_bee_knowledge_internal.offline_request_leases%ROWTYPE;
BEGIN
  IF p_actor_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'AUTH_REQUIRED');
  END IF;

  IF p_outcome IS NULL OR p_outcome NOT IN ('COMPLETED', 'RELEASED_ON_ERROR') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'INVALID_OUTCOME');
  END IF;

  SELECT * INTO v_cfg
  FROM wise_bee_knowledge_internal.knowledge_config
  WHERE id = 1
  FOR UPDATE;

  SELECT * INTO v_bucket
  FROM wise_bee_knowledge_internal.offline_quota_buckets b
  WHERE b.user_id = p_actor_id
  FOR UPDATE;

  SELECT * INTO v_lease
  FROM wise_bee_knowledge_internal.offline_request_leases l
  WHERE l.lease_id = p_lease_id
    AND l.user_id = p_actor_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'errorCode', 'LEASE_NOT_FOUND');
  END IF;

  IF v_lease.status <> 'IN_FLIGHT' THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true,
      'alreadyFinalized', true,
      'status', v_lease.status,
      'activeLeases', COALESCE(v_bucket.active_leases_count, 0),
      'dailyUsed', COALESCE(v_bucket.daily_requests_used, 0)
    );
  END IF;

  UPDATE wise_bee_knowledge_internal.offline_request_leases
  SET status = p_outcome,
      match_tier = p_match_tier,
      error_code = p_error_code,
      finalized_at = v_now
  WHERE lease_id = v_lease.lease_id;

  IF p_outcome = 'RELEASED_ON_ERROR' THEN
    UPDATE wise_bee_knowledge_internal.offline_quota_buckets
    SET active_leases_count = GREATEST(0, active_leases_count - 1),
        daily_requests_used = CASE WHEN quota_date = v_lease.quota_date THEN GREATEST(0, daily_requests_used - 1) ELSE daily_requests_used END,
        updated_at = v_now
    WHERE user_id = p_actor_id
    RETURNING * INTO v_bucket;

    IF v_cfg.current_quota_date = v_lease.quota_date THEN
      UPDATE wise_bee_knowledge_internal.knowledge_config
      SET daily_global_requests_used = GREATEST(0, daily_global_requests_used - 1),
          updated_at = v_now
      WHERE id = 1;
    END IF;
  ELSE
    UPDATE wise_bee_knowledge_internal.offline_quota_buckets
    SET active_leases_count = GREATEST(0, active_leases_count - 1),
        updated_at = v_now
    WHERE user_id = p_actor_id
    RETURNING * INTO v_bucket;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'alreadyFinalized', false,
    'status', p_outcome,
    'activeLeases', v_bucket.active_leases_count,
    'dailyUsed', v_bucket.daily_requests_used
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wbk_release_query_lease(UUID, UUID, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_wbk_release_query_lease(UUID, UUID, TEXT, TEXT, TEXT)
  TO service_role;

COMMIT;
