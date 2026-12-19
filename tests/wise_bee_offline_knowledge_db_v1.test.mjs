import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import pg from 'pg';

const { Pool } = pg;

// ============================================================================
// WISE BEE OFFLINE KNOWLEDGE V1 — PHASE 5B CROSS-PLATFORM POSTGRESQL TEST SUITE
// * Supports BOTH:
//   1. Windows Local Ephemeral PostgreSQL 17 (or 16 via WISE_BEE_LOCAL_PG_BIN)
//   2. Linux CI Isolated PostgreSQL 16 via WISE_BEE_CI_POSTGRES_URL (fail-closed)
// * Strict Remote Database Guard:
//   - Loopback ONLY (127.0.0.1 / localhost)
//   - High ephemeral port ONLY (>= 55000; rejects 5432 / 6543)
//   - Dedicated DB name ONLY (`wise_bee_offline_knowledge_ephemeral_db`)
//   - Rejects Supabase URLs, known project refs, and non-loopback hosts
//   - NEVER logs passwords or raw connection strings
// * ZERO remote DB calls, ZERO external AI APIs, ZERO real student data
// ============================================================================

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const ALLOWED_ISOLATED_DB_NAME = 'wise_bee_offline_knowledge_ephemeral_db';
const FORBIDDEN_PROJECT_REFS = Object.freeze([
  'rcqgxmcqolxbrahhyxji',
  'nddimmxpymipalpxlops',
  'szptvqkoiphrhlionfoh',
]);

const R2_GEMINI_MIGRATION = path.join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20261106000001_wise_bee_v1_r2_quota_and_security.sql'
);
const PHASE1_GEMINI_MIGRATION = path.join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20261206143000_wise_bee_v1_student_and_quota_update.sql'
);
const OFFLINE_KNOWLEDGE_MIGRATION = path.join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20261219140000_wise_bee_offline_knowledge_v1.sql'
);
const DRAFT_SEED_50_SQL = path.join(
  REPO_ROOT,
  'supabase',
  'seeds',
  'wise_bee_knowledge_v1_draft_seed_50.sql'
);

// Synthetic test UUIDs (NEVER real user/student data)
const IDS = Object.freeze({
  ADMIN_1: '10000000-0000-4000-8000-000000000001',
  TEACHER_A: '20000000-0000-4000-8000-000000000001',
  TEACHER_B: '20000000-0000-4000-8000-000000000002',
  STUDENT_3A: '30000000-0000-4000-8000-000000000001',
  STUDENT_5A: '30000000-0000-4000-8000-000000000002',
  DISABLED_ADMIN: '40000000-0000-4000-8000-000000000001',
  CLASS_3A: '50000000-0000-4000-8000-000000000001',
  CLASS_3B: '50000000-0000-4000-8000-000000000002',
  CLASS_5A: '50000000-0000-4000-8000-000000000003',
});

/**
 * Fail-closed validator for isolated PostgreSQL connection URLs.
 * Never includes credentials or raw connection strings in thrown error messages.
 */
export function validateSafeIsolatedPostgresUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('REMOTE_DB_GUARD_BLOCKED: Missing isolated PostgreSQL URL');
  }

  const trimmed = rawUrl.trim();
  const lower = trimmed.toLowerCase();

  for (const ref of FORBIDDEN_PROJECT_REFS) {
    if (lower.includes(ref)) {
      throw new Error('REMOTE_DB_GUARD_BLOCKED: Supabase Staging/Production project ref is strictly forbidden');
    }
  }
  if (lower.includes('supabase.co') || lower.includes('supabase.com') || lower.includes('pooler.')) {
    throw new Error('REMOTE_DB_GUARD_BLOCKED: Remote/Supabase PostgreSQL host is strictly forbidden');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('REMOTE_DB_GUARD_BLOCKED: Malformed PostgreSQL URL');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(`REMOTE_DB_GUARD_BLOCKED: Unsupported protocol "${parsed.protocol}"`);
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error(`REMOTE_DB_GUARD_BLOCKED: Non-loopback host "${host}" is strictly forbidden`);
  }

  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 55000 || port > 65535) {
    throw new Error(`REMOTE_DB_GUARD_BLOCKED: Port "${parsed.port || '(default)'}" rejected; ephemeral port must be 55000..65535`);
  }

  const dbName = parsed.pathname.replace(/^\/+/, '');
  if (dbName !== ALLOWED_ISOLATED_DB_NAME) {
    throw new Error(
      `REMOTE_DB_GUARD_BLOCKED: Database "${dbName || '(empty)'}" rejected; must be "${ALLOWED_ISOLATED_DB_NAME}"`
    );
  }

  return {
    safeTargetLabel: `${host}:${port}/${dbName}`,
    host,
    port,
    dbName,
    connectionString: trimmed,
  };
}

