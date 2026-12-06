-- ============================================================================
-- WISE BEE GEMINI V1 — STAGING READ-ONLY SCHEMA PREFLIGHT
-- File: supabase/tests/wise-bee/staging_readonly_preflight.sql
--
-- SAFETY GUARANTEE:
--   * STRICTLY READ-ONLY (`BEGIN TRANSACTION READ ONLY; ... ROLLBACK;`).
--   * ZERO DDL, ZERO DML, ZERO DATA MUTATION, ZERO SIDE EFFECTS.
--   * Safe to execute directly in Staging Supabase SQL Editor (`rcqgxmcqolxbrahhyxji`).
--   * Never run write migrations before reviewing ALL 5 result sets below.
-- ============================================================================

BEGIN TRANSACTION READ ONLY;

-- ----------------------------------------------------------------------------
-- CHECK 1: Ba bảng nền trong schema `wise_bee_internal` + trạng thái RLS + quyền
-- Expected BEFORE 20261106000001: 0 rows
-- Expected AFTER  20261106000001: 3 tables (assistant_config, quota_buckets, quota_reservations),
--                                 relrowsecurity = true, zero grants for anon/authenticated/public
-- ----------------------------------------------------------------------------
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS force_rls,
  pg_catalog.has_table_privilege('anon', c.oid, 'SELECT') AS anon_can_select,
  pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_can_select,
  pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT') AS service_role_direct_select
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'wise_bee_internal'
  AND c.relkind = 'r'
ORDER BY c.relname;

-- ----------------------------------------------------------------------------
-- CHECK 2: Các hàm RPC Wise Bee hiện có trong `public` + chữ ký + quyền EXECUTE
-- Expected: SECURITY DEFINER = true, search_path = pg_catalog, pg_temp,
--           anon/authenticated EXECUTE = false, service_role EXECUTE = true,
--           ZERO legacy overloads containing `p_now_override`
-- ----------------------------------------------------------------------------
SELECT
  p.proname AS rpc_name,
  pg_catalog.pg_get_function_identity_arguments(p.oid) AS argument_signature,
  p.prosecdef AS is_security_definer,
  p.proconfig AS function_config,
  pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_execute,
  pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_can_execute,
  pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_can_execute
FROM pg_catalog.pg_proc p
JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname LIKE 'rpc_wise_bee_%'
ORDER BY p.proname, argument_signature;

-- ----------------------------------------------------------------------------
-- CHECK 3: Các cột bắt buộc trong `public.profiles` (phụ thuộc của Wise Bee RPCs)
-- Expected: `id` (uuid), `role` (text), `is_disabled` (boolean)
-- ----------------------------------------------------------------------------
SELECT
  column_name,
  data_type,
  is_nullable,
  column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'profiles'
  AND column_name IN ('id', 'role', 'is_disabled')
ORDER BY column_name;

