// tests/wise_bee_r2_b3a_pglite.test.mjs
// Wise Bee Gemini V1 — R2-B3A Isolated PGlite Test Suite
// Executes 100% in-memory against a real PostgreSQL WASM engine (PGlite).
// REAL_MULTI_SESSION_POSTGRES_VERIFICATION: NOT_TESTED (PGlite In-Memory Only)
// ZERO external database connection, ZERO secret access, ZERO live Gemini API calls.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

import { createDefaultPilotConfig } from '../supabase/functions/wise-bee-assistant/contracts.ts';
import { PostgresRpcWiseBeeQuotaStore } from '../supabase/functions/wise-bee-assistant/stateMachine.ts';

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const TEACHER_ID = '22222222-2222-4222-8222-222222222222';
const DISABLED_TEACHER_ID = '33333333-3333-4333-8333-333333333333';
const STUDENT_ID = '44444444-4444-4444-8444-444444444444';

const BASE_TIME_ISO = new Date().toISOString();
const TODAY_VN_ISO = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
const YESTERDAY_VN_ISO = new Date(Date.now() + 7 * 60 * 60 * 1000 - 24 * 60 * 60 * 1000)
  .toISOString()
  .slice(0, 10);

let passedTests = 0;
async function runTest(name, fn) {
  await fn();
  passedTests += 1;
  console.log(`  PASS [${passedTests}]: ${name}`);
}

console.log('=============================================================================');
console.log('WISE BEE GEMINI V1 — R2-B3A ISOLATED PGLITE RUNTIME TEST SUITE');
console.log('ENVIRONMENT: IN-MEMORY PGLITE ONLY (NO REMOTE DB / NO WINDOWS POSTGRES)');
console.log('=============================================================================\n');

// ----------------------------------------------------------------------------
// BOOTSTRAP IN-MEMORY ENGINE & SCHEMAS (GUARDED)
// ----------------------------------------------------------------------------
if (process.env.CONFIRM_PGLITE_RUN !== 'APPROVED_BY_USER') {
  console.log('🛑 STOP_BEFORE_PGLITE_EXECUTION: PGlite execution is NOT approved in this phase.');
  console.log('Static syntax check only. Aborting runtime engine execution.');
  process.exit(0);
}

const db = new PGlite();

console.log('Bootstrapping in-memory roles and public prerequisites...');
await db.exec(`
  DO $$
  BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
      CREATE ROLE anon;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
      CREATE ROLE authenticated;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN
      CREATE ROLE service_role;
    END IF;
  END
  $$;

  CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT UNIQUE,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'student',
    student_code TEXT UNIQUE,
    is_disabled BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  );

  INSERT INTO public.profiles (id, email, full_name, role, is_disabled) VALUES
    ('${ADMIN_ID}', 'admin@test.edu.vn', 'Quan Tri Vien', 'admin', FALSE),
    ('${TEACHER_ID}', 'teacher@test.edu.vn', 'Giao Vien Toan', 'teacher', FALSE),
    ('${DISABLED_TEACHER_ID}', 'disabled@test.edu.vn', 'Giao Vien Khoa', 'teacher', TRUE),
    ('${STUDENT_ID}', 'student@test.edu.vn', 'Hoc Sinh 6A', 'student', FALSE)
  ON CONFLICT (id) DO NOTHING;
`);

console.log('Loading Schema SQL (Strict Migration Candidate Only)...');
const migrationSqlPath = path.join(
  process.cwd(),
  'supabase',
  'migrations',
  '20261106000001_wise_bee_v1_r2_quota_and_security.sql'
);
if (!fs.existsSync(migrationSqlPath)) {
  throw new Error(
    `SECURITY_GATE_VIOLATION: Migration candidate missing at '${migrationSqlPath}'. Fallback to draft SQL is FORBIDDEN!`
  );
}
const schemaSql = fs.readFileSync(migrationSqlPath, 'utf8');
if (schemaSql.includes('p_now_override')) {
  throw new Error(
    `SECURITY_GATE_VIOLATION: Migration candidate contains forbidden 'p_now_override'!`
  );
}

