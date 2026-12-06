-- ============================================================================
-- Migration: Wise Bee Gemini V1 (Phase 1) — Student Support, Quotas & Config RPC
-- File: supabase/migrations/20261206143000_wise_bee_v1_student_and_quota_update.sql
-- STATUS: LOCAL ADDITIVE MIGRATION ONLY (DO NOT APPLY WITHOUT EXPLICIT APPROVAL)
--
-- Purpose:
-- 1. Extend `wise_bee_internal.quota_reservations.caller_role` CHECK constraint to include `'student'`.
-- 2. Update `wise_bee_internal.assistant_config` limits for Phase 1:
--    - Student: 5/day (`allow_student = TRUE`, `student_daily_limit = 5`)
--    - Teacher: 20/day (`teacher_daily_limit = 20`)
--    - Admin: 30/day (`admin_daily_limit = 30`)
--    - Expand payload & input token upper-bound caps cleanly for 4-turn ephemeral RAM history,
--      while keeping `wise_bee_enabled = FALSE` & `production_gate_enabled = FALSE` (Fail-Closed).
-- 3. Update `rpc_wise_bee_reserve_quota` & `rpc_wise_bee_finalize_reservation` for `'student'`.
-- 4. Add read-only `rpc_wise_bee_get_runtime_config()` (`SECURITY DEFINER`, `service_role` only).
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Widen `caller_role` CHECK constraint on `wise_bee_internal.quota_reservations`
DO $$
DECLARE
  v_con_name TEXT;
BEGIN
  FOR v_con_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'wise_bee_internal'
      AND rel.relname = 'quota_reservations'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%caller_role%'
  LOOP
    EXECUTE format('ALTER TABLE wise_bee_internal.quota_reservations DROP CONSTRAINT IF EXISTS %I', v_con_name);
  END LOOP;
END
$$;

ALTER TABLE wise_bee_internal.quota_reservations
  ADD CONSTRAINT wise_bee_quota_reservations_caller_role_check
  CHECK (caller_role IN ('admin', 'teacher', 'student'));

-- 2. Update Phase 1 role quotas & payload bounds (Fail-Closed gates remain FALSE!)
UPDATE wise_bee_internal.assistant_config
SET allow_student = TRUE,
    admin_daily_limit = 30,
    teacher_daily_limit = 20,
    student_daily_limit = 5,
    max_total_input_tokens_cap = 3500,
    min_reserved_cost_micros = 2800,
    updated_at = pg_catalog.now()
WHERE id = 1;

-- 3. Runtime config reader RPC (SECURITY DEFINER, `service_role` ONLY)
CREATE OR REPLACE FUNCTION public.rpc_wise_bee_get_runtime_config()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_cfg wise_bee_internal.assistant_config%ROWTYPE;
BEGIN
  SELECT * INTO v_cfg
  FROM wise_bee_internal.assistant_config
  WHERE id = 1;

  IF v_cfg.id IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'id', v_cfg.id,
    'wise_bee_enabled', v_cfg.wise_bee_enabled,
    'production_gate_enabled', v_cfg.production_gate_enabled,
    'circuit_breaker_tripped', v_cfg.circuit_breaker_tripped,
    'circuit_breaker_reason', v_cfg.circuit_breaker_reason,
    'allow_admin', v_cfg.allow_admin,
    'allow_teacher', v_cfg.allow_teacher,
    'allow_student', v_cfg.allow_student,
    'admin_daily_limit', v_cfg.admin_daily_limit,
    'teacher_daily_limit', v_cfg.teacher_daily_limit,
    'student_daily_limit', v_cfg.student_daily_limit,
    'max_concurrent_per_user', v_cfg.max_concurrent_per_user,
    'reservation_lease_seconds', v_cfg.reservation_lease_seconds,
    'idempotency_retention_days', v_cfg.idempotency_retention_days,
    'allowed_model_id', v_cfg.allowed_model_id,
    'max_input_chars', v_cfg.max_input_chars,
    'max_input_utf8_bytes', v_cfg.max_input_utf8_bytes,
    'max_system_and_framing_tokens_cap', v_cfg.max_system_and_framing_tokens_cap,
    'max_total_input_tokens_cap', v_cfg.max_total_input_tokens_cap,
    'max_output_tokens_cap', v_cfg.max_output_tokens_cap,
    'max_thinking_tokens_cap', v_cfg.max_thinking_tokens_cap,
    'input_price_micros_per_1m', v_cfg.input_price_micros_per_1m,
    'output_price_micros_per_1m', v_cfg.output_price_micros_per_1m,
    'cost_safety_multiplier_pct', v_cfg.cost_safety_multiplier_pct,
    'min_reserved_cost_micros', v_cfg.min_reserved_cost_micros,
    'daily_global_request_cap', v_cfg.daily_global_request_cap,
    'daily_global_cost_cap_micros', v_cfg.daily_global_cost_cap_micros,
    'current_quota_date', v_cfg.current_quota_date,
    'daily_global_requests_used', v_cfg.daily_global_requests_used,
    'daily_global_cost_micros_used', v_cfg.daily_global_cost_micros_used
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_wise_bee_get_runtime_config() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_wise_bee_get_runtime_config() TO service_role;