-- ----------------------------------------------------------------------------
-- CHECK 4: Lịch sử migration Wise Bee & kiểm tra ràng buộc `caller_role`
-- Expected: Xác định `20261106000001` và `20261206143000` đã chạy hay chưa
-- ----------------------------------------------------------------------------
SELECT
  'schema_migrations' AS source_check,
  CASE
    WHEN pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NULL THEN
      jsonb_build_object('table_exists', false, 'rows', '[]'::jsonb)
    ELSE
      jsonb_build_object(
        'table_exists', true,
        'rows', COALESCE(
          (
            SELECT jsonb_agg(row_data ORDER BY row_data->>'version')
            FROM (
              SELECT jsonb_build_object(
                'version', (xpath('/row/version/text()', x))[1]::text,
                'name', (xpath('/row/name/text()', x))[1]::text
              ) AS row_data
              FROM unnest(
                xpath(
                  '/table/row',
                  pg_catalog.query_to_xml(
                    'SELECT version::text, COALESCE(name, '''')::text AS name FROM supabase_migrations.schema_migrations WHERE version IN (''20261106000001'', ''20261206143000'') OR name ILIKE ''%wise_bee%'' ORDER BY version',
                    false,
                    false,
                    ''
                  )
                )
              ) AS t(x)
            ) sub
          ),
          '[]'::jsonb
        )
      )
  END AS result_json
UNION ALL
SELECT
  'quota_reservations_caller_role_constraints' AS source_check,
  COALESCE(
    (
      SELECT jsonb_agg(
        jsonb_build_object(
          'constraint_name', con.conname,
          'definition', pg_catalog.pg_get_constraintdef(con.oid)
        )
      )
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
      JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
      WHERE nsp.nspname = 'wise_bee_internal'
        AND rel.relname = 'quota_reservations'
        AND con.contype = 'c'
        AND pg_catalog.pg_get_constraintdef(con.oid) LIKE '%caller_role%'
    ),
    '[]'::jsonb
  ) AS result_json;

-- ----------------------------------------------------------------------------
-- CHECK 5: Cấu hình feature flag & hạn mức hiện tại trong `assistant_config`
-- An toàn tuyệt đối ngay cả khi bảng chưa tồn tại (không báo lỗi 42P01).
-- Expected Fail-Closed: `wise_bee_enabled = false`, `production_gate_enabled = false`
-- ----------------------------------------------------------------------------
SELECT
  pg_catalog.to_regclass('wise_bee_internal.assistant_config') IS NOT NULL AS assistant_config_exists,
  CASE
    WHEN pg_catalog.to_regclass('wise_bee_internal.assistant_config') IS NULL THEN NULL
    ELSE (
      SELECT jsonb_build_object(
        'id', (xpath('/row/id/text()', x))[1]::text,
        'wise_bee_enabled', (xpath('/row/wise_bee_enabled/text()', x))[1]::text,
        'production_gate_enabled', (xpath('/row/production_gate_enabled/text()', x))[1]::text,
        'circuit_breaker_tripped', (xpath('/row/circuit_breaker_tripped/text()', x))[1]::text,
        'allow_admin', (xpath('/row/allow_admin/text()', x))[1]::text,
        'allow_teacher', (xpath('/row/allow_teacher/text()', x))[1]::text,
        'allow_student', (xpath('/row/allow_student/text()', x))[1]::text,
        'admin_daily_limit', (xpath('/row/admin_daily_limit/text()', x))[1]::text,
        'teacher_daily_limit', (xpath('/row/teacher_daily_limit/text()', x))[1]::text,
        'student_daily_limit', (xpath('/row/student_daily_limit/text()', x))[1]::text,
        'allowed_model_id', (xpath('/row/allowed_model_id/text()', x))[1]::text,
        'max_total_input_tokens_cap', (xpath('/row/max_total_input_tokens_cap/text()', x))[1]::text,
        'min_reserved_cost_micros', (xpath('/row/min_reserved_cost_micros/text()', x))[1]::text,
        'daily_global_request_cap', (xpath('/row/daily_global_request_cap/text()', x))[1]::text,
        'daily_global_cost_cap_micros', (xpath('/row/daily_global_cost_cap_micros/text()', x))[1]::text,
        'current_quota_date', (xpath('/row/current_quota_date/text()', x))[1]::text
      )
      FROM unnest(
        xpath(
          '/table/row',
          pg_catalog.query_to_xml(
            'SELECT id, wise_bee_enabled, production_gate_enabled, circuit_breaker_tripped, allow_admin, allow_teacher, allow_student, admin_daily_limit, teacher_daily_limit, student_daily_limit, allowed_model_id, max_total_input_tokens_cap, min_reserved_cost_micros, daily_global_request_cap, daily_global_cost_cap_micros, current_quota_date FROM wise_bee_internal.assistant_config WHERE id = 1',
            false,
            false,
            ''
          )
        )
      ) AS t(x)
      LIMIT 1
    )
  END AS current_runtime_config;

ROLLBACK;