// Validate 4/2/9 signatures
const hasReserve4 = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.rpc_wise_bee_reserve_quota\s*\(\s*p_caller_id\s+uuid,\s*p_request_id\s+uuid,\s*p_request_issued_at\s+timestamptz,\s*p_estimated_user_input_tokens\s+(?:int|integer)\s*\)/i.test(schemaSql);
const hasDispatch2 = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.rpc_wise_bee_mark_dispatching\s*\(\s*p_caller_id\s+uuid,\s*p_reservation_id\s+uuid\s*\)/i.test(schemaSql);
const hasFinalize9 = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.rpc_wise_bee_finalize_reservation\s*\(\s*p_caller_id\s+uuid,\s*p_reservation_id\s+uuid,\s*p_outcome\s+text,\s*p_prompt_tokens\s+(?:int|integer)(?:\s+DEFAULT\s+NULL)?,\s*p_completion_tokens\s+(?:int|integer)(?:\s+DEFAULT\s+NULL)?,\s*p_thinking_tokens\s+(?:int|integer)(?:\s+DEFAULT\s+NULL)?,\s*p_total_tokens\s+(?:int|integer)(?:\s+DEFAULT\s+NULL)?,\s*p_latency_ms\s+(?:int|integer)(?:\s+DEFAULT\s+NULL)?,\s*p_error_code\s+text(?:\s+DEFAULT\s+NULL)?\s*\)/i.test(schemaSql);

if (!hasReserve4 || !hasDispatch2 || !hasFinalize9) {
  throw new Error(
    `SECURITY_GATE_VIOLATION: Migration candidate missing required 4/2/9 RPC signatures!`
  );
}

await db.exec(schemaSql);

// Enable pilot mode in assistant_config for testing
await db.exec(`
  UPDATE wise_bee_internal.assistant_config
  SET wise_bee_enabled = TRUE,
      production_gate_enabled = TRUE,
      current_quota_date = '${TODAY_VN_ISO}',
      daily_global_requests_used = 0,
      daily_global_cost_micros_used = 0
  WHERE id = 1;
`);

// ----------------------------------------------------------------------------
// TEST SUITE 1: DDL & CATALOG INTEGRITY
// ----------------------------------------------------------------------------
console.log('\nSuite 1: SQL Draft DDL/PLpgSQL & Catalog Verification');

