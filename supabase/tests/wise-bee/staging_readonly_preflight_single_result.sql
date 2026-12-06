-- ============================================================================
-- WISE BEE GEMINI V1 — STAGING READ-ONLY PREFLIGHT (SINGLE-RESULT JSONB REPORT)
-- File: supabase/tests/wise-bee/staging_readonly_preflight_single_result.sql
-- Target Staging Project: rcqgxmcqolxbrahhyxji
--
-- SAFETY GUARANTEE:
--   * STRICTLY READ-ONLY (`BEGIN TRANSACTION READ ONLY; ... ROLLBACK;`).
--   * ZERO DDL, ZERO DML, ZERO write RPC calls, ZERO side effects.
--   * Returns ONE single result table (6 rows: CHECK_1..CHECK_5 + ASSESSMENT)
--     so Supabase SQL Editor displays and exports ALL checks in a single CSV/JSON.
--   * Compatible with PostgreSQL 15/16 (Supabase) and PGlite (PostgreSQL WASM).
-- ============================================================================

BEGIN TRANSACTION READ ONLY;

WITH
check_1_tables AS (
  SELECT
    EXISTS (
      SELECT 1
      FROM pg_catalog.pg_namespace
      WHERE nspname = 'wise_bee_internal'
    ) AS schema_exists,
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'schema_name', n.nspname,
            'table_name', c.relname,
            'rls_enabled', c.relrowsecurity,
            'force_rls', c.relforcerowsecurity,
            'anon_can_select', pg_catalog.has_table_privilege('anon', c.oid, 'SELECT'),
            'auth_can_select', pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT'),
            'service_role_direct_select', pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT')
          )
          ORDER BY c.relname
        )
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'wise_bee_internal'
          AND c.relkind = 'r'
      ),
      '[]'::jsonb
    ) AS tables,
    COALESCE(
      (
        SELECT jsonb_agg(expected_tbl ORDER BY expected_tbl)
        FROM unnest(ARRAY['assistant_config', 'quota_buckets', 'quota_reservations']) AS expected_tbl
        WHERE NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'wise_bee_internal'
            AND c.relkind = 'r'
            AND c.relname = expected_tbl
        )
      ),
      '[]'::jsonb
    ) AS missing_base_tables
),
check_1_payload AS (
  SELECT
    jsonb_build_object(
      'schema_exists', schema_exists,
      'schema_anon_usage', CASE WHEN schema_exists THEN pg_catalog.has_schema_privilege('anon', 'wise_bee_internal', 'USAGE') ELSE FALSE END,
      'schema_auth_usage', CASE WHEN schema_exists THEN pg_catalog.has_schema_privilege('authenticated', 'wise_bee_internal', 'USAGE') ELSE FALSE END,
      'schema_service_role_usage', CASE WHEN schema_exists THEN pg_catalog.has_schema_privilege('service_role', 'wise_bee_internal', 'USAGE') ELSE FALSE END,
      'tables', tables,
      'missing_base_tables', missing_base_tables,
      'all_3_base_tables_present_and_hardened', (
        schema_exists
        AND jsonb_array_length(missing_base_tables) = 0
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(tables) AS t
          WHERE (t->>'rls_enabled')::boolean IS DISTINCT FROM TRUE
             OR (t->>'anon_can_select')::boolean = TRUE
             OR (t->>'auth_can_select')::boolean = TRUE
             OR (t->>'service_role_direct_select')::boolean = TRUE
        )
      )
    ) AS data
  FROM check_1_tables
),
check_2_rpcs_raw AS (
  SELECT
    p.proname AS rpc_name,
    pg_catalog.pg_get_function_identity_arguments(p.oid) AS argument_signature,
    p.prosecdef AS is_security_definer,
    COALESCE(to_jsonb(p.proconfig), '[]'::jsonb) AS function_config,
    pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_execute,
    pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_can_execute,
    pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_can_execute,
    (pg_catalog.pg_get_function_identity_arguments(p.oid) ILIKE '%p_now_override%') AS has_p_now_override,
    (p.pronargs) AS arg_count
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname LIKE 'rpc_wise_bee_%'
),
check_2_payload AS (
  SELECT
    jsonb_build_object(
      'rpcs', COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'rpc_name', rpc_name,
              'arg_count', arg_count,
              'argument_signature', argument_signature,
              'is_security_definer', is_security_definer,
              'function_config', function_config,
              'anon_can_execute', anon_can_execute,
              'auth_can_execute', auth_can_execute,
              'service_role_can_execute', service_role_can_execute,
              'has_p_now_override', has_p_now_override
            )
            ORDER BY rpc_name, argument_signature
          )
          FROM check_2_rpcs_raw
        ),
        '[]'::jsonb
      ),
      'has_base_reserve_4arg', EXISTS (
        SELECT 1 FROM check_2_rpcs_raw
        WHERE rpc_name = 'rpc_wise_bee_reserve_quota' AND arg_count = 4
      ),
      'has_base_dispatch_2arg', EXISTS (
        SELECT 1 FROM check_2_rpcs_raw
        WHERE rpc_name = 'rpc_wise_bee_mark_dispatching' AND arg_count = 2
      ),
      'has_base_finalize_9arg', EXISTS (
        SELECT 1 FROM check_2_rpcs_raw
        WHERE rpc_name = 'rpc_wise_bee_finalize_reservation' AND arg_count = 9
      ),
      'has_phase1_runtime_config_rpc', EXISTS (
        SELECT 1 FROM check_2_rpcs_raw
        WHERE rpc_name = 'rpc_wise_bee_get_runtime_config' AND arg_count = 0
      ),
      'has_legacy_or_duplicate_overloads', (
        EXISTS (SELECT 1 FROM check_2_rpcs_raw WHERE has_p_now_override = TRUE)
        OR EXISTS (
          SELECT 1
          FROM check_2_rpcs_raw
          GROUP BY rpc_name
          HAVING COUNT(*) > 1
        )
      ),
      'all_rpcs_least_privilege_hardened', (
        (SELECT COUNT(*) FROM check_2_rpcs_raw) > 0
        AND NOT EXISTS (
          SELECT 1 FROM check_2_rpcs_raw
          WHERE is_security_definer IS DISTINCT FROM TRUE
             OR anon_can_execute = TRUE
             OR auth_can_execute = TRUE
             OR service_role_can_execute IS DISTINCT FROM TRUE
             OR NOT (function_config @> '["search_path=pg_catalog, pg_temp"]'::jsonb)
        )
      )
    ) AS data
),
check_3_profiles_raw AS (
  SELECT
    column_name,
    data_type,
    is_nullable,
    column_default
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'profiles'
    AND column_name IN ('id', 'role', 'is_disabled')
),
check_3_payload AS (
  SELECT
    jsonb_build_object(
      'profiles_table_exists', (pg_catalog.to_regclass('public.profiles') IS NOT NULL),
      'columns', COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'column_name', column_name,
              'data_type', data_type,
              'is_nullable', is_nullable,
              'column_default', column_default
            )
            ORDER BY column_name
          )
          FROM check_3_profiles_raw
        ),
        '[]'::jsonb
      ),
      'missing_required_columns', COALESCE(
        (
          SELECT jsonb_agg(req_col ORDER BY req_col)
          FROM unnest(ARRAY['id', 'is_disabled', 'role']) AS req_col
          WHERE NOT EXISTS (
            SELECT 1 FROM check_3_profiles_raw WHERE column_name = req_col
          )
        ),
        '[]'::jsonb
      )
    ) AS data
),
check_4_migrations AS (
  SELECT
    (pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL) AS schema_migrations_table_exists,
    CASE
      WHEN pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NULL THEN '[]'::jsonb
      ELSE COALESCE(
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
    END AS migration_rows,
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'constraint_name', con.conname,
            'definition', pg_catalog.pg_get_constraintdef(con.oid)
          )
          ORDER BY con.conname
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
    ) AS caller_role_constraints
),
check_4_payload AS (
  SELECT
    jsonb_build_object(
      'schema_migrations_table_exists', schema_migrations_table_exists,
      'wise_bee_migrations', migration_rows,
      'recorded_20261106000001', EXISTS (
        SELECT 1 FROM jsonb_array_elements(migration_rows) AS m
        WHERE m->>'version' = '20261106000001'
      ),
      'recorded_20261206143000', EXISTS (
        SELECT 1 FROM jsonb_array_elements(migration_rows) AS m
        WHERE m->>'version' = '20261206143000'
      ),
      'caller_role_constraints', caller_role_constraints,
      'caller_role_allows_student', EXISTS (
        SELECT 1 FROM jsonb_array_elements(caller_role_constraints) AS c
        WHERE c->>'definition' LIKE '%student%'
      )
    ) AS data
  FROM check_4_migrations
),
check_5_payload AS (
  SELECT
    jsonb_build_object(
      'assistant_config_exists', (pg_catalog.to_regclass('wise_bee_internal.assistant_config') IS NOT NULL),
      'config_row', CASE
        WHEN pg_catalog.to_regclass('wise_bee_internal.assistant_config') IS NULL THEN NULL
        ELSE (
          SELECT jsonb_build_object(
            'id', (xpath('/row/id/text()', x))[1]::text,
            'wise_bee_enabled', ((xpath('/row/wise_bee_enabled/text()', x))[1]::text = 'true'),
            'production_gate_enabled', ((xpath('/row/production_gate_enabled/text()', x))[1]::text = 'true'),
            'circuit_breaker_tripped', ((xpath('/row/circuit_breaker_tripped/text()', x))[1]::text = 'true'),
            'allow_admin', ((xpath('/row/allow_admin/text()', x))[1]::text = 'true'),
            'allow_teacher', ((xpath('/row/allow_teacher/text()', x))[1]::text = 'true'),
            'allow_student', ((xpath('/row/allow_student/text()', x))[1]::text = 'true'),
            'admin_daily_limit', ((xpath('/row/admin_daily_limit/text()', x))[1]::text)::int,
            'teacher_daily_limit', ((xpath('/row/teacher_daily_limit/text()', x))[1]::text)::int,
            'student_daily_limit', ((xpath('/row/student_daily_limit/text()', x))[1]::text)::int,
            'allowed_model_id', (xpath('/row/allowed_model_id/text()', x))[1]::text,
            'max_total_input_tokens_cap', ((xpath('/row/max_total_input_tokens_cap/text()', x))[1]::text)::int,
            'min_reserved_cost_micros', ((xpath('/row/min_reserved_cost_micros/text()', x))[1]::text)::bigint,
            'daily_global_request_cap', ((xpath('/row/daily_global_request_cap/text()', x))[1]::text)::int,
            'daily_global_cost_cap_micros', ((xpath('/row/daily_global_cost_cap_micros/text()', x))[1]::text)::bigint,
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
      END
    ) AS data
),
assessment_payload AS (
  SELECT
    jsonb_build_object(
      'profiles_ready', (
        (c3.data->>'profiles_table_exists')::boolean = TRUE
        AND jsonb_array_length(c3.data->'missing_required_columns') = 0
      ),
      'base_20261106000001_objects_complete', (
        (c1.data->>'all_3_base_tables_present_and_hardened')::boolean = TRUE
        AND (c2.data->>'has_base_reserve_4arg')::boolean = TRUE
        AND (c2.data->>'has_base_dispatch_2arg')::boolean = TRUE
        AND (c2.data->>'has_base_finalize_9arg')::boolean = TRUE
        AND (c2.data->>'has_legacy_or_duplicate_overloads')::boolean = FALSE
        AND (c2.data->>'all_rpcs_least_privilege_hardened')::boolean = TRUE
        AND (c5.data->>'assistant_config_exists')::boolean = TRUE
        AND (c5.data->'config_row') IS NOT NULL
      ),
      'base_20261106000001_recorded_in_schema_migrations', (c4.data->>'recorded_20261106000001')::boolean,
      'phase1_20261206143000_applied', (
        (c2.data->>'has_phase1_runtime_config_rpc')::boolean = TRUE
        AND (c4.data->>'caller_role_allows_student')::boolean = TRUE
        AND COALESCE((c5.data->'config_row'->>'allow_student')::boolean, FALSE) = TRUE
        AND COALESCE((c5.data->'config_row'->>'student_daily_limit')::int, -1) = 5
        AND COALESCE((c5.data->'config_row'->>'teacher_daily_limit')::int, -1) = 20
        AND COALESCE((c5.data->'config_row'->>'admin_daily_limit')::int, -1) = 30
      ),
      'phase1_20261206143000_recorded_in_schema_migrations', (c4.data->>'recorded_20261206143000')::boolean,
      'fail_closed_gates_still_off', (
        COALESCE((c5.data->'config_row'->>'wise_bee_enabled')::boolean, FALSE) = FALSE
        AND COALESCE((c5.data->'config_row'->>'production_gate_enabled')::boolean, FALSE) = FALSE
      ),
      'recommended_migration_action', CASE
        WHEN (c3.data->>'profiles_table_exists')::boolean IS DISTINCT FROM TRUE
          OR jsonb_array_length(c3.data->'missing_required_columns') > 0
          THEN 'BLOCKED_MISSING_PROFILES_COLUMNS'
        WHEN (c1.data->>'schema_exists')::boolean = FALSE
          AND jsonb_array_length(c2.data->'rpcs') = 0
          THEN 'APPLY_BOTH_20261106000001_AND_20261206143000'
        WHEN (c1.data->>'all_3_base_tables_present_and_hardened')::boolean = TRUE
          AND (c2.data->>'has_base_reserve_4arg')::boolean = TRUE
          AND (c2.data->>'has_base_dispatch_2arg')::boolean = TRUE
          AND (c2.data->>'has_base_finalize_9arg')::boolean = TRUE
          AND (c2.data->>'has_legacy_or_duplicate_overloads')::boolean = FALSE
          AND (c2.data->>'all_rpcs_least_privilege_hardened')::boolean = TRUE
          AND (c2.data->>'has_phase1_runtime_config_rpc')::boolean = FALSE
          AND (c4.data->>'caller_role_allows_student')::boolean = FALSE
          THEN 'BASE_20261106000001_COMPLETE_APPLY_ONLY_20261206143000'
        WHEN (c1.data->>'all_3_base_tables_present_and_hardened')::boolean = TRUE
          AND (c2.data->>'has_phase1_runtime_config_rpc')::boolean = TRUE
          AND (c4.data->>'caller_role_allows_student')::boolean = TRUE
          AND (c2.data->>'has_legacy_or_duplicate_overloads')::boolean = FALSE
          AND (c2.data->>'all_rpcs_least_privilege_hardened')::boolean = TRUE
          AND COALESCE((c5.data->'config_row'->>'student_daily_limit')::int, -1) = 5
          THEN 'BOTH_MIGRATIONS_ALREADY_APPLIED'
        ELSE 'MANUAL_REVIEW_REQUIRED_PARTIAL_OR_SCHEMA_DRIFT'
      END
    ) AS data
  FROM check_1_payload c1
  CROSS JOIN check_2_payload c2
  CROSS JOIN check_3_payload c3
  CROSS JOIN check_4_payload c4
  CROSS JOIN check_5_payload c5
)
SELECT check_order, check_group, result_json
FROM (
  SELECT 1 AS check_order, 'CHECK_1_TABLES_AND_RLS' AS check_group, data AS result_json FROM check_1_payload
  UNION ALL
  SELECT 2 AS check_order, 'CHECK_2_RPCS_AND_PRIVILEGES' AS check_group, data AS result_json FROM check_2_payload
  UNION ALL
  SELECT 3 AS check_order, 'CHECK_3_PROFILES_COLUMNS' AS check_group, data AS result_json FROM check_3_payload
  UNION ALL
  SELECT 4 AS check_order, 'CHECK_4_MIGRATIONS_AND_CONSTRAINTS' AS check_group, data AS result_json FROM check_4_payload
  UNION ALL
  SELECT 5 AS check_order, 'CHECK_5_RUNTIME_CONFIG' AS check_group, data AS result_json FROM check_5_payload
  UNION ALL
  SELECT 6 AS check_order, 'OVERALL_MIGRATION_ASSESSMENT' AS check_group, data AS result_json FROM assessment_payload
) report
ORDER BY check_order ASC;

ROLLBACK;