let pool = null;
let tempRoot = null;
let dataDir = null;
let pgLogFile = null;
let pgCtlExe = null;
let activeTargetLabel = '';

function findFreeHighPort() {
  return new Promise((resolve, reject) => {
    const tryListen = (attempt) => {
      if (attempt > 30) {
        reject(new Error('Unable to allocate free ephemeral port >= 55000'));
        return;
      }
      const candidate = 55500 + Math.floor(Math.random() * 4000);
      const srv = net.createServer();
      srv.unref();
      srv.on('error', () => tryListen(attempt + 1));
      srv.listen(candidate, '127.0.0.1', () => {
        srv.close(() => resolve(candidate));
      });
    };
    tryListen(0);
  });
}

async function execSql(sql) {
  return pool.query(sql);
}

async function execSqlFile(filePath) {
  const sql = fs.readFileSync(filePath, 'utf8');
  await pool.query(sql);
}

async function queryScalar(sql) {
  const res = await pool.query(sql);
  assert.ok(res.rows.length >= 1, `Expected at least 1 row for: ${sql}`);
  const firstVal = Object.values(res.rows[0])[0];
  return firstVal;
}

async function callServerRpc(selectExpr) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE service_role');
    const res = await client.query(`SELECT (${selectExpr}) AS payload`);
    await client.query('COMMIT');
    const val = res.rows[0]?.payload;
    return typeof val === 'string' ? JSON.parse(val) : val;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