await runTest('1.1 Internal tables exist in wise_bee_internal schema', async () => {
  const res = await db.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'wise_bee_internal'
    ORDER BY table_name;
  `);
  const tableNames = res.rows.map((r) => r.table_name);
  assert.ok(tableNames.includes('assistant_config'));
  assert.ok(tableNames.includes('quota_buckets'));
  assert.ok(tableNames.includes('quota_reservations'));
});

await runTest('1.2 Three SECURITY DEFINER RPCs exist in public schema', async () => {
  const res = await db.query(`
    SELECT routine_name, security_type
    FROM information_schema.routines
    WHERE specific_schema = 'public'
      AND routine_name LIKE 'rpc_wise_bee_%'
    ORDER BY routine_name;
  `);
  const rpcs = new Map(res.rows.map((r) => [r.routine_name, r.security_type]));
  assert.equal(rpcs.get('rpc_wise_bee_reserve_quota'), 'DEFINER');
  assert.equal(rpcs.get('rpc_wise_bee_mark_dispatching'), 'DEFINER');
  assert.equal(rpcs.get('rpc_wise_bee_finalize_reservation'), 'DEFINER');
});

// ----------------------------------------------------------------------------
// TEST SUITE 2: RLS & DIRECT TABLE ACL
// ----------------------------------------------------------------------------
console.log('\nSuite 2: RLS and Direct Table Access Control');

await runTest('2.1 RLS is enabled on all wise_bee_internal tables', async () => {
  const res = await db.query(`
    SELECT relname, relrowsecurity
    FROM pg_class
    JOIN pg_namespace n ON n.oid = pg_class.relnamespace
    WHERE n.nspname = 'wise_bee_internal'
      AND relkind = 'r'
    ORDER BY relname;
  `);
  for (const row of res.rows) {
    assert.equal(row.relrowsecurity, true, `Table ${row.relname} must have RLS enabled`);
  }
});

await runTest('2.2 Direct table privileges are revoked from PUBLIC, anon, authenticated, service_role', async () => {
  const res = await db.query(`
    SELECT table_name, grantee, privilege_type
    FROM information_schema.table_privileges
    WHERE table_schema = 'wise_bee_internal'
      AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role');
  `);
  assert.equal(res.rows.length, 0, 'No direct table privileges should exist for client roles or PUBLIC');
});

// ----------------------------------------------------------------------------
// TEST SUITE 3: RPC EXECUTE PERMISSIONS
// ----------------------------------------------------------------------------
console.log('\nSuite 3: SECURITY DEFINER and RPC Execute Permissions');

await runTest('3.1 Anon and authenticated roles have NO execute privilege on RPCs', async () => {
  const rpcs = [
    'public.rpc_wise_bee_reserve_quota(uuid, uuid, timestamptz, int)',
    'public.rpc_wise_bee_mark_dispatching(uuid, uuid)',
    'public.rpc_wise_bee_finalize_reservation(uuid, uuid, text, int, int, int, int, int, text)',
  ];

  for (const rpc of rpcs) {
    const resAnon = await db.query(`SELECT has_function_privilege('anon', '${rpc}', 'execute') AS priv;`);
    assert.equal(resAnon.rows[0].priv, false, `anon must not execute ${rpc}`);

    const resAuth = await db.query(`SELECT has_function_privilege('authenticated', '${rpc}', 'execute') AS priv;`);
    assert.equal(resAuth.rows[0].priv, false, `authenticated must not execute ${rpc}`);

    const resService = await db.query(`SELECT has_function_privilege('service_role', '${rpc}', 'execute') AS priv;`);
    assert.equal(resService.rows[0].priv, true, `service_role must have execute on ${rpc}`);
  }
});

// ----------------------------------------------------------------------------
// TEST SUITE 4: RESERVE -> DISPATCHING -> COMMIT LIFECYCLE
// ----------------------------------------------------------------------------
console.log('\nSuite 4: Normal Reservation -> Dispatching -> Commit Lifecycle');

let lifecycleReservationId = null;
await runTest('4.1 rpc_wise_bee_reserve_quota successfully reserves quota for valid teacher', async () => {
  const requestId = '40000000-0000-4000-8000-000000000001';
  const res = await db.query(
    `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
    [TEACHER_ID, requestId, BASE_TIME_ISO, 300]
  );
  const data = res.rows[0].result;
  assert.equal(data.allowed, true);
  assert.equal(data.status, 'RESERVED');
  assert.ok(data.reservation_id);
  assert.ok(data.reserved_cost_micros > 0);
  assert.equal(data.daily_used, 1);
  assert.equal(data.daily_remaining, 9);
  lifecycleReservationId = data.reservation_id;
});

await runTest('4.2 rpc_wise_bee_mark_dispatching transitions row to DISPATCHING', async () => {
  const res = await db.query(
    `SELECT public.rpc_wise_bee_mark_dispatching($1, $2) AS result;`,
    [TEACHER_ID, lifecycleReservationId]
  );
  const data = res.rows[0].result;
  assert.equal(data.ok, true);
  assert.equal(data.status, 'DISPATCHING');
  assert.equal(data.outcome_known, true);
  assert.equal(data.verified_still_reserved_pre_dispatch, false);
});

