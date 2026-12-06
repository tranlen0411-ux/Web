-- ============================================================================
-- WISE BEE GEMINI V1 — R2-B3A DRAFT SQL MIGRATION (ISOLATED TEST DRAFT ONLY)
-- File: supabase/tests/wise-bee/wise_bee_v1_r2_quota_and_security.draft.sql
--
-- STATUS: DRAFT ONLY (RELOCATED OUT OF supabase/migrations/ FOR CLI SAFETY)
-- REAL MULTI-SESSION POSTGRES VERIFICATION STATUS: NOT_TESTED (PGLITE IN-MEMORY ONLY) / NOT_VERIFIED_ON_REAL_DATABASE
-- STOP_BEFORE_NATIVE_POSTGRES: ACTIVE
-- STOP_BEFORE_DATABASE_APPLY: ACTIVE
--
-- Architectural & Security Guarantees:
-- 1. Isolated internal schema `wise_bee_internal` with zero direct table access
--    (REVOKE ALL ON TABLE ... FROM PUBLIC, anon, authenticated, service_role).
-- 2. Canonical 4-step PostgreSQL lock acquisition order across all RPCs:
--      [Step 1] public.profiles (FOR SHARE)
--      [Step 2] wise_bee_internal.assistant_config (id = 1 FOR UPDATE)
--      [Step 3] wise_bee_internal.quota_buckets (user_id = p_caller_id FOR UPDATE)
--      [Step 4] wise_bee_internal.quota_reservations (ORDER BY reservation_id ASC FOR UPDATE)
-- 3. Durable 6-state dispatch state machine:
--      RESERVED -> DISPATCHING -> COMMITTED | PROVIDER_REJECTED_UNBILLED | UNCONFIRMED_CONSUMED
--      RESERVED -> RELEASED_PRE_DISPATCH (strictly when status = 'RESERVED' AND dispatched_at IS NULL AND lease_expires_at > now())
-- 4. Unclipped cost accounting & full SQL-TypeScript parity:
--      Stores `reserved_cost_micros`, `raw_estimated_actual_cost_micros`, and `accounted_cost_micros`
--      separately without `LEAST()` clipping. Checks `total_tokens > prompt + completion + thinking`
--      (`UNACCOUNTED_TOKENS_IN_TOTAL_COUNT`), handles `PROVIDER_REJECTED_UNBILLED`, and processes
--      late COMMIT cost overruns after `STALE_LEASE_EXPIRED` without double-decrementing concurrency slots.
--      Automatically trips circuit breaker (`wise_bee_enabled = FALSE`, `circuit_breaker_tripped = TRUE`)
--      on any cost, token, or metadata anomaly.
-- 5. Cross-midnight safety in `Asia/Ho_Chi_Minh`:
--      Finalizing or reclaiming yesterday's reservation (`v_res.quota_date < v_today_vn`) never
--      subtracts from or corrupts today's daily request/cost counters.
-- 6. Zero chat content & zero student PII storage.
-- ============================================================================

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ----------------------------------------------------------------------------
-- 1. CREATE INTERNAL SCHEMA & REVOKE PUBLIC/CLIENT ACCESS
-- ----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS wise_bee_internal;
REVOKE ALL ON SCHEMA wise_bee_internal FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. SINGLETON CONFIGURATION & CIRCUIT BREAKER TABLE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wise_bee_internal.assistant_config (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  wise_bee_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  production_gate_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  circuit_breaker_tripped BOOLEAN NOT NULL DEFAULT FALSE,
  circuit_breaker_reason TEXT,
  allow_admin BOOLEAN NOT NULL DEFAULT TRUE,
  allow_teacher BOOLEAN NOT NULL DEFAULT TRUE,
  allow_student BOOLEAN NOT NULL DEFAULT FALSE,
  admin_daily_limit INT NOT NULL DEFAULT 20 CHECK (admin_daily_limit >= 0 AND admin_daily_limit <= 500),
  teacher_daily_limit INT NOT NULL DEFAULT 10 CHECK (teacher_daily_limit >= 0 AND teacher_daily_limit <= 500),
  student_daily_limit INT NOT NULL DEFAULT 0 CHECK (student_daily_limit >= 0 AND student_daily_limit <= 100),
  max_concurrent_per_user INT NOT NULL DEFAULT 1 CHECK (max_concurrent_per_user BETWEEN 1 AND 5),
  reservation_lease_seconds INT NOT NULL DEFAULT 20 CHECK (reservation_lease_seconds BETWEEN 10 AND 60),
  idempotency_retention_days INT NOT NULL DEFAULT 7 CHECK (idempotency_retention_days BETWEEN 1 AND 90),
  allowed_model_id TEXT NOT NULL DEFAULT 'gemini-2.5-flash-lite'
    CHECK (allowed_model_id IN ('gemini-2.5-flash-lite', 'gemini-2.5-flash')),
  max_input_chars INT NOT NULL DEFAULT 300 CHECK (max_input_chars BETWEEN 50 AND 1000),
  max_input_utf8_bytes INT NOT NULL DEFAULT 900 CHECK (max_input_utf8_bytes BETWEEN 100 AND 4000),
  max_system_and_framing_tokens_cap INT NOT NULL DEFAULT 1100 CHECK (max_system_and_framing_tokens_cap BETWEEN 100 AND 4000),
  max_total_input_tokens_cap INT NOT NULL DEFAULT 2000 CHECK (max_total_input_tokens_cap BETWEEN 200 AND 8000),
  max_output_tokens_cap INT NOT NULL DEFAULT 320 CHECK (max_output_tokens_cap BETWEEN 64 AND 1024),
  max_thinking_tokens_cap INT NOT NULL DEFAULT 0 CHECK (max_thinking_tokens_cap BETWEEN 0 AND 1024),
  input_price_micros_per_1m BIGINT NOT NULL DEFAULT 300000 CHECK (input_price_micros_per_1m > 0),
  output_price_micros_per_1m BIGINT NOT NULL DEFAULT 2500000 CHECK (output_price_micros_per_1m > 0),
  cost_safety_multiplier_pct INT NOT NULL DEFAULT 150 CHECK (cost_safety_multiplier_pct BETWEEN 100 AND 500),
  min_reserved_cost_micros BIGINT NOT NULL DEFAULT 2000 CHECK (min_reserved_cost_micros > 0),
  daily_global_request_cap INT NOT NULL DEFAULT 50 CHECK (daily_global_request_cap >= 0),
  daily_global_cost_cap_micros BIGINT NOT NULL DEFAULT 100000 CHECK (daily_global_cost_cap_micros >= 0),
  current_quota_date DATE NOT NULL DEFAULT (pg_catalog.now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
  daily_global_requests_used INT NOT NULL DEFAULT 0 CHECK (daily_global_requests_used >= 0),
  daily_global_cost_micros_used BIGINT NOT NULL DEFAULT 0 CHECK (daily_global_cost_micros_used >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

INSERT INTO wise_bee_internal.assistant_config (
  id,
  wise_bee_enabled,
  production_gate_enabled,
  circuit_breaker_tripped
) VALUES (
  1,
  FALSE,
  FALSE,
  FALSE
) ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 3. PER-USER QUOTA BUCKETS TABLE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wise_bee_internal.quota_buckets (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  quota_date DATE NOT NULL DEFAULT (pg_catalog.now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
  daily_requests_used INT NOT NULL DEFAULT 0 CHECK (daily_requests_used >= 0),
  daily_cost_micros_used BIGINT NOT NULL DEFAULT 0 CHECK (daily_cost_micros_used >= 0),
  active_reservations_count INT NOT NULL DEFAULT 0 CHECK (active_reservations_count >= 0),
  last_request_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

-- ----------------------------------------------------------------------------
-- 4. QUOTA RESERVATIONS & NON-PII TELEMETRY LEDGER
--    (Zero chat content columns; 7-day minimum retention for idempotency)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wise_bee_internal.quota_reservations (
  reservation_id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  request_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  caller_role TEXT NOT NULL CHECK (caller_role IN ('admin', 'teacher')),
  quota_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'RESERVED',
    'DISPATCHING',
    'COMMITTED',
    'RELEASED_PRE_DISPATCH',
    'PROVIDER_REJECTED_UNBILLED',
    'UNCONFIRMED_CONSUMED'
  )),
  reserved_cost_micros BIGINT NOT NULL CHECK (reserved_cost_micros >= 0),
  raw_estimated_actual_cost_micros BIGINT NOT NULL DEFAULT 0 CHECK (raw_estimated_actual_cost_micros >= 0),
  accounted_cost_micros BIGINT NOT NULL DEFAULT 0 CHECK (accounted_cost_micros >= 0),
  prompt_tokens INT NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens INT NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  thinking_tokens INT NOT NULL DEFAULT 0 CHECK (thinking_tokens >= 0),
  total_tokens INT NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  latency_ms INT CHECK (latency_ms IS NULL OR latency_ms >= 0),
  error_code TEXT,
  cost_anomaly_flag BOOLEAN NOT NULL DEFAULT FALSE,
  anomaly_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  dispatched_at TIMESTAMPTZ,
  lease_expires_at TIMESTAMPTZ NOT NULL,
  finalized_at TIMESTAMPTZ,
  CONSTRAINT uq_wise_bee_user_request UNIQUE (user_id, request_id),
  CONSTRAINT chk_wise_bee_pre_dispatch_release CHECK (
    status != 'RELEASED_PRE_DISPATCH' OR dispatched_at IS NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_wise_bee_reservations_user_status
  ON wise_bee_internal.quota_reservations (user_id, status, lease_expires_at);

CREATE INDEX IF NOT EXISTS idx_wise_bee_reservations_created_at
  ON wise_bee_internal.quota_reservations (created_at);

-- ----------------------------------------------------------------------------
-- 5. ENABLE RLS & REVOKE ALL DIRECT TABLE ACCESS FROM ALL ROLES
-- ----------------------------------------------------------------------------
ALTER TABLE wise_bee_internal.assistant_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE wise_bee_internal.quota_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE wise_bee_internal.quota_reservations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE wise_bee_internal.assistant_config FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE wise_bee_internal.quota_buckets FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE wise_bee_internal.quota_reservations FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 6. RPC 1: ATOMIC QUOTA RESERVATION (`public.rpc_wise_bee_reserve_quota`)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_wise_bee_reserve_quota(
  p_caller_id UUID,
  p_request_id UUID,
  p_request_issued_at TIMESTAMPTZ,
  p_estimated_user_input_tokens INT,
  p_now_override TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := COALESCE(p_now_override, pg_catalog.now());
  v_today_vn DATE := (v_now AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  v_profile RECORD;
  v_cfg wise_bee_internal.assistant_config%ROWTYPE;
  v_bucket wise_bee_internal.quota_buckets%ROWTYPE;
  v_existing wise_bee_internal.quota_reservations%ROWTYPE;
  v_stale RECORD;
  v_reclaimed_count INT := 0;
  v_user_daily_limit INT;
  v_total_input_tokens INT;
  v_raw_projected_cost BIGINT;
  v_reserved_cost BIGINT;
  v_new_reservation wise_bee_internal.quota_reservations%ROWTYPE;
BEGIN
  IF p_caller_id IS NULL OR p_request_id IS NULL OR p_request_issued_at IS NULL THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'INVALID_PARAMETERS');
  END IF;

  -- Validate server-side request validity window: [-5 minutes, +1 minute]
  IF p_request_issued_at < (v_now - INTERVAL '5 minutes')
     OR p_request_issued_at > (v_now + INTERVAL '1 minute') THEN
    RETURN jsonb_build_object(
      'allowed', FALSE,
      'error_code', 'EXPIRED_OR_SKEWED_REQUEST_TIMESTAMP'
    );
  END IF;

  -- [LOCK STEP 1] Lock caller profile FOR SHARE (prevents concurrent disable/role race)
  SELECT p.id, p.role, COALESCE(p.is_disabled, FALSE) AS is_disabled
  INTO v_profile
  FROM public.profiles p
  WHERE p.id = p_caller_id
  FOR SHARE;

  IF v_profile.id IS NULL THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'PROFILE_NOT_FOUND');
  END IF;

  IF v_profile.is_disabled = TRUE THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'ACCOUNT_DISABLED');
  END IF;

  IF v_profile.role = 'student' THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'STUDENT_PILOT_DISABLED');
  END IF;

  IF v_profile.role NOT IN ('admin', 'teacher') THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'FORBIDDEN_ROLE');
  END IF;

  -- [LOCK STEP 2] Lock singleton assistant_config FOR UPDATE & perform daily rollover if needed
  SELECT * INTO v_cfg
  FROM wise_bee_internal.assistant_config
  WHERE id = 1
  FOR UPDATE;

  IF v_cfg.current_quota_date < v_today_vn THEN
    UPDATE wise_bee_internal.assistant_config
    SET current_quota_date = v_today_vn,
        daily_global_requests_used = 0,
        daily_global_cost_micros_used = 0,
        updated_at = v_now
    WHERE id = 1
    RETURNING * INTO v_cfg;

    -- Clean up finished, non-anomalous reservations strictly older than retention window (default 7 days)
    DELETE FROM wise_bee_internal.quota_reservations
    WHERE created_at < (v_now - make_interval(days => v_cfg.idempotency_retention_days))
      AND status NOT IN ('RESERVED', 'DISPATCHING')
      AND cost_anomaly_flag = FALSE;
  END IF;

  IF v_cfg.circuit_breaker_tripped = TRUE THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'CIRCUIT_BREAKER_TRIPPED');
  END IF;

  IF v_cfg.wise_bee_enabled = FALSE OR v_cfg.production_gate_enabled = FALSE THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'FEATURE_DISABLED');
  END IF;

  IF (v_profile.role = 'admin' AND v_cfg.allow_admin = FALSE)
     OR (v_profile.role = 'teacher' AND v_cfg.allow_teacher = FALSE) THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'FORBIDDEN_ROLE');
  END IF;

  v_user_daily_limit := CASE
    WHEN v_profile.role = 'admin' THEN v_cfg.admin_daily_limit
    ELSE v_cfg.teacher_daily_limit
  END;

  -- [LOCK STEP 3] Ensure and lock caller's quota_buckets row FOR UPDATE
  INSERT INTO wise_bee_internal.quota_buckets (user_id, quota_date, updated_at)
  VALUES (p_caller_id, v_today_vn, v_now)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_bucket
  FROM wise_bee_internal.quota_buckets
  WHERE user_id = p_caller_id
  FOR UPDATE;

  IF v_bucket.quota_date < v_today_vn THEN
    -- Reset daily counters for the new day while preserving active_reservations_count
    UPDATE wise_bee_internal.quota_buckets
    SET quota_date = v_today_vn,
        daily_requests_used = 0,
        daily_cost_micros_used = 0,
        updated_at = v_now
    WHERE user_id = p_caller_id
    RETURNING * INTO v_bucket;
  END IF;

  -- [LOCK STEP 4] Reclaim expired leases for this caller in deterministic PK order (Fail-Closed: non-refunded)
  FOR v_stale IN
    SELECT reservation_id, reserved_cost_micros
    FROM wise_bee_internal.quota_reservations
    WHERE user_id = p_caller_id
      AND status IN ('RESERVED', 'DISPATCHING')
      AND lease_expires_at <= v_now
    ORDER BY reservation_id ASC
    FOR UPDATE
  LOOP
    UPDATE wise_bee_internal.quota_reservations
    SET status = 'UNCONFIRMED_CONSUMED',
        raw_estimated_actual_cost_micros = v_stale.reserved_cost_micros,
        accounted_cost_micros = v_stale.reserved_cost_micros,
        error_code = 'STALE_LEASE_EXPIRED',
        finalized_at = v_now
    WHERE reservation_id = v_stale.reservation_id;

    v_reclaimed_count := v_reclaimed_count + 1;
  END LOOP;

  IF v_reclaimed_count > 0 THEN
    UPDATE wise_bee_internal.quota_buckets
    SET active_reservations_count = GREATEST(0, active_reservations_count - v_reclaimed_count),
        updated_at = v_now
    WHERE user_id = p_caller_id
    RETURNING * INTO v_bucket;
  END IF;

  -- Check idempotency ledger: UNIQUE (user_id, request_id)
  SELECT * INTO v_existing
  FROM wise_bee_internal.quota_reservations
  WHERE user_id = p_caller_id
    AND request_id = p_request_id
  FOR UPDATE;

  IF v_existing.reservation_id IS NOT NULL THEN
    IF v_existing.status IN ('RESERVED', 'DISPATCHING') THEN
      RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'DUPLICATE_IN_FLIGHT');
    ELSE
      RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'ALREADY_PROCESSED_REQUEST_ID');
    END IF;
  END IF;

  -- Compute conservative reserved_cost_micros from model config
  v_total_input_tokens := v_cfg.max_system_and_framing_tokens_cap + GREATEST(1, COALESCE(p_estimated_user_input_tokens, 300));
  IF v_total_input_tokens > v_cfg.max_total_input_tokens_cap THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'ESTIMATED_TOKEN_CAP_EXCEEDED');
  END IF;

  v_raw_projected_cost := CEIL(
    (
      (v_total_input_tokens::numeric * v_cfg.input_price_micros_per_1m::numeric) +
      ((v_cfg.max_output_tokens_cap + v_cfg.max_thinking_tokens_cap)::numeric * v_cfg.output_price_micros_per_1m::numeric)
    ) / 1000000.0
  )::bigint;

  v_reserved_cost := GREATEST(
    v_cfg.min_reserved_cost_micros,
    CEIL((v_raw_projected_cost::numeric * v_cfg.cost_safety_multiplier_pct::numeric) / 100.0)::bigint
  );

  -- Enforce concurrency, per-user quota, global request cap, and global cost cap
  IF v_bucket.active_reservations_count >= v_cfg.max_concurrent_per_user THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'CONCURRENT_LIMIT_EXCEEDED');
  END IF;

  IF v_bucket.daily_requests_used + 1 > v_user_daily_limit THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'USER_DAILY_QUOTA_EXCEEDED');
  END IF;

  IF v_cfg.daily_global_requests_used + 1 > v_cfg.daily_global_request_cap THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'GLOBAL_DAILY_REQUEST_CAP_EXCEEDED');
  END IF;

  IF v_cfg.daily_global_cost_micros_used + v_reserved_cost > v_cfg.daily_global_cost_cap_micros THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'GLOBAL_DAILY_COST_CAP_EXCEEDED');
  END IF;

  -- Insert RESERVED row and update counters atomically
  INSERT INTO wise_bee_internal.quota_reservations (
    request_id,
    user_id,
    caller_role,
    quota_date,
    status,
    reserved_cost_micros,
    raw_estimated_actual_cost_micros,
    accounted_cost_micros,
    lease_expires_at,
    created_at
  ) VALUES (
    p_request_id,
    p_caller_id,
    v_profile.role,
    v_today_vn,
    'RESERVED',
    v_reserved_cost,
    0,
    v_reserved_cost,
    v_now + make_interval(secs => v_cfg.reservation_lease_seconds),
    v_now
  ) RETURNING * INTO v_new_reservation;

  UPDATE wise_bee_internal.assistant_config
  SET daily_global_requests_used = daily_global_requests_used + 1,
      daily_global_cost_micros_used = daily_global_cost_micros_used + v_reserved_cost,
      updated_at = v_now
  WHERE id = 1;

  UPDATE wise_bee_internal.quota_buckets
  SET daily_requests_used = daily_requests_used + 1,
      daily_cost_micros_used = daily_cost_micros_used + v_reserved_cost,
      active_reservations_count = active_reservations_count + 1,
      last_request_at = v_now,
      updated_at = v_now
  WHERE user_id = p_caller_id
  RETURNING * INTO v_bucket;

  RETURN jsonb_build_object(
    'allowed', TRUE,
    'reservation_id', v_new_reservation.reservation_id,
    'request_id', v_new_reservation.request_id,
    'user_id', v_new_reservation.user_id,
    'caller_role', v_new_reservation.caller_role,
    'quota_date', v_today_vn,
    'status', v_new_reservation.status,
    'reserved_cost_micros', v_reserved_cost,
    'lease_expires_at', v_new_reservation.lease_expires_at,
    'created_at', v_new_reservation.created_at,
    'daily_limit', v_user_daily_limit,
    'daily_used', v_bucket.daily_requests_used,
    'daily_remaining', GREATEST(0, v_user_daily_limit - v_bucket.daily_requests_used)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wise_bee_reserve_quota(UUID, UUID, TIMESTAMPTZ, INT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_wise_bee_reserve_quota(UUID, UUID, TIMESTAMPTZ, INT, TIMESTAMPTZ) TO service_role;

-- ----------------------------------------------------------------------------
-- 7. RPC 2: DURABLE DISPATCH TRANSITION (`public.rpc_wise_bee_mark_dispatching`)
--    Must succeed BEFORE Edge Function sends HTTP request to AI provider.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_wise_bee_mark_dispatching(
  p_caller_id UUID,
  p_reservation_id UUID,
  p_now_override TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := COALESCE(p_now_override, pg_catalog.now());
  v_cfg wise_bee_internal.assistant_config%ROWTYPE;
  v_bucket wise_bee_internal.quota_buckets%ROWTYPE;
  v_res wise_bee_internal.quota_reservations%ROWTYPE;
BEGIN
  -- [LOCK STEP 2] Lock assistant_config
  SELECT * INTO v_cfg FROM wise_bee_internal.assistant_config WHERE id = 1 FOR UPDATE;

  -- [LOCK STEP 3] Lock user bucket
  SELECT * INTO v_bucket FROM wise_bee_internal.quota_buckets WHERE user_id = p_caller_id FOR UPDATE;

  -- [LOCK STEP 4] Lock reservation row
  SELECT * INTO v_res
  FROM wise_bee_internal.quota_reservations
  WHERE reservation_id = p_reservation_id
    AND user_id = p_caller_id
  FOR UPDATE;

  IF v_res.reservation_id IS NULL THEN
    RETURN jsonb_build_object(
      'ok', FALSE,
      'error_code', 'DISPATCH_STATE_CONFLICT',
      'outcome_known', TRUE,
      'verified_still_reserved_pre_dispatch', FALSE
    );
  END IF;

  -- If lease already expired while in RESERVED or DISPATCHING, reclaim immediately to UNCONFIRMED_CONSUMED (non-refunded!)
  IF v_res.status IN ('RESERVED', 'DISPATCHING') AND v_res.lease_expires_at <= v_now THEN
    UPDATE wise_bee_internal.quota_reservations
    SET status = 'UNCONFIRMED_CONSUMED',
        raw_estimated_actual_cost_micros = v_res.reserved_cost_micros,
        accounted_cost_micros = v_res.reserved_cost_micros,
        error_code = 'STALE_LEASE_EXPIRED',
        finalized_at = v_now
    WHERE reservation_id = p_reservation_id;

    UPDATE wise_bee_internal.quota_buckets
    SET active_reservations_count = GREATEST(0, active_reservations_count - 1),
        updated_at = v_now
    WHERE user_id = p_caller_id;

    RETURN jsonb_build_object(
      'ok', FALSE,
      'error_code', 'DISPATCH_STATE_CONFLICT',
      'outcome_known', TRUE,
      'verified_still_reserved_pre_dispatch', FALSE,
      'status', 'UNCONFIRMED_CONSUMED'
    );
  END IF;

  -- If already DISPATCHING or in any terminal state, never allow second dispatch and never mark as pre-dispatch releasable!
  IF v_res.status != 'RESERVED' OR v_res.dispatched_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', FALSE,
      'error_code', 'DISPATCH_STATE_CONFLICT',
      'outcome_known', TRUE,
      'verified_still_reserved_pre_dispatch', FALSE,
      'status', v_res.status
    );
  END IF;

  UPDATE wise_bee_internal.quota_reservations
  SET status = 'DISPATCHING',
      dispatched_at = v_now
  WHERE reservation_id = p_reservation_id
  RETURNING * INTO v_res;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'status', v_res.status,
    'dispatched_at', v_res.dispatched_at,
    'outcome_known', TRUE,
    'verified_still_reserved_pre_dispatch', FALSE
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wise_bee_mark_dispatching(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_wise_bee_mark_dispatching(UUID, UUID, TIMESTAMPTZ) TO service_role;

-- ----------------------------------------------------------------------------
-- 8. RPC 3: ATOMIC FINALIZATION & AUTO-TRIP CIRCUIT BREAKER
--    (`public.rpc_wise_bee_finalize_reservation`)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_wise_bee_finalize_reservation(
  p_caller_id UUID,
  p_reservation_id UUID,
  p_outcome TEXT,
  p_prompt_tokens INT DEFAULT NULL,
  p_completion_tokens INT DEFAULT NULL,
  p_thinking_tokens INT DEFAULT NULL,
  p_total_tokens INT DEFAULT NULL,
  p_latency_ms INT DEFAULT NULL,
  p_error_code TEXT DEFAULT NULL,
  p_now_override TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := COALESCE(p_now_override, pg_catalog.now());
  v_today_vn DATE := (v_now AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  v_cfg wise_bee_internal.assistant_config%ROWTYPE;
  v_bucket wise_bee_internal.quota_buckets%ROWTYPE;
  v_res wise_bee_internal.quota_reservations%ROWTYPE;
  v_user_daily_limit INT;
  v_is_same_day BOOLEAN;
  v_was_reclaimed BOOLEAN := FALSE;
  v_anomaly BOOLEAN := FALSE;
  v_anomaly_reason TEXT := NULL;
  v_raw_actual_cost BIGINT := 0;
  v_accounted_cost BIGINT := 0;
  v_cost_delta BIGINT := 0;
  v_component_sum INT := 0;
  v_effective_total_tokens INT := 0;
  v_unaccounted_tokens INT := 0;
  v_billable_output_tokens INT := 0;
BEGIN
  -- [LOCK STEP 2] Lock assistant_config FOR UPDATE & rollover if midnight passed
  SELECT * INTO v_cfg FROM wise_bee_internal.assistant_config WHERE id = 1 FOR UPDATE;

  IF v_cfg.current_quota_date < v_today_vn THEN
    UPDATE wise_bee_internal.assistant_config
    SET current_quota_date = v_today_vn,
        daily_global_requests_used = 0,
        daily_global_cost_micros_used = 0,
        updated_at = v_now
    WHERE id = 1
    RETURNING * INTO v_cfg;
  END IF;

  -- [LOCK STEP 3] Lock caller quota_buckets FOR UPDATE & rollover if midnight passed
  SELECT * INTO v_bucket FROM wise_bee_internal.quota_buckets WHERE user_id = p_caller_id FOR UPDATE;

  IF v_bucket.quota_date < v_today_vn THEN
    UPDATE wise_bee_internal.quota_buckets
    SET quota_date = v_today_vn,
        daily_requests_used = 0,
        daily_cost_micros_used = 0,
        updated_at = v_now
    WHERE user_id = p_caller_id
    RETURNING * INTO v_bucket;
  END IF;

  -- [LOCK STEP 4] Lock target reservation row FOR UPDATE
  SELECT * INTO v_res
  FROM wise_bee_internal.quota_reservations
  WHERE reservation_id = p_reservation_id
    AND user_id = p_caller_id
  FOR UPDATE;

  IF v_res.reservation_id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'error_code', 'RESERVATION_NOT_FOUND');
  END IF;

  v_user_daily_limit := CASE
    WHEN v_res.caller_role = 'admin' THEN v_cfg.admin_daily_limit
    ELSE v_cfg.teacher_daily_limit
  END;

  v_is_same_day := (v_res.quota_date = v_cfg.current_quota_date);

  -- Helper block to evaluate token/cost metrics whenever p_outcome = 'COMMIT'
  IF p_outcome = 'COMMIT' THEN
    IF p_prompt_tokens IS NULL OR p_prompt_tokens <= 0 OR p_completion_tokens IS NULL OR p_completion_tokens < 0 OR COALESCE(p_thinking_tokens, 0) < 0 THEN
      v_anomaly := TRUE;
      v_anomaly_reason := 'MISSING_OR_INVALID_USAGE_METADATA';
    END IF;

    v_component_sum := GREATEST(0, COALESCE(p_prompt_tokens, 0))
                     + GREATEST(0, COALESCE(p_completion_tokens, 0))
                     + GREATEST(0, COALESCE(p_thinking_tokens, 0));
    v_effective_total_tokens := GREATEST(v_component_sum, GREATEST(0, COALESCE(p_total_tokens, 0)));
    v_unaccounted_tokens := GREATEST(0, v_effective_total_tokens - v_component_sum);

    IF COALESCE(p_total_tokens, 0) > v_component_sum THEN
      v_anomaly := TRUE;
      v_anomaly_reason := COALESCE(v_anomaly_reason || ',', '') || 'UNACCOUNTED_TOKENS_IN_TOTAL_COUNT';
    END IF;

    IF COALESCE(p_prompt_tokens, 0) > v_cfg.max_total_input_tokens_cap THEN
      v_anomaly := TRUE;
      v_anomaly_reason := COALESCE(v_anomaly_reason || ',', '') || 'INPUT_TOKEN_CAP_BREACH';
    END IF;

    IF COALESCE(p_completion_tokens, 0) > v_cfg.max_output_tokens_cap THEN
      v_anomaly := TRUE;
      v_anomaly_reason := COALESCE(v_anomaly_reason || ',', '') || 'OUTPUT_TOKEN_CAP_BREACH';
    END IF;

    IF COALESCE(p_thinking_tokens, 0) > v_cfg.max_thinking_tokens_cap THEN
      v_anomaly := TRUE;
      v_anomaly_reason := COALESCE(v_anomaly_reason || ',', '') || 'UNEXPECTED_THINKING_TOKENS';
    END IF;

    -- Price any unaccounted token gap conservatively at output token rate
    v_billable_output_tokens := GREATEST(0, COALESCE(p_completion_tokens, 0))
                              + GREATEST(0, COALESCE(p_thinking_tokens, 0))
                              + v_unaccounted_tokens;

    -- Unclipped raw actual cost calculation (NO LEAST() clipping!)
    v_raw_actual_cost := CEIL(
      (
        (GREATEST(0, COALESCE(p_prompt_tokens, 0))::numeric * v_cfg.input_price_micros_per_1m::numeric) +
        (v_billable_output_tokens::numeric * v_cfg.output_price_micros_per_1m::numeric)
      ) / 1000000.0
    )::bigint;

    IF v_raw_actual_cost > v_res.reserved_cost_micros THEN
      v_anomaly := TRUE;
      v_anomaly_reason := COALESCE(v_anomaly_reason || ',', '') || 'ACTUAL_COST_EXCEEDED_RESERVED';
    END IF;

    v_accounted_cost := CASE
      WHEN p_prompt_tokens IS NULL OR p_prompt_tokens <= 0 THEN GREATEST(v_res.reserved_cost_micros, v_raw_actual_cost)
      ELSE GREATEST(1, v_raw_actual_cost)
    END;
  END IF;

  -- Case A: Reservation was ALREADY finalized (either idempotent replay OR reclaimed after stale lease expiry)
  -- CRITICAL INVARIANT: Never decrement active_reservations_count a second time!
  IF v_res.status NOT IN ('RESERVED', 'DISPATCHING') THEN
    v_was_reclaimed := (v_res.status = 'UNCONFIRMED_CONSUMED' AND v_res.error_code = 'STALE_LEASE_EXPIRED');

    -- Parity Fix B.2: If a late COMMIT arrives after stale-lease reclaim, record token telemetry,
    -- charge any excess cost above reserved_cost_micros, and trip circuit breaker if anomalous!
    IF v_was_reclaimed AND p_outcome = 'COMMIT' THEN
      v_cost_delta := GREATEST(0, v_accounted_cost - v_res.accounted_cost_micros);

      UPDATE wise_bee_internal.quota_reservations
      SET raw_estimated_actual_cost_micros = v_raw_actual_cost,
          accounted_cost_micros = GREATEST(v_res.accounted_cost_micros, v_accounted_cost),
          prompt_tokens = GREATEST(0, COALESCE(p_prompt_tokens, 0)),
          completion_tokens = GREATEST(0, COALESCE(p_completion_tokens, 0)),
          thinking_tokens = GREATEST(0, COALESCE(p_thinking_tokens, 0)),
          total_tokens = v_effective_total_tokens,
          cost_anomaly_flag = (v_res.cost_anomaly_flag OR v_anomaly),
          anomaly_reason = COALESCE(v_anomaly_reason, v_res.anomaly_reason)
      WHERE reservation_id = p_reservation_id
      RETURNING * INTO v_res;

      IF v_cost_delta > 0 AND v_is_same_day THEN
        UPDATE wise_bee_internal.assistant_config
        SET daily_global_cost_micros_used = daily_global_cost_micros_used + v_cost_delta,
            updated_at = v_now
        WHERE id = 1
        RETURNING * INTO v_cfg;

        UPDATE wise_bee_internal.quota_buckets
        SET daily_cost_micros_used = daily_cost_micros_used + v_cost_delta,
            updated_at = v_now
        WHERE user_id = p_caller_id
        RETURNING * INTO v_bucket;
      END IF;

      IF v_anomaly = TRUE THEN
        UPDATE wise_bee_internal.assistant_config
        SET circuit_breaker_tripped = TRUE,
            wise_bee_enabled = FALSE,
            circuit_breaker_reason = v_anomaly_reason,
            updated_at = v_now
        WHERE id = 1
        RETURNING * INTO v_cfg;
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'ok', TRUE,
      'idempotent_replay', (NOT v_was_reclaimed),
      'late_finalization_after_reclaim', v_was_reclaimed,
      'status', v_res.status,
      'reserved_cost_micros', v_res.reserved_cost_micros,
      'raw_estimated_actual_cost_micros', v_res.raw_estimated_actual_cost_micros,
      'accounted_cost_micros', v_res.accounted_cost_micros,
      'cost_anomaly_flag', v_res.cost_anomaly_flag,
      'anomaly_reason', v_res.anomaly_reason,
      'circuit_breaker_tripped', v_cfg.circuit_breaker_tripped,
      'quota_date', v_cfg.current_quota_date,
      'daily_limit', v_user_daily_limit,
      'daily_used', v_bucket.daily_requests_used,
      'daily_remaining', GREATEST(0, v_user_daily_limit - v_bucket.daily_requests_used)
    );
  END IF;

  -- Active reservation (`RESERVED` or `DISPATCHING`) transitioning to terminal state:
  -- Release concurrency slot exactly once
  UPDATE wise_bee_internal.quota_buckets
  SET active_reservations_count = GREATEST(0, active_reservations_count - 1),
      updated_at = v_now
  WHERE user_id = p_caller_id
  RETURNING * INTO v_bucket;

  IF p_outcome = 'RELEASE_PRE_DISPATCH' THEN
    -- Strictly allowed ONLY when status = 'RESERVED' AND dispatched_at IS NULL AND lease_expires_at > v_now
    IF v_res.status = 'RESERVED' AND v_res.dispatched_at IS NULL AND v_res.lease_expires_at > v_now THEN
      UPDATE wise_bee_internal.quota_reservations
      SET status = 'RELEASED_PRE_DISPATCH',
          raw_estimated_actual_cost_micros = 0,
          accounted_cost_micros = 0,
          error_code = COALESCE(p_error_code, 'PRE_DISPATCH_ABORT'),
          latency_ms = p_latency_ms,
          finalized_at = v_now
      WHERE reservation_id = p_reservation_id
      RETURNING * INTO v_res;

      IF v_is_same_day THEN
        UPDATE wise_bee_internal.assistant_config
        SET daily_global_requests_used = GREATEST(0, daily_global_requests_used - 1),
            daily_global_cost_micros_used = GREATEST(0, daily_global_cost_micros_used - v_res.reserved_cost_micros),
            updated_at = v_now
        WHERE id = 1
        RETURNING * INTO v_cfg;

        UPDATE wise_bee_internal.quota_buckets
        SET daily_requests_used = GREATEST(0, daily_requests_used - 1),
            daily_cost_micros_used = GREATEST(0, daily_cost_micros_used - v_res.reserved_cost_micros),
            updated_at = v_now
        WHERE user_id = p_caller_id
        RETURNING * INTO v_bucket;
      END IF;
    ELSE
      -- Attempted pre-dispatch release after DISPATCHING or after lease expiry: force UNCONFIRMED_CONSUMED (no refund!)
      UPDATE wise_bee_internal.quota_reservations
      SET status = 'UNCONFIRMED_CONSUMED',
          raw_estimated_actual_cost_micros = v_res.reserved_cost_micros,
          accounted_cost_micros = v_res.reserved_cost_micros,
          error_code = 'ILLEGAL_RELEASE_AFTER_DISPATCH_FORCED_CONSUMED',
          latency_ms = p_latency_ms,
          finalized_at = v_now
      WHERE reservation_id = p_reservation_id
      RETURNING * INTO v_res;
    END IF;

  ELSIF p_outcome = 'PROVIDER_REJECTED_UNBILLED' THEN
    -- Parity Fix B.1: Explicit branch for 4xx provider rejection with confirmed 0 billable tokens.
    -- Keeps user's daily_requests_used consumed (anti-abuse), refunds only reserved cost on same quota_date.
    UPDATE wise_bee_internal.quota_reservations
    SET status = 'PROVIDER_REJECTED_UNBILLED',
        raw_estimated_actual_cost_micros = 0,
        accounted_cost_micros = 0,
        error_code = COALESCE(p_error_code, 'PROVIDER_4XX_UNBILLED'),
        latency_ms = p_latency_ms,
        finalized_at = v_now
    WHERE reservation_id = p_reservation_id
    RETURNING * INTO v_res;

    IF v_is_same_day THEN
      UPDATE wise_bee_internal.assistant_config
      SET daily_global_cost_micros_used = GREATEST(0, daily_global_cost_micros_used - v_res.reserved_cost_micros),
          updated_at = v_now
      WHERE id = 1
      RETURNING * INTO v_cfg;

      UPDATE wise_bee_internal.quota_buckets
      SET daily_cost_micros_used = GREATEST(0, daily_cost_micros_used - v_res.reserved_cost_micros),
          updated_at = v_now
      WHERE user_id = p_caller_id
      RETURNING * INTO v_bucket;
    END IF;

  ELSIF p_outcome = 'COMMIT' THEN
    UPDATE wise_bee_internal.quota_reservations
    SET status = 'COMMITTED',
        raw_estimated_actual_cost_micros = v_raw_actual_cost,
        accounted_cost_micros = v_accounted_cost,
        prompt_tokens = GREATEST(0, COALESCE(p_prompt_tokens, 0)),
        completion_tokens = GREATEST(0, COALESCE(p_completion_tokens, 0)),
        thinking_tokens = GREATEST(0, COALESCE(p_thinking_tokens, 0)),
        total_tokens = v_effective_total_tokens,
        latency_ms = p_latency_ms,
        cost_anomaly_flag = v_anomaly,
        anomaly_reason = v_anomaly_reason,
        finalized_at = v_now
    WHERE reservation_id = p_reservation_id
    RETURNING * INTO v_res;

    IF v_is_same_day THEN
      v_cost_delta := v_accounted_cost - v_res.reserved_cost_micros;
      UPDATE wise_bee_internal.assistant_config
      SET daily_global_cost_micros_used = GREATEST(0, daily_global_cost_micros_used + v_cost_delta),
          updated_at = v_now
      WHERE id = 1
      RETURNING * INTO v_cfg;

      UPDATE wise_bee_internal.quota_buckets
      SET daily_cost_micros_used = GREATEST(0, daily_cost_micros_used + v_cost_delta),
          updated_at = v_now
      WHERE user_id = p_caller_id
      RETURNING * INTO v_bucket;
    END IF;

    -- Auto-trip Circuit Breaker on any cost/token/metadata anomaly
    IF v_anomaly = TRUE THEN
      UPDATE wise_bee_internal.assistant_config
      SET circuit_breaker_tripped = TRUE,
          wise_bee_enabled = FALSE,
          circuit_breaker_reason = v_anomaly_reason,
          updated_at = v_now
      WHERE id = 1
      RETURNING * INTO v_cfg;
    END IF;

  ELSE
    -- UNCONFIRMED_CONSUMED (Timeout / Network Drop / Unknown Provider Outcome)
    -- Fail-Closed: Never refund daily request count or reserved cost!
    UPDATE wise_bee_internal.quota_reservations
    SET status = 'UNCONFIRMED_CONSUMED',
        raw_estimated_actual_cost_micros = v_res.reserved_cost_micros,
        accounted_cost_micros = v_res.reserved_cost_micros,
        error_code = COALESCE(p_error_code, 'UPSTREAM_TIMEOUT_OR_UNKNOWN'),
        latency_ms = p_latency_ms,
        finalized_at = v_now
    WHERE reservation_id = p_reservation_id
    RETURNING * INTO v_res;
  END IF;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'idempotent_replay', FALSE,
    'late_finalization_after_reclaim', FALSE,
    'status', v_res.status,
    'reserved_cost_micros', v_res.reserved_cost_micros,
    'raw_estimated_actual_cost_micros', v_res.raw_estimated_actual_cost_micros,
    'accounted_cost_micros', v_res.accounted_cost_micros,
    'cost_anomaly_flag', v_res.cost_anomaly_flag,
    'anomaly_reason', v_res.anomaly_reason,
    'circuit_breaker_tripped', v_cfg.circuit_breaker_tripped,
    'quota_date', v_cfg.current_quota_date,
    'daily_limit', v_user_daily_limit,
    'daily_used', v_bucket.daily_requests_used,
    'daily_remaining', GREATEST(0, v_user_daily_limit - v_bucket.daily_requests_used)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wise_bee_finalize_reservation(UUID, UUID, TEXT, INT, INT, INT, INT, INT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_wise_bee_finalize_reservation(UUID, UUID, TEXT, INT, INT, INT, INT, INT, TEXT, TIMESTAMPTZ) TO service_role;