async function expectDeniedAsRole(role, uid, innerSql) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL ROLE ${role}`);
    await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
    await client.query(innerSql);
    await client.query('COMMIT');
    assert.fail(`Expected permission/constraint error for role=${role} on: ${innerSql}`);
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    if (err && err.code === 'ERR_ASSERTION') throw err;
    return String(err?.message || err);
  } finally {
    client.release();
  }
}

async function expectSqlError(sql) {
  const client = await pool.connect();
  try {
    await client.query(sql);
    assert.fail(`Expected SQL error for: ${sql}`);
  } catch (err) {
    if (err && err.code === 'ERR_ASSERTION') throw err;
    return String(err?.message || err);
  } finally {
    client.release();
  }
}

const BOOTSTRAP_SUPABASE_SQL = `
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN;
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), '')::UUID;
$$;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'teacher', 'student')),
  grade_level INT,
  is_disabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.classes (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  teacher_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.class_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.profiles (id, full_name, role, grade_level, is_disabled) VALUES
  ('${IDS.ADMIN_1}', 'Synthetic Admin', 'admin', NULL, FALSE),
  ('${IDS.TEACHER_A}', 'Synthetic Teacher A', 'teacher', NULL, FALSE),
  ('${IDS.TEACHER_B}', 'Synthetic Teacher B', 'teacher', NULL, FALSE),
  ('${IDS.STUDENT_3A}', 'Synthetic Student 3A', 'student', 3, FALSE),
  ('${IDS.STUDENT_5A}', 'Synthetic Student 5A', 'student', 5, FALSE),
  ('${IDS.DISABLED_ADMIN}', 'Disabled Admin', 'admin', NULL, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.classes (id, name, teacher_id) VALUES
  ('${IDS.CLASS_3A}', 'Synthetic Class 3A', '${IDS.TEACHER_A}'),
  ('${IDS.CLASS_3B}', 'Synthetic Class 3B', '${IDS.TEACHER_B}'),
  ('${IDS.CLASS_5A}', 'Synthetic Class 5A', '${IDS.TEACHER_B}')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.class_members (class_id, student_id, is_active) VALUES
  ('${IDS.CLASS_3A}', '${IDS.STUDENT_3A}', TRUE),
  ('${IDS.CLASS_5A}', '${IDS.STUDENT_5A}', TRUE);

COMMIT;
`;

describe('Wise Bee Offline Knowledge V1 — Phase 5B Cross-Platform Isolated PostgreSQL Suite', () => {
  before(async () => {
    const ciUrl = process.env.WISE_BEE_CI_POSTGRES_URL;
    let validated;

    if (ciUrl && ciUrl.trim()) {
      // Mode B: Linux CI (or validated isolated loopback PostgreSQL URL)
      validated = validateSafeIsolatedPostgresUrl(ciUrl);
    } else {
      // Mode A: Windows local ephemeral PostgreSQL 17 (or 16 via WISE_BEE_LOCAL_PG_BIN)
      if (process.platform !== 'win32') {
        throw new Error(
          'FAIL_CLOSED: On non-Windows hosts, WISE_BEE_CI_POSTGRES_URL must be explicitly provided pointing to an isolated loopback test database.'
        );
      }
      const pgBinDir = process.env.WISE_BEE_LOCAL_PG_BIN || 'C:\\Program Files\\PostgreSQL\\17\\bin';
      const initdbExe = path.join(pgBinDir, 'initdb.exe');
      pgCtlExe = path.join(pgBinDir, 'pg_ctl.exe');
      const psqlExe = path.join(pgBinDir, 'psql.exe');

      assert.ok(fs.existsSync(initdbExe), `Local PostgreSQL initdb.exe not found at ${initdbExe}`);
      assert.ok(fs.existsSync(pgCtlExe), `Local PostgreSQL pg_ctl.exe not found at ${pgCtlExe}`);
      assert.ok(fs.existsSync(psqlExe), `Local PostgreSQL psql.exe not found at ${psqlExe}`);

      const pgPort = await findFreeHighPort();
      tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wbk-pg-'));
      dataDir = path.join(tempRoot, 'pgdata');
      pgLogFile = path.join(tempRoot, 'pg.log');

      const initRes = spawnSync(
        initdbExe,
        ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'],
        { encoding: 'utf8' }
      );
      assert.equal(initRes.status, 0, `initdb failed: ${initRes.stderr}`);

      const startRes = spawnSync(
        pgCtlExe,
        ['-D', dataDir, '-l', pgLogFile, '-o', `-p ${pgPort} -c listen_addresses=127.0.0.1`, 'start', '-w'],
        { stdio: 'ignore' }
      );
      const pgLogText = fs.existsSync(pgLogFile) ? fs.readFileSync(pgLogFile, 'utf8') : '';
      assert.equal(startRes.status, 0, `pg_ctl start failed (status=${startRes.status}):\n${pgLogText}`);

      // Create dedicated isolated database inside ephemeral cluster
      const createDbRes = spawnSync(
        psqlExe,
        ['-h', '127.0.0.1', '-p', String(pgPort), '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', `CREATE DATABASE ${ALLOWED_ISOLATED_DB_NAME} ENCODING 'UTF8';`],
        { encoding: 'utf8' }
      );
      assert.equal(createDbRes.status, 0, `CREATE DATABASE failed: ${createDbRes.stderr}`);

      validated = validateSafeIsolatedPostgresUrl(
        `postgresql://postgres@127.0.0.1:${pgPort}/${ALLOWED_ISOLATED_DB_NAME}`
      );
    }

    activeTargetLabel = validated.safeTargetLabel;
    pool = new Pool({
      connectionString: validated.connectionString,
      max: 10,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
    });

    // Double-check live server identity matches isolated database (fail-closed)
    const liveDb = await queryScalar(`SELECT current_database();`);
    assert.equal(liveDb, ALLOWED_ISOLATED_DB_NAME, `Refusing to run against unexpected database: ${liveDb}`);

    // Bootstrap synthetic Supabase roles + core school tables
    await execSql(BOOTSTRAP_SUPABASE_SQL);
    // Apply existing Wise Bee Gemini migrations first to verify 100% additive coexistence
    await execSqlFile(R2_GEMINI_MIGRATION);
    await execSqlFile(PHASE1_GEMINI_MIGRATION);
    // Apply NEW Offline Knowledge migration (and verify idempotency via 2nd run)
    await execSqlFile(OFFLINE_KNOWLEDGE_MIGRATION);
    await execSqlFile(OFFLINE_KNOWLEDGE_MIGRATION);
  });

  after(async () => {
    if (pool) {
      try { await pool.end(); } catch { /* ignore */ }
    }
    if (dataDir && pgCtlExe && fs.existsSync(dataDir)) {
      spawnSync(pgCtlExe, ['-D', dataDir, '-m', 'fast', 'stop', '-w'], { stdio: 'ignore' });
    }
    if (tempRoot && fs.existsSync(tempRoot)) {
      try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });

  it('DB-0: Remote Database Guard strictly rejects Supabase, remote hosts, port 5432, wrong DB names & redacts passwords', () => {
    const secretPw = 'SUPER_SECRET_PASSWORD_DO_NOT_LEAK_999';
    const unsafeUrls = [
      `postgresql://postgres:${secretPw}@db.rcqgxmcqolxbrahhyxji.supabase.co:5432/postgres`,
      `postgresql://postgres:${secretPw}@db.nddimmxpymipalpxlops.supabase.co:5432/postgres`,
      `postgresql://postgres:${secretPw}@db.szptvqkoiphrhlionfoh.supabase.co:5432/postgres`,
      `postgresql://user:${secretPw}@aws-0-ap-southeast-1.pooler.supabase.com:6543/${ALLOWED_ISOLATED_DB_NAME}`,
      `postgresql://user:${secretPw}@10.0.0.15:55432/${ALLOWED_ISOLATED_DB_NAME}`,
      `postgresql://user:${secretPw}@127.0.0.1:5432/${ALLOWED_ISOLATED_DB_NAME}`,
      `postgresql://user:${secretPw}@127.0.0.1:55432/wise_bee_r2_concurrency_ephemeral_db`,
      `postgresql://user:${secretPw}@127.0.0.1:55432/postgres`,
      'https://rcqgxmcqolxbrahhyxji.supabase.co',
      '',
    ];

    for (const badUrl of unsafeUrls) {
      let caught = null;
      try {
        validateSafeIsolatedPostgresUrl(badUrl);
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, 'Unsafe database URL MUST be rejected fail-closed');
      assert.match(caught.message, /^REMOTE_DB_GUARD_BLOCKED:/);
      assert.equal(caught.message.includes(secretPw), false, 'Error message MUST NEVER leak password');
    }

    const okParsed = validateSafeIsolatedPostgresUrl(
      `postgresql://wise_bee_ephemeral_admin:${secretPw}@127.0.0.1:55432/${ALLOWED_ISOLATED_DB_NAME}`
    );
    assert.equal(okParsed.safeTargetLabel, `127.0.0.1:55432/${ALLOWED_ISOLATED_DB_NAME}`);
    assert.equal(okParsed.safeTargetLabel.includes(secretPw), false);
    assert.ok(activeTargetLabel.endsWith(`/${ALLOWED_ISOLATED_DB_NAME}`));
  });

  it('DB-1: Additive coexistence, independent schema, ALL gates default OFF, zero auto-seed, constraints & pinned search_path', async () => {
    const geminiRow = await queryScalar(
      `SELECT wise_bee_enabled || '|' || production_gate_enabled || '|' || admin_daily_limit || '|' || teacher_daily_limit || '|' || student_daily_limit FROM wise_bee_internal.assistant_config WHERE id = 1;`
    );
    assert.equal(geminiRow, 'false|false|30|20|5');

    const offlineRow = await queryScalar(
      `SELECT offline_knowledge_enabled || '|' || allow_admin || '|' || allow_teacher || '|' || allow_student FROM wise_bee_knowledge_internal.knowledge_config WHERE id = 1;`
    );
    assert.equal(offlineRow, 'false|false|false|false');

    const entryCountBeforeSeed = Number(
      await queryScalar(`SELECT COUNT(*) FROM wise_bee_knowledge_internal.knowledge_entries;`)
    );
    assert.equal(entryCountBeforeSeed, 0);

    const errScope1 = await expectSqlError(
      `INSERT INTO wise_bee_knowledge_internal.knowledge_entries (knowledge_code, subject, grade_level, topic, scope_type, class_id, canonical_question, keywords, answer_markdown, source_citation) VALUES ('BAD-01', 'toan', 3, 'Test', 'school', '${IDS.CLASS_3A}', 'Q?', ARRAY['k'], 'Answer text', 'Source');`
    );
    assert.match(errScope1, /chk_wbk_scope_class/);

    const errPub = await expectSqlError(
      `INSERT INTO wise_bee_knowledge_internal.knowledge_entries (knowledge_code, subject, grade_level, topic, scope_type, class_id, canonical_question, keywords, answer_markdown, source_citation, status) VALUES ('BAD-03', 'toan', 3, 'Test', 'school', NULL, 'Q?', ARRAY['k'], 'Answer text', 'Source', 'published');`
    );
    assert.match(errPub, /chk_wbk_published_has_approval/);

    const badSearchPathCount = Number(
      await queryScalar(`
        SELECT COUNT(*)
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE (
          (n.nspname = 'public' AND p.proname LIKE 'rpc_wbk_%')
          OR n.nspname = 'wise_bee_knowledge_internal'
        )
        AND p.prosecdef = TRUE
        AND (p.proconfig IS NULL OR NOT ('search_path=pg_catalog, pg_temp' = ANY(p.proconfig)));
      `)
    );
    assert.equal(badSearchPathCount, 0);
  });

  it('DB-2: Standalone 50-entry DRAFT seed loads cleanly (idempotent), 20/15/10/5 counts, 0 auto-published, append-only revisions', async () => {
    await execSqlFile(DRAFT_SEED_50_SQL);
    await execSqlFile(DRAFT_SEED_50_SQL);

    const total = Number(await queryScalar(`SELECT COUNT(*) FROM wise_bee_knowledge_internal.knowledge_entries;`));
    const nonDraft = Number(
      await queryScalar(`SELECT COUNT(*) FROM wise_bee_knowledge_internal.knowledge_entries WHERE status <> 'draft' OR approved_by IS NOT NULL OR published_by IS NOT NULL;`)
    );
    const revCount = Number(await queryScalar(`SELECT COUNT(*) FROM wise_bee_knowledge_internal.knowledge_revisions;`));
    const breakdownRes = await execSql(
      `SELECT subject || '=' || COUNT(*) AS line FROM wise_bee_knowledge_internal.knowledge_entries GROUP BY subject ORDER BY subject;`
    );
    const subjectBreakdown = breakdownRes.rows.map((r) => r.line).join('\n');

    assert.equal(total, 50);
    assert.equal(nonDraft, 0);
    assert.equal(revCount, 50);
    assert.equal(subjectBreakdown, ['huong-dan-web=5', 'ky-nang-hoc-tap=10', 'tieng-viet=15', 'toan=20'].join('\n'));

    const updErr = await expectSqlError(`UPDATE wise_bee_knowledge_internal.knowledge_revisions SET review_note = 'tampered';`);
    assert.match(updErr, /append-only/);
  });

  it('DB-3: DIRECT_RPC_BYPASS_PROTECTION — ZERO direct table access AND ZERO direct RPC execute for PUBLIC, anon & authenticated (Student/Teacher/Admin); ONLY service_role executes rpc_wbk_*', async () => {
    const privateTables = [
      'wise_bee_knowledge_internal.knowledge_config',
      'wise_bee_knowledge_internal.teacher_knowledge_scopes',
      'wise_bee_knowledge_internal.knowledge_entries',
      'wise_bee_knowledge_internal.knowledge_revisions',
      'wise_bee_knowledge_internal.offline_quota_buckets',
      'wise_bee_knowledge_internal.offline_request_leases',
    ];
    for (const tbl of privateTables) {
      for (const [role, uid] of [
        ['anon', null],
        ['authenticated', IDS.STUDENT_3A],
        ['authenticated', IDS.TEACHER_A],
        ['authenticated', IDS.ADMIN_1],
        ['service_role', null],
      ]) {
        const err = await expectDeniedAsRole(role, uid, `SELECT COUNT(*) FROM ${tbl};`);
        assert.match(err, /permission denied/i);
      }
    }

    const rpcCount = Number(
      await queryScalar(`SELECT COUNT(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname LIKE 'rpc_wbk_%';`)
    );
    assert.equal(rpcCount, 9, 'Expected exactly 9 server-only rpc_wbk_* functions');

    const leakedPrivileges = Number(
      await queryScalar(`
        SELECT COUNT(*)
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname LIKE 'rpc_wbk_%'
          AND (
            has_function_privilege('anon', p.oid, 'EXECUTE')
            OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
            OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
          );
      `)
    );
    assert.equal(leakedPrivileges, 0, 'ZERO rpc_wbk_* functions may be executable by anon or authenticated!');

    const rpcCalls = [
      `SELECT public.rpc_wbk_fetch_published_knowledge('${IDS.ADMIN_1}', NULL);`,
      `SELECT public.rpc_wbk_acquire_query_lease('${IDS.ADMIN_1}', '${crypto.randomUUID()}');`,
      `SELECT public.rpc_wbk_release_query_lease('${IDS.ADMIN_1}', '${crypto.randomUUID()}', 'COMPLETED');`,
      `SELECT public.rpc_wbk_list_manageable_entries('${IDS.ADMIN_1}', NULL, NULL);`,
      `SELECT public.rpc_wbk_get_entry_revisions('${IDS.ADMIN_1}', '${crypto.randomUUID()}');`,
      `SELECT public.rpc_wbk_upsert_draft('${IDS.ADMIN_1}', NULL, NULL, 'BYPASS-01', 'toan', 3, 'T', NULL, 'school', NULL, ARRAY['student'], 'knowledge', 'Q?', ARRAY[]::TEXT[], ARRAY['k'], 'Ans text', NULL, 'Src');`,
      `SELECT public.rpc_wbk_transition_status('${IDS.ADMIN_1}', '${crypto.randomUUID()}', 1, 'review', NULL);`,
      `SELECT public.rpc_wbk_admin_set_config('${IDS.ADMIN_1}', TRUE);`,
      `SELECT public.rpc_wbk_admin_set_teacher_scope('${IDS.ADMIN_1}', '${IDS.TEACHER_A}', '${IDS.CLASS_3A}', 'toan', TRUE, FALSE);`,
    ];
    for (const call of rpcCalls) {
      for (const [role, uid] of [
        ['anon', null],
        ['authenticated', IDS.STUDENT_3A],
        ['authenticated', IDS.TEACHER_A],
        ['authenticated', IDS.ADMIN_1],
      ]) {
        const err = await expectDeniedAsRole(role, uid, call);
        assert.match(err, /permission denied/i, `Direct RPC bypass MUST be denied for ${role} on: ${call}`);
      }
    }
  });

  it('DB-4: Fail-closed DB gates OFF, NULL actor rejected, disabled user rejected, Student blocked from drafts/revisions/mutations', async () => {
    assert.equal((await callServerRpc(`public.rpc_wbk_fetch_published_knowledge(NULL, NULL)`)).errorCode, 'AUTH_REQUIRED');

    for (const uid of [IDS.ADMIN_1, IDS.TEACHER_A, IDS.STUDENT_3A]) {
      assert.equal((await callServerRpc(`public.rpc_wbk_fetch_published_knowledge('${uid}', NULL)`)).errorCode, 'OFFLINE_FEATURE_DISABLED');
      assert.equal((await callServerRpc(`public.rpc_wbk_acquire_query_lease('${uid}', '${crypto.randomUUID()}')`)).errorCode, 'OFFLINE_FEATURE_DISABLED');
    }

    assert.equal((await callServerRpc(`public.rpc_wbk_admin_set_config('${IDS.STUDENT_3A}', TRUE, TRUE, TRUE, TRUE)`)).errorCode, 'ADMIN_REQUIRED');
    assert.equal((await callServerRpc(`public.rpc_wbk_admin_set_config('${IDS.TEACHER_A}', TRUE, TRUE, TRUE, TRUE)`)).errorCode, 'ADMIN_REQUIRED');
    assert.equal((await callServerRpc(`public.rpc_wbk_admin_set_config('${IDS.DISABLED_ADMIN}', TRUE, TRUE, TRUE, TRUE)`)).errorCode, 'ACCOUNT_DISABLED');

    const math06Id = await queryScalar(`SELECT id FROM wise_bee_knowledge_internal.knowledge_entries WHERE knowledge_code = 'MATH-06';`);
    assert.equal((await callServerRpc(`public.rpc_wbk_list_manageable_entries('${IDS.STUDENT_3A}', NULL, NULL)`)).errorCode, 'FORBIDDEN');
    assert.equal((await callServerRpc(`public.rpc_wbk_get_entry_revisions('${IDS.STUDENT_3A}', '${math06Id}')`)).errorCode, 'FORBIDDEN');
    assert.equal(
      (await callServerRpc(`public.rpc_wbk_upsert_draft('${IDS.STUDENT_3A}', NULL, NULL, 'STU-HACK', 'toan', 3, 'Hack', NULL, 'school', NULL, ARRAY['student'], 'knowledge', 'Q?', ARRAY[]::TEXT[], ARRAY['k'], 'Ans text', NULL, 'Src')`)).errorCode,
      'FORBIDDEN'
    );

    const cfgAdminOnly = await callServerRpc(`public.rpc_wbk_admin_set_config('${IDS.ADMIN_1}', TRUE, TRUE, FALSE, FALSE)`);
    assert.equal(cfgAdminOnly.ok, true);
    assert.equal((await callServerRpc(`public.rpc_wbk_fetch_published_knowledge('${IDS.STUDENT_3A}', NULL)`)).errorCode, 'ROLE_NOT_ALLOWED');
    assert.equal((await callServerRpc(`public.rpc_wbk_fetch_published_knowledge('${IDS.ADMIN_1}', NULL)`)).entries.length, 0);
  });

  it('DB-5: Strict workflow DRAFT->REVIEW->PUBLISHED->ARCHIVED, Teacher scope + explicit publish grant + 3 immediate revocation vectors + real concurrent VERSION_CONFLICT', async () => {
    const math06Id = await queryScalar(`SELECT id FROM wise_bee_knowledge_internal.knowledge_entries WHERE knowledge_code = 'MATH-06';`);
    const math18Id = await queryScalar(`SELECT id FROM wise_bee_knowledge_internal.knowledge_entries WHERE knowledge_code = 'MATH-18';`);

    assert.equal((await callServerRpc(`public.rpc_wbk_transition_status('${IDS.ADMIN_1}', '${math06Id}', 1, 'published', 'shortcut')`)).errorCode, 'INVALID_STATUS_TRANSITION');
    assert.equal((await callServerRpc(`public.rpc_wbk_transition_status('${IDS.ADMIN_1}', '${math06Id}', 1, 'review', 'Submit')`)).version, 2);
    const pub06 = await callServerRpc(`public.rpc_wbk_transition_status('${IDS.ADMIN_1}', '${math06Id}', 2, 'published', 'Approve')`);
    assert.equal(pub06.version, 3);
    assert.equal(pub06.approvedBy, IDS.ADMIN_1);

    assert.equal((await callServerRpc(`public.rpc_wbk_transition_status('${IDS.ADMIN_1}', '${math18Id}', 1, 'review', NULL)`)).ok, true);
    assert.equal((await callServerRpc(`public.rpc_wbk_transition_status('${IDS.ADMIN_1}', '${math18Id}', 2, 'published', NULL)`)).ok, true);

    assert.equal(
      (await callServerRpc(`public.rpc_wbk_upsert_draft('${IDS.TEACHER_A}', NULL, NULL, 'CLS3A-01', 'toan', 3, 'Ôn tập lớp 3A', NULL, 'class', '${IDS.CLASS_3A}', ARRAY['student','teacher'], 'knowledge', 'Ghi chú ôn tập lớp 3A?', ARRAY[]::TEXT[], ARRAY['ôn tập 3a'], 'Nội dung ôn tập lớp 3A.', NULL, 'GV lớp 3A')`)).errorCode,
      'TEACHER_SCOPE_FORBIDDEN'
    );

    assert.equal((await callServerRpc(`public.rpc_wbk_admin_set_teacher_scope('${IDS.ADMIN_1}', '${IDS.TEACHER_A}', '${IDS.CLASS_3A}', 'toan', TRUE, FALSE)`)).ok, true);
    assert.equal(
      (await callServerRpc(`public.rpc_wbk_upsert_draft('${IDS.TEACHER_A}', NULL, NULL, 'SCH-BY-GV', 'toan', 3, 'Toàn trường', NULL, 'school', NULL, ARRAY['student'], 'knowledge', 'Câu hỏi?', ARRAY[]::TEXT[], ARRAY['k'], 'Nội dung.', NULL, 'GV')`)).errorCode,
      'TEACHER_SCHOOL_SCOPE_FORBIDDEN'
    );

    const created3A = await callServerRpc(
      `public.rpc_wbk_upsert_draft('${IDS.TEACHER_A}', NULL, NULL, 'CLS3A-01', 'toan', 3, 'Ôn tập lớp 3A', NULL, 'class', '${IDS.CLASS_3A}', ARRAY['student','teacher'], 'knowledge', 'Ghi chú ôn tập lớp 3A?', ARRAY[]::TEXT[], ARRAY['ôn tập 3a'], 'Nội dung ôn tập lớp 3A bản 1.', NULL, 'GV lớp 3A')`
    );
    assert.equal(created3A.ok, true);
    assert.equal(created3A.version, 1);

    // Real 2-session parallel optimistic locking race over pg.Pool
    const [raceA, raceB] = await Promise.all([
      callServerRpc(`public.rpc_wbk_upsert_draft('${IDS.TEACHER_A}', '${created3A.entryId}', 1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Cập nhật A.', NULL, NULL)`),
      callServerRpc(`public.rpc_wbk_upsert_draft('${IDS.ADMIN_1}', '${created3A.entryId}', 1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Cập nhật B.', NULL, NULL)`),
    ]);
    assert.equal([raceA, raceB].filter((x) => x.ok).length, 1);
    assert.equal([raceA, raceB].filter((x) => !x.ok && x.errorCode === 'VERSION_CONFLICT').length, 1);

    assert.equal((await callServerRpc(`public.rpc_wbk_transition_status('${IDS.TEACHER_A}', '${created3A.entryId}', 2, 'review', 'Gửi duyệt')`)).version, 3);
    assert.equal((await callServerRpc(`public.rpc_wbk_transition_status('${IDS.TEACHER_A}', '${created3A.entryId}', 3, 'published', 'Tự xuất bản')`)).errorCode, 'TEACHER_PUBLISH_FORBIDDEN');

    assert.equal((await callServerRpc(`public.rpc_wbk_admin_set_teacher_scope('${IDS.ADMIN_1}', '${IDS.TEACHER_A}', '${IDS.CLASS_3A}', 'toan', TRUE, TRUE)`)).ok, true);
    assert.equal((await callServerRpc(`public.rpc_wbk_transition_status('${IDS.TEACHER_A}', '${created3A.entryId}', 3, 'published', 'Xuất bản lớp 3A')`)).version, 4);

    assert.equal((await callServerRpc(`public.rpc_wbk_admin_set_config('${IDS.ADMIN_1}', TRUE, TRUE, TRUE, TRUE)`)).ok, true);
    assert.deepEqual(
      (await callServerRpc(`public.rpc_wbk_fetch_published_knowledge('${IDS.STUDENT_3A}', NULL)`)).entries.map((e) => e.knowledgeCode).sort(),
      ['CLS3A-01', 'MATH-06']
    );
    assert.deepEqual(
      (await callServerRpc(`public.rpc_wbk_fetch_published_knowledge('${IDS.STUDENT_5A}', NULL)`)).entries.map((e) => e.knowledgeCode).sort(),
      ['MATH-18']
    );

    // 3 Immediate Revocation Vectors
    assert.equal((await callServerRpc(`public.rpc_wbk_admin_set_teacher_scope('${IDS.ADMIN_1}', '${IDS.TEACHER_A}', '${IDS.CLASS_3A}', 'toan', TRUE, FALSE)`)).ok, true);
    assert.equal((await callServerRpc(`public.rpc_wbk_transition_status('${IDS.TEACHER_A}', '${created3A.entryId}', 4, 'archived', NULL)`)).errorCode, 'TEACHER_PUBLISH_FORBIDDEN');

    assert.equal((await callServerRpc(`public.rpc_wbk_admin_set_teacher_scope('${IDS.ADMIN_1}', '${IDS.TEACHER_A}', '${IDS.CLASS_3A}', 'toan', FALSE, FALSE)`)).ok, true);
    assert.equal((await callServerRpc(`public.rpc_wbk_get_entry_revisions('${IDS.TEACHER_A}', '${created3A.entryId}')`)).errorCode, 'FORBIDDEN');

    assert.equal((await callServerRpc(`public.rpc_wbk_admin_set_teacher_scope('${IDS.ADMIN_1}', '${IDS.TEACHER_A}', '${IDS.CLASS_3A}', 'toan', TRUE, TRUE)`)).ok, true);
    await execSql(`UPDATE public.classes SET teacher_id = '${IDS.TEACHER_B}' WHERE id = '${IDS.CLASS_3A}';`);
    assert.equal((await callServerRpc(`public.rpc_wbk_transition_status('${IDS.TEACHER_A}', '${created3A.entryId}', 4, 'archived', NULL)`)).errorCode, 'TEACHER_PUBLISH_FORBIDDEN');
  });

  it('DB-6: Real 5-way parallel concurrency race, error refund (RELEASED_ON_ERROR), stale-lease reclaim & daily limit', async () => {
    assert.equal((await callServerRpc(`public.rpc_wbk_admin_set_config('${IDS.ADMIN_1}', TRUE, TRUE, TRUE, TRUE, 100, 80, 2, 1, 15, 500)`)).ok, true);

    const parallelResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        callServerRpc(`public.rpc_wbk_acquire_query_lease('${IDS.STUDENT_3A}', '${crypto.randomUUID()}')`)
      )
    );
    const acquired = parallelResults.filter((r) => r.ok);
    assert.equal(acquired.length, 1);
    assert.equal(parallelResults.filter((r) => !r.ok && r.errorCode === 'CONCURRENCY_LIMIT_EXCEEDED').length, 4);

    const errRel = await callServerRpc(`public.rpc_wbk_release_query_lease('${IDS.STUDENT_3A}', '${acquired[0].leaseId}', 'RELEASED_ON_ERROR', NULL, 'INTERNAL_ERROR')`);
    assert.equal(errRel.activeLeases, 0);
    assert.equal(errRel.dailyUsed, 0);

    const reqCrash = crypto.randomUUID();
    const lCrash = await callServerRpc(`public.rpc_wbk_acquire_query_lease('${IDS.STUDENT_3A}', '${reqCrash}')`);
    assert.equal(lCrash.ok, true);
    assert.equal((await callServerRpc(`public.rpc_wbk_acquire_query_lease('${IDS.STUDENT_3A}', '${reqCrash}')`)).errorCode, 'DUPLICATE_REQUEST_ID');

    await execSql(`UPDATE wise_bee_knowledge_internal.offline_request_leases SET lease_expires_at = now() - interval '5 seconds' WHERE lease_id = '${lCrash.leaseId}';`);
    const lNext = await callServerRpc(`public.rpc_wbk_acquire_query_lease('${IDS.STUDENT_3A}', '${crypto.randomUUID()}')`);
    assert.equal(lNext.ok, true);
    assert.equal(lNext.reclaimedExpired, 1);
    assert.equal(lNext.activeLeases, 1);

    const lateRel = await callServerRpc(`public.rpc_wbk_release_query_lease('${IDS.STUDENT_3A}', '${lCrash.leaseId}', 'COMPLETED', 'EXACT_ACCENTED', NULL)`);
    assert.equal(lateRel.alreadyFinalized, true);
    assert.equal(lateRel.activeLeases, 1);

    assert.equal((await callServerRpc(`public.rpc_wbk_release_query_lease('${IDS.STUDENT_3A}', '${lNext.leaseId}', 'COMPLETED', 'SAFE_MATH', NULL)`)).activeLeases, 0);
    assert.equal((await callServerRpc(`public.rpc_wbk_acquire_query_lease('${IDS.STUDENT_3A}', '${crypto.randomUUID()}')`)).errorCode, 'DAILY_LIMIT_EXCEEDED');
  });
});