await runTest('4.3 rpc_wise_bee_finalize_reservation COMMIT finalizes row, updates usage, decrements concurrency', async () => {
  const res = await db.query(
    `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
    [TEACHER_ID, lifecycleReservationId, 'COMMIT', 120, 60, 0, 180, 1200, null]
  );
  const data = res.rows[0].result;
  assert.equal(data.ok, true);
  assert.equal(data.status, 'COMMITTED');
  assert.equal(data.cost_anomaly_flag, false);
  assert.equal(data.circuit_breaker_tripped, false);

  // Check database table state directly
  const rowRes = await db.query(
    `SELECT * FROM wise_bee_internal.quota_reservations WHERE reservation_id = $1;`,
    [lifecycleReservationId]
  );
  const row = rowRes.rows[0];
  assert.equal(row.status, 'COMMITTED');
  assert.equal(row.prompt_tokens, 120);
  assert.equal(row.completion_tokens, 60);
  assert.equal(row.total_tokens, 180);

  // Check bucket concurrency decremented
  const bucketRes = await db.query(
    `SELECT active_reservations_count FROM wise_bee_internal.quota_buckets WHERE user_id = $1;`,
    [TEACHER_ID]
  );
  assert.equal(bucketRes.rows[0].active_reservations_count, 0);
});

// ----------------------------------------------------------------------------
// TEST SUITE 5: PRE-DISPATCH RELEASE & REFUND
// ----------------------------------------------------------------------------
console.log('\nSuite 5: Pre-Dispatch Release & Full Quota Refund');

await runTest('5.1 Pre-dispatch release refunds daily request count and cost when not dispatched', async () => {
  const requestId = '50000000-0000-4000-8000-000000000001';
  // 1. Reserve
  const reserveRes = await db.query(
    `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
    [TEACHER_ID, requestId, BASE_TIME_ISO, 300]
  );
  const resId = reserveRes.rows[0].result.reservation_id;
  assert.equal(reserveRes.rows[0].result.daily_used, 2);

  // 2. Finalize with RELEASE_PRE_DISPATCH
  const finalizeRes = await db.query(
    `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
    [TEACHER_ID, resId, 'RELEASE_PRE_DISPATCH', null, null, null, null, 100, 'PRE_DISPATCH_CLIENT_ABORT']
  );
  const data = finalizeRes.rows[0].result;
  assert.equal(data.ok, true);
  assert.equal(data.status, 'RELEASED_PRE_DISPATCH');
  assert.equal(data.daily_used, 1, 'Daily request used must be refunded to 1');
  assert.equal(data.daily_remaining, 9);
});

// ----------------------------------------------------------------------------
// TEST SUITE 6: UNKNOWN DISPATCH OUTCOME (FAIL-CLOSED)
// ----------------------------------------------------------------------------
console.log('\nSuite 6: Unknown Dispatch Outcome (Timeout Fail-Closed)');

await runTest('6.1 UNCONFIRMED_CONSUMED keeps daily request count and reserved cost consumed', async () => {
  const requestId = '60000000-0000-4000-8000-000000000001';
  // 1. Reserve
  const reserveRes = await db.query(
    `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
    [TEACHER_ID, requestId, BASE_TIME_ISO, 300]
  );
  const resId = reserveRes.rows[0].result.reservation_id;

  // 2. Mark Dispatching
  await db.query(`SELECT public.rpc_wise_bee_mark_dispatching($1, $2) AS result;`, [TEACHER_ID, resId]);

  // 3. Finalize with UNCONFIRMED_CONSUMED
  const finalizeRes = await db.query(
    `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
    [TEACHER_ID, resId, 'UNCONFIRMED_CONSUMED', null, null, null, null, 15000, 'UPSTREAM_GATEWAY_TIMEOUT']
  );
  const data = finalizeRes.rows[0].result;
  assert.equal(data.ok, true);
  assert.equal(data.status, 'UNCONFIRMED_CONSUMED');
  assert.equal(data.accounted_cost_micros, data.reserved_cost_micros, 'Reserved cost must be kept consumed');
  assert.equal(data.daily_used, 2, 'Daily request count must NOT be refunded');
});

// ----------------------------------------------------------------------------
// TEST SUITE 7: PROVIDER REJECTED UNBILLED
// ----------------------------------------------------------------------------
console.log('\nSuite 7: Provider Rejected Unbilled (4xx)');

await runTest('7.1 PROVIDER_REJECTED_UNBILLED refunds reserved cost but keeps daily request consumed', async () => {
  const requestId = '70000000-0000-4000-8000-000000000001';
  // 1. Reserve
  const reserveRes = await db.query(
    `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
    [TEACHER_ID, requestId, BASE_TIME_ISO, 300]
  );
  const resId = reserveRes.rows[0].result.reservation_id;

  // 2. Mark Dispatching
  await db.query(`SELECT public.rpc_wise_bee_mark_dispatching($1, $2) AS result;`, [TEACHER_ID, resId]);

  // 3. Finalize with PROVIDER_REJECTED_UNBILLED
  const finalizeRes = await db.query(
    `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
    [TEACHER_ID, resId, 'PROVIDER_REJECTED_UNBILLED', 0, 0, 0, 0, 450, 'PROVIDER_400_BAD_PROMPT']
  );
  const data = finalizeRes.rows[0].result;
  assert.equal(data.ok, true);
  assert.equal(data.status, 'PROVIDER_REJECTED_UNBILLED');
  assert.equal(data.accounted_cost_micros, 0, 'Cost must be refunded to 0');
  assert.equal(data.daily_used, 3, 'Daily request count must remain consumed (anti-abuse)');
});

// ----------------------------------------------------------------------------
// TEST SUITE 8: TIMEOUT & STALE LEASE RECLAMATION
// ----------------------------------------------------------------------------
console.log('\nSuite 8: Timeout & Stale Lease Reclamation');

let staleReservationId = null;
await runTest('8.1 Lease expires after 20s and is reclaimed by mark_dispatching without refund', async () => {
  const requestId = '80000000-0000-4000-8000-000000000001';

  // 1. Reserve
  const reserveRes = await db.query(
    `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
    [TEACHER_ID, requestId, BASE_TIME_ISO, 300]
  );
  staleReservationId = reserveRes.rows[0].result.reservation_id;

  // Simulate stale lease directly in DB
  await db.query(
    `UPDATE wise_bee_internal.quota_reservations
     SET lease_expires_at = pg_catalog.now() - interval '1 second'
     WHERE reservation_id = $1;`,
    [staleReservationId]
  );

  // 2. Attempt mark_dispatching
  const markRes = await db.query(
    `SELECT public.rpc_wise_bee_mark_dispatching($1, $2) AS result;`,
    [TEACHER_ID, staleReservationId]
  );
  const data = markRes.rows[0].result;
  assert.equal(data.ok, false);
  assert.equal(data.error_code, 'DISPATCH_STATE_CONFLICT');
  assert.equal(data.status, 'UNCONFIRMED_CONSUMED');
  assert.equal(data.outcome_known, true);
  assert.equal(data.verified_still_reserved_pre_dispatch, false);

  // Concurrency slot must be decremented
  const bucketRes = await db.query(
    `SELECT active_reservations_count FROM wise_bee_internal.quota_buckets WHERE user_id = $1;`,
    [TEACHER_ID]
  );
  assert.equal(bucketRes.rows[0].active_reservations_count, 0);
});