-- 4. Update `public.rpc_wise_bee_reserve_quota` to support `'student'` when `allow_student = TRUE`
CREATE OR REPLACE FUNCTION public.rpc_wise_bee_reserve_quota(
  p_caller_id UUID,
  p_request_id UUID,
  p_request_issued_at TIMESTAMPTZ,
  p_estimated_user_input_tokens INT DEFAULT 300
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

  IF p_request_issued_at < (v_now - INTERVAL '5 minutes')
     OR p_request_issued_at > (v_now + INTERVAL '1 minute') THEN
    RETURN jsonb_build_object(
      'allowed', FALSE,
      'error_code', 'EXPIRED_OR_SKEWED_REQUEST_TIMESTAMP'
    );
  END IF;

  -- [LOCK STEP 1] Lock caller profile FOR SHARE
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

  IF v_profile.role NOT IN ('admin', 'teacher', 'student') THEN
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

  IF v_profile.role = 'student' AND v_cfg.allow_student = FALSE THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'STUDENT_PILOT_DISABLED');
  END IF;

  IF (v_profile.role = 'admin' AND v_cfg.allow_admin = FALSE)
     OR (v_profile.role = 'teacher' AND v_cfg.allow_teacher = FALSE) THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'FORBIDDEN_ROLE');
  END IF;

  v_user_daily_limit := CASE
    WHEN v_profile.role = 'admin' THEN v_cfg.admin_daily_limit
    WHEN v_profile.role = 'student' THEN v_cfg.student_daily_limit
    ELSE v_cfg.teacher_daily_limit
  END;

  IF v_profile.role = 'student' AND v_user_daily_limit <= 0 THEN
    RETURN jsonb_build_object('allowed', FALSE, 'error_code', 'STUDENT_PILOT_DISABLED');
  END IF;

  -- [LOCK STEP 3] Ensure and lock caller's quota_buckets row FOR UPDATE
  INSERT INTO wise_bee_internal.quota_buckets (user_id, quota_date, updated_at)
  VALUES (p_caller_id, v_today_vn, v_now)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_bucket
  FROM wise_bee_internal.quota_buckets
  WHERE user_id = p_caller_id
  FOR UPDATE;

  IF v_bucket.quota_date < v_today_vn THEN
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

REVOKE ALL ON FUNCTION public.rpc_wise_bee_reserve_quota(UUID, UUID, TIMESTAMPTZ, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_wise_bee_reserve_quota(UUID, UUID, TIMESTAMPTZ, INT) TO service_role;

-- 5. Fix `rpc_wise_bee_finalize_reservation` daily_limit lookup for `'student'`
CREATE OR REPLACE FUNCTION public.rpc_wise_bee_finalize_reservation(
  p_caller_id UUID,
  p_reservation_id UUID,
  p_outcome TEXT,
  p_prompt_tokens INT DEFAULT NULL,
  p_completion_tokens INT DEFAULT NULL,
  p_thinking_tokens INT DEFAULT NULL,
  p_total_tokens INT DEFAULT NULL,
  p_latency_ms INT DEFAULT NULL,
  p_error_code TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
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
    WHEN v_res.caller_role = 'student' THEN v_cfg.student_daily_limit
    ELSE v_cfg.teacher_daily_limit
  END;

  v_is_same_day := (v_res.quota_date = v_cfg.current_quota_date);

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

    v_billable_output_tokens := GREATEST(0, COALESCE(p_completion_tokens, 0))
                              + GREATEST(0, COALESCE(p_thinking_tokens, 0))
                              + v_unaccounted_tokens;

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

  IF v_res.status NOT IN ('RESERVED', 'DISPATCHING') THEN
    v_was_reclaimed := (v_res.status = 'UNCONFIRMED_CONSUMED' AND v_res.error_code = 'STALE_LEASE_EXPIRED');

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

  UPDATE wise_bee_internal.quota_buckets
  SET active_reservations_count = GREATEST(0, active_reservations_count - 1),
      updated_at = v_now
  WHERE user_id = p_caller_id
  RETURNING * INTO v_bucket;

  IF p_outcome = 'RELEASE_PRE_DISPATCH' THEN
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

REVOKE ALL ON FUNCTION public.rpc_wise_bee_finalize_reservation(UUID, UUID, TEXT, INT, INT, INT, INT, INT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_wise_bee_finalize_reservation(UUID, UUID, TEXT, INT, INT, INT, INT, INT, TEXT) TO service_role;

COMMIT;