// ----------------------------------------------------------------------------
// TEST SUITE 9: LATE FINALIZE DOES NOT DOUBLE-DECREMENT CONCURRENCY
// ----------------------------------------------------------------------------
console.log('\nSuite 9: Late Finalize After Stale Lease Reclaim');

await runTest('9.1 Late COMMIT after stale lease expiration updates usage telemetry and never double-decrements concurrency', async () => {
  const finalizeRes = await db.query(
    `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
    [TEACHER_ID, staleReservationId, 'COMMIT', 100, 50, 0, 150, 22000, null]
  );
  const data = finalizeRes.rows[0].result;
  assert.equal(data.ok, true);
  assert.equal(data.late_finalization_after_reclaim, true);
  assert.equal(data.status, 'UNCONFIRMED_CONSUMED');

  // Verify concurrency remains 0 (not negative!)
  const bucketRes = await db.query(
    `SELECT active_reservations_count FROM wise_bee_internal.quota_buckets WHERE user_id = $1;`,
    [TEACHER_ID]
  );
  assert.equal(bucketRes.rows[0].active_reservations_count, 0);
});

// ----------------------------------------------------------------------------
// TEST SUITE 10: TOKEN GAP ANOMALY & CIRCUIT BREAKER
// ----------------------------------------------------------------------------
console.log('\nSuite 10: Token Gap Anomaly & Circuit Breaker Auto-Trip');

await runTest('10.1 UNACCOUNTED_TOKENS_IN_TOTAL_COUNT trips circuit breaker', async () => {
  const requestId = '10000000-0000-4000-8000-000000000001';
  // 1. Reserve
  const reserveRes = await db.query(
    `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
    [ADMIN_ID, requestId, BASE_TIME_ISO, 300]
  );
  const resId = reserveRes.rows[0].result.reservation_id;

  // 2. Mark Dispatching
  await db.query(`SELECT public.rpc_wise_bee_mark_dispatching($1, $2) AS result;`, [ADMIN_ID, resId]);

  // 3. Finalize with total_tokens = 500, but prompt=100, completion=50 (gap of 350 tokens)
  const finalizeRes = await db.query(
    `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
    [ADMIN_ID, resId, 'COMMIT', 100, 50, 0, 500, 1200, null]
  );
  const data = finalizeRes.rows[0].result;
  assert.equal(data.ok, true);
  assert.equal(data.cost_anomaly_flag, true);
  assert.equal(data.circuit_breaker_tripped, true);
  assert.ok(data.anomaly_reason.includes('UNACCOUNTED_TOKENS_IN_TOTAL_COUNT'));

  // Verify assistant_config has circuit_breaker_tripped = TRUE and wise_bee_enabled = FALSE
  const cfgRes = await db.query(`SELECT wise_bee_enabled, circuit_breaker_tripped FROM wise_bee_internal.assistant_config WHERE id = 1;`);
  assert.equal(cfgRes.rows[0].circuit_breaker_tripped, true);
  assert.equal(cfgRes.rows[0].wise_bee_enabled, false);
});

// ----------------------------------------------------------------------------
// TEST SUITE 11: COST OVERRUN & TOKEN CAP BREACH
// ----------------------------------------------------------------------------
console.log('\nSuite 11: Token Cap Breach & Cost Overrun Handling');

await runTest('11.1 Breaching input token cap trips circuit breaker with INPUT_TOKEN_CAP_BREACH', async () => {
  // Re-enable config for this test
  await db.exec(`UPDATE wise_bee_internal.assistant_config SET wise_bee_enabled = TRUE, circuit_breaker_tripped = FALSE WHERE id = 1;`);

  const requestId = '11000000-0000-4000-8000-000000000001';
  const reserveRes = await db.query(
    `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
    [ADMIN_ID, requestId, BASE_TIME_ISO, 300]
  );
  const resId = reserveRes.rows[0].result.reservation_id;

  await db.query(`SELECT public.rpc_wise_bee_mark_dispatching($1, $2) AS result;`, [ADMIN_ID, resId]);

  // prompt_tokens = 3000 exceeds max_total_input_tokens_cap (2000)
  const finalizeRes = await db.query(
    `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
    [ADMIN_ID, resId, 'COMMIT', 3000, 50, 0, 3050, 1500, null]
  );
  const data = finalizeRes.rows[0].result;
  assert.equal(data.cost_anomaly_flag, true);
  assert.equal(data.circuit_breaker_tripped, true);
  assert.ok(data.anomaly_reason.includes('INPUT_TOKEN_CAP_BREACH'));
});

// ----------------------------------------------------------------------------
// TEST SUITE 12: CROSS-MIDNIGHT ROLLOVER (ASIA/HO_CHI_MINH)
// ----------------------------------------------------------------------------
console.log('\nSuite 12: Cross-Midnight Rollover (Asia/Ho_Chi_Minh)');

await runTest('12.1 Reservation created at 23:59:50 VN and finalized at 00:00:10 VN next day does not corrupt new day counters', async () => {
  await db.exec(`UPDATE wise_bee_internal.assistant_config SET wise_bee_enabled = TRUE, circuit_breaker_tripped = FALSE WHERE id = 1;`);

  const tYesterdayIssuedAt = new Date().toISOString();

  const requestId = '12000000-0000-4000-8000-000000000001';
  // 1. Reserve
  const reserveRes = await db.query(
    `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
    [ADMIN_ID, requestId, tYesterdayIssuedAt, 300]
  );
  const resId = reserveRes.rows[0].result.reservation_id;

  // Explicitly simulate yesterday's quota date on reservation + bucket before midnight rollover
  await db.query(
    `UPDATE wise_bee_internal.quota_reservations
     SET quota_date = '${YESTERDAY_VN_ISO}'
     WHERE reservation_id = $1;`,
    [resId]
  );
  await db.query(
    `UPDATE wise_bee_internal.quota_buckets
     SET quota_date = '${YESTERDAY_VN_ISO}'
     WHERE user_id = $1;`,
    [ADMIN_ID]
  );

  // 2. Mark dispatching
  await db.query(`SELECT public.rpc_wise_bee_mark_dispatching($1, $2) AS result;`, [ADMIN_ID, resId]);

  // 3. Finalize today (after midnight rollover)
  const finalizeRes = await db.query(
    `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
    [ADMIN_ID, resId, 'COMMIT', 100, 50, 0, 150, 1500, null]
  );
  const data = finalizeRes.rows[0].result;
  assert.equal(data.ok, true);
  assert.equal(data.daily_used, 0, 'New day counter should start fresh at 0, not corrupted by yesterday');
});

// ----------------------------------------------------------------------------
// TEST SUITE 13: IDEMPOTENCY REPLAY
// ----------------------------------------------------------------------------
console.log('\nSuite 13: Idempotency Replay');

await runTest('13.1 Replaying finalize on already COMMITTED reservation returns idempotent_replay=true without counter changes', async () => {
  const requestId = '13000000-0000-4000-8000-000000000001';
  const tNow = new Date().toISOString();

  // Reserve & dispatch & finalize
  const reserveRes = await db.query(
    `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
    [ADMIN_ID, requestId, tNow, 300]
  );
  const resId = reserveRes.rows[0].result.reservation_id;
  await db.query(`SELECT public.rpc_wise_bee_mark_dispatching($1, $2) AS result;`, [ADMIN_ID, resId]);
  const fin1 = await db.query(
    `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
    [ADMIN_ID, resId, 'COMMIT', 100, 50, 0, 150, 1000, null]
  );
  assert.equal(fin1.rows[0].result.daily_used, 1);

  // Replay finalize
  const fin2 = await db.query(
    `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
    [ADMIN_ID, resId, 'COMMIT', 100, 50, 0, 150, 1000, null]
  );
  const data = fin2.rows[0].result;
  assert.equal(data.ok, true);
  assert.equal(data.idempotent_replay, true);
  assert.equal(data.daily_used, 1, 'Daily used must not increase on replay');
});

// ----------------------------------------------------------------------------
// TEST SUITE 14: TRANSACTION ROLLBACK INTEGRITY
// ----------------------------------------------------------------------------
console.log('\nSuite 14: Transaction Exception Rollback Integrity');

await runTest('14.1 Failed transaction cleanly rolls back without partial DB modification', async () => {
  const countBeforeRes = await db.query(`SELECT COUNT(*) AS count FROM wise_bee_internal.quota_reservations;`);
  const countBefore = Number(countBeforeRes.rows[0].count);

  try {
    await db.exec(`
      BEGIN;
      INSERT INTO wise_bee_internal.quota_reservations (
        request_id, user_id, caller_role, quota_date, status, reserved_cost_micros, lease_expires_at
      ) VALUES (
        gen_random_uuid(), '${ADMIN_ID}', 'admin', CURRENT_DATE, 'RESERVED', 2500, NOW() + INTERVAL '20s'
      );
      -- Trigger intentional exception
      SELECT 1 / 0;
      COMMIT;
    `);
  } catch (_err) {
    // Expected divide by zero
    await db.exec(`ROLLBACK;`);
  }

  const countAfterRes = await db.query(`SELECT COUNT(*) AS count FROM wise_bee_internal.quota_reservations;`);
  const countAfter = Number(countAfterRes.rows[0].count);
  assert.equal(countAfter, countBefore, 'Count must remain identical after rolled-back transaction');
});

// ----------------------------------------------------------------------------
// TEST SUITE 15: POSTGRES_RPC_WISE_BEE_QUOTA_STORE ADAPTER END-TO-END WITH PGLITE
// ----------------------------------------------------------------------------
console.log('\nSuite 15: PostgresRpcWiseBeeQuotaStore Adapter with PGlite Engine');

await runTest('15.1 Adapter communicates end-to-end with PGlite RPCs for full Reserve -> MarkDispatching -> Finalize cycle', async () => {
  const pgliteRpcClient = {
    async rpc(fnName, args) {
      if (fnName === 'rpc_wise_bee_reserve_quota') {
        const res = await db.query(
          `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
          [
            args.p_caller_id,
            args.p_request_id,
            args.p_request_issued_at,
            args.p_estimated_user_input_tokens,
          ]
        );
        return { data: res.rows[0].result, error: null };
      }
      if (fnName === 'rpc_wise_bee_mark_dispatching') {
        const res = await db.query(
          `SELECT public.rpc_wise_bee_mark_dispatching($1, $2) AS result;`,
          [args.p_caller_id, args.p_reservation_id]
        );
        return { data: res.rows[0].result, error: null };
      }
      if (fnName === 'rpc_wise_bee_finalize_reservation') {
        const res = await db.query(
          `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
          [
            args.p_caller_id,
            args.p_reservation_id,
            args.p_outcome,
            args.p_prompt_tokens,
            args.p_completion_tokens,
            args.p_thinking_tokens,
            args.p_total_tokens,
            args.p_latency_ms,
            args.p_error_code,
          ]
        );
        return { data: res.rows[0].result, error: null };
      }
      throw new Error(`UNKNOWN_RPC: ${fnName}`);
    },
  };

  const pilotCfg = createDefaultPilotConfig({ wiseBeeEnabled: true, productionGateEnabled: true });
  const adapterStore = new PostgresRpcWiseBeeQuotaStore(pgliteRpcClient, pilotCfg);

  const tTest = new Date().toISOString();
  const tTestMs = Date.parse(tTest);
  const requestId = '15000000-0000-4000-8000-000000000001';

  // 1. Reserve through adapter
  const reserveRes = await adapterStore.ReserveQuota({
    caller: { callerId: TEACHER_ID, callerRole: 'teacher' },
    requestId,
    requestIssuedAtMs: tTestMs,
    reservedCostMicros: 2500,
    estimatedUserInputTokensUpperBound: 300,
    nowMs: tTestMs,
  });
  assert.equal(reserveRes.allowed, true);
  const reservationId = reserveRes.reservation?.reservationId;
  assert.ok(reservationId);

  // 2. Mark dispatching through adapter
  const markRes = await adapterStore.MarkDispatching({
    callerId: TEACHER_ID,
    reservationId,
    nowMs: tTestMs,
  });
  assert.equal(markRes.ok, true);
  assert.equal(markRes.outcomeKnown, true);

  // 3. Finalize through adapter
  const finalizeRes = await adapterStore.FinalizeReservation({
    callerId: TEACHER_ID,
    reservationId,
    outcome: 'COMMIT',
    verifiedUsage: { promptTokens: 110, completionTokens: 75, thinkingTokens: 0, totalTokens: 185 },
    latencyMs: 1350,
    nowMs: tTestMs,
  });
  assert.equal(finalizeRes.ok, true);
  assert.equal(finalizeRes.reservation?.status, 'COMMITTED');
  assert.equal(finalizeRes.reservation?.costAnomalyFlag, false);
});

console.log(`\n=============================================================================`);
console.log(`ALL ${passedTests} PGLITE RUNTIME POSTGRESQL ENGINE TESTS PASSED!`);
console.log('REAL_MULTI_SESSION_POSTGRES_VERIFICATION: NOT_TESTED (PGlite In-Memory Only)');
console.log('STAGING_MUTATION: NONE | PRODUCTION_MUTATION: NONE | GEMINI_API_CALLED: NO');
console.log(`=============================================================================\n`);
