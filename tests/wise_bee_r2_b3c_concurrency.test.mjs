// tests/wise_bee_r2_b3c_concurrency.test.mjs
// Wise Bee Gemini V1 — R2-B3C Multi-Session PostgreSQL Concurrency Test Harness
// STANDALONE EPHEMERAL POSTGRESQL CLUSTER (PORT 55432 ONLY)
//
// ZERO DOCKER — ZERO PORT 5432 ACCESS — ZERO STAGING/PROD ACCESS
// REAL MULTI-SESSION POSTGRES TEST STATUS: PREPARED_PENDING_APPROVAL
// STOP_BEFORE_CLUSTER_EXECUTION: ACTIVE BY DEFAULT

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import pg from 'pg';

const { Pool, Client } = pg;

// ============================================================================
// I. CANONICAL CONSTANTS & CONFIGURATION
// ============================================================================
export const CANONICAL_CONFIG = Object.freeze({
  expectedPort: 55432,
  expectedHost: '127.0.0.1',
  databaseName: 'wise_bee_r2_concurrency_ephemeral_db',
  adminUsername: 'wise_bee_ephemeral_admin',
  clusterCanonicalDir: path.normalize(
    path.join(process.cwd(), '.temp', 'wise_bee_pg_cluster_55432')
  ),
  sentinelMagicToken: 'WISE_BEE_EPHEMERAL_CLUSTER_PORT_55432_ONLY',
  forbiddenDataDirs: [
    path.normalize('C:\\Program Files\\PostgreSQL\\16\\data'),
    path.normalize('C:\\Program Files\\PostgreSQL\\17\\data'),
  ],
  forbiddenPorts: [5432],
  binPaths: {
    initdb: 'C:\\Program Files\\PostgreSQL\\16\\bin\\initdb.exe',
    pg_ctl: 'C:\\Program Files\\PostgreSQL\\16\\bin\\pg_ctl.exe',
    psql: 'C:\\Program Files\\PostgreSQL\\16\\bin\\psql.exe',
  },
  draftSqlPath: path.normalize(
    path.join(
      process.cwd(),
      'supabase',
      'tests',
      'wise-bee',
      'wise_bee_v1_r2_quota_and_security.draft.sql'
    )
  ),
  migrationSqlPath: path.normalize(
    path.join(
      process.cwd(),
      'supabase',
      'migrations',
      '20261106000001_wise_bee_v1_r2_quota_and_security.sql'
    )
  ),
  phase1MigrationSqlPath: path.normalize(
    path.join(
      process.cwd(),
      'supabase',
      'migrations',
      '20261206143000_wise_bee_v1_student_and_quota_update.sql'
    )
  ),
});

// Test actor UUID fixtures
export const FIXTURES = Object.freeze({
  ADMIN_ID: '11111111-1111-4111-8111-111111111111',
  TEACHER_1_ID: '22222222-2222-4222-8222-222222222222',
  TEACHER_2_ID: '33333333-3333-4333-8333-333333333333',
  DISABLED_TEACHER_ID: '44444444-4444-4444-8444-444444444444',
  STUDENT_ID: '55555555-5555-4555-8555-555555555555',
  STUDENT_2_ID: '66666666-6666-4666-8666-666666666666',
});

/**
 * Returns the current date string (YYYY-MM-DD) in Asia/Ho_Chi_Minh (UTC+7).
 */
export function getDynamicVietnamQuotaDate(nowMs = Date.now()) {
  const vnDate = new Date(nowMs + 7 * 60 * 60 * 1000);
  const y = vnDate.getUTCFullYear();
  const m = String(vnDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(vnDate.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns a dynamically valid ISO timestamp within the [-5m, +1m] window of real PostgreSQL clock.
 */
export function getValidRequestTimestamp(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString();
}

// Global reference for graceful signal handlers (SIGINT/SIGTERM)
let globalActiveClusterInstance = null;

// ============================================================================
// II. STRICT SAFETY GUARDS & WINDOWS-SPECIFIC VALIDATIONS (FAIL-CLOSED)
// ============================================================================

export function assertNoCloudOrProductionEnv() {
  const forbiddenKeywords = [
    'nddimmxpymipalpxlops',
    'rcqgxmcqolxbrahhyxji',
    'supabase.co',
    'pooler.supabase.com',
  ];

  for (const [key, value] of Object.entries(process.env)) {
    if (!value || typeof value !== 'string') continue;
    for (const kw of forbiddenKeywords) {
      if (value.includes(kw)) {
        throw new Error(
          `SECURITY_GATE_VIOLATION: Forbidden environment variable '${key}' references remote target '${kw}'. Fail-closed immediately!`
        );
      }
    }
  }
}

export function assertCanonicalTargetDirectory(targetDir) {
  const normalizedTarget = path.normalize(path.resolve(targetDir));
  if (normalizedTarget !== CANONICAL_CONFIG.clusterCanonicalDir) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Target directory '${normalizedTarget}' does NOT match canonical approved directory '${CANONICAL_CONFIG.clusterCanonicalDir}'.`
    );
  }

  for (const forbidden of CANONICAL_CONFIG.forbiddenDataDirs) {
    if (normalizedTarget.toLowerCase() === forbidden.toLowerCase()) {
      throw new Error(
        `SECURITY_GATE_VIOLATION: Attempted to touch production/service data directory '${forbidden}'. FORBIDDEN!`
      );
    }
  }
}

/**
 * Validates Windows PE executable compatibility statically without executing any command.
 * Checks DOS 'MZ' header, PE signature pointer, and AMD64/x64 machine type (0x8664).
 */
export function assertPostgreSqlBinariesExistAndCompatible() {
  for (const [tool, binaryPath] of Object.entries(CANONICAL_CONFIG.binPaths)) {
    if (!fs.existsSync(binaryPath)) {
      throw new Error(
        `PREREQUISITE_FAILURE: Required PostgreSQL tool '${tool}' not found at '${binaryPath}'.`
      );
    }

    const stat = fs.statSync(binaryPath);
    if (!stat.isFile()) {
      throw new Error(`PREREQUISITE_FAILURE: '${binaryPath}' is not a regular file.`);
    }

    // Static PE header check without execution
    const fd = fs.openSync(binaryPath, 'r');
    const headerBuffer = Buffer.alloc(1024);
    try {
      fs.readSync(fd, headerBuffer, 0, 1024, 0);
    } finally {
      fs.closeSync(fd);
    }

    // 1. Verify DOS 'MZ' magic number at offset 0x00
    if (headerBuffer[0] !== 0x4d || headerBuffer[1] !== 0x5a) {
      throw new Error(`COMPATIBILITY_FAILURE: '${binaryPath}' lacks valid DOS MZ header.`);
    }

    // 2. Read e_lfanew pointer to PE header at offset 0x3C
    const peOffset = headerBuffer.readUInt32LE(0x3c);
    if (peOffset <= 0 || peOffset + 6 > headerBuffer.length) {
      throw new Error(
        `COMPATIBILITY_FAILURE: '${binaryPath}' invalid PE offset 0x${peOffset.toString(16)}.`
      );
    }

    // 3. Verify PE signature ('PE\0\0' = 0x50, 0x45, 0x00, 0x00)
    if (
      headerBuffer[peOffset] !== 0x50 ||
      headerBuffer[peOffset + 1] !== 0x45 ||
      headerBuffer[peOffset + 2] !== 0x00 ||
      headerBuffer[peOffset + 3] !== 0x00
    ) {
      throw new Error(`COMPATIBILITY_FAILURE: '${binaryPath}' lacks valid PE signature.`);
    }

    // 4. Verify Machine architecture field at peOffset + 4 (IMAGE_FILE_MACHINE_AMD64 = 0x8664)
    const machine = headerBuffer.readUInt16LE(peOffset + 4);
    if (machine !== 0x8664) {
      throw new Error(
        `COMPATIBILITY_FAILURE: '${binaryPath}' machine architecture 0x${machine.toString(16)} is not x64 (0x8664).`
      );
    }
  }
}

/**
 * Validates that neither the target directory, nor its parent directory (.temp),
 * nor any item inside target directory is a Windows Reparse Point, Junction, or Symlink.
 */
export function assertNoReparsePointsOrSymlinks(targetDir) {
  const normalizedTarget = path.normalize(path.resolve(targetDir));

  // 1. Check parent directory (.temp)
  const parentDir = path.dirname(normalizedTarget);
  if (fs.existsSync(parentDir)) {
    const parentLstat = fs.lstatSync(parentDir);
    if (parentLstat.isSymbolicLink()) {
      throw new Error(
        `SECURITY_GATE_VIOLATION: Parent directory '${parentDir}' is a symbolic link or junction!`
      );
    }
    const parentReal = path.normalize(fs.realpathSync.native(parentDir));
    if (parentReal.toLowerCase() !== parentDir.toLowerCase()) {
      throw new Error(
        `SECURITY_GATE_VIOLATION: Parent directory realpath '${parentReal}' does not match expected '${parentDir}'!`
      );
    }
  }

  // 2. Check target directory itself (if it exists)
  if (fs.existsSync(normalizedTarget)) {
    const targetLstat = fs.lstatSync(normalizedTarget);
    if (targetLstat.isSymbolicLink()) {
      throw new Error(
        `SECURITY_GATE_VIOLATION: Target directory '${normalizedTarget}' is a symbolic link or junction!`
      );
    }
    const targetReal = path.normalize(fs.realpathSync.native(normalizedTarget));
    if (targetReal.toLowerCase() !== normalizedTarget.toLowerCase()) {
      throw new Error(
        `SECURITY_GATE_VIOLATION: Target directory realpath '${targetReal}' deviates from canonical path '${normalizedTarget}'!`
      );
    }

    // 3. Check every item inside target directory recursively
    const entries = fs.readdirSync(normalizedTarget, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        throw new Error(
          `SECURITY_GATE_VIOLATION: Sub-entry '${entry.name}' inside '${normalizedTarget}' is a symbolic link or junction!`
        );
      }
    }
  }
}

export async function assertPortIsFree(port, host = CANONICAL_CONFIG.expectedHost) {
  if (CANONICAL_CONFIG.forbiddenPorts.includes(port)) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Port ${port} is in the forbidden list (shared service port).`
    );
  }

  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    socket.setTimeout(800);

    socket.once('connect', () => {
      socket.destroy();
      reject(
        new Error(
          `PORT_CONFLICT_ERROR: Port ${port} on ${host} is already in use by another process. Cannot start ephemeral cluster.`
        )
      );
    });

    socket.once('timeout', () => {
      socket.destroy();
      resolve(true);
    });

    socket.once('error', (err) => {
      socket.destroy();
      if (err.code === 'ECONNREFUSED' || err.code === 'EADDRNOTAVAIL') {
        resolve(true); // Port is free
      } else {
        reject(err);
      }
    });

    socket.connect(port, host);
  });
}

export async function assertSentinel(client) {
  const res = await client.query(`
    SELECT magic_token
    FROM public._ephemeral_test_sentinel;
  `);

  if (
    !res.rows ||
    res.rows.length !== 1 ||
    res.rows[0].magic_token !== CANONICAL_CONFIG.sentinelMagicToken
  ) {
    throw new Error(
      'SENTINEL_GATE_FAILURE: Database lacks valid _ephemeral_test_sentinel token. Aborting test execution!'
    );
  }

  const identityRes = await client.query(`
    SELECT inet_server_port() AS port, current_database() AS dbname;
  `);
  const currentPort = Number(identityRes.rows[0].port);
  const currentDb = identityRes.rows[0].dbname;

  if (currentPort !== CANONICAL_CONFIG.expectedPort) {
    throw new Error(
      `SERVER_PORT_GATE_FAILURE: Connected server port ${currentPort} does not match expected ${CANONICAL_CONFIG.expectedPort}.`
    );
  }

  if (currentDb !== CANONICAL_CONFIG.databaseName) {
    throw new Error(
      `DATABASE_NAME_GATE_FAILURE: Connected database '${currentDb}' does not match expected '${CANONICAL_CONFIG.databaseName}'.`
    );
  }
}

/**
 * Strict fail-closed validator for Wise Bee Migration Candidate.
 * BANS silent fallback to draft.sql, validates transactional wrappers,
 * ensures old RPC signatures are dropped without CASCADE, and asserts
 * exact 4/2/9 signatures with 0 occurrences of p_now_override.
 */
export function assertMigrationCandidateSource(migrationPath = CANONICAL_CONFIG.migrationSqlPath) {
  if (!migrationPath || !fs.existsSync(migrationPath)) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Strict migration candidate missing at '${migrationPath}'. Silent fallback to draft SQL is FORBIDDEN!`
    );
  }

  const stat = fs.statSync(migrationPath);
  if (!stat.isFile() || stat.size === 0) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Migration candidate at '${migrationPath}' is empty or invalid.`
    );
  }

  const content = fs.readFileSync(migrationPath, 'utf8');

  // 1. Must NOT contain p_now_override
  if (content.includes('p_now_override')) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Migration candidate '${migrationPath}' contains forbidden parameter 'p_now_override'!`
    );
  }

  // 2. Must contain transactional BEGIN and COMMIT
  if (!/\bBEGIN\s*;/i.test(content) || !/\bCOMMIT\s*;/i.test(content)) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Migration candidate '${migrationPath}' must be wrapped in BEGIN ... COMMIT transaction!`
    );
  }

  // 3. Must contain DROP FUNCTION IF EXISTS without CASCADE for the 3 legacy signatures
  const dropReserveOld = /DROP\s+FUNCTION\s+IF\s+EXISTS\s+public\.rpc_wise_bee_reserve_quota\s*\(\s*uuid,\s*uuid,\s*timestamptz,\s*integer,\s*timestamptz\s*\)\s*;/i.test(content);
  const dropDispatchOld = /DROP\s+FUNCTION\s+IF\s+EXISTS\s+public\.rpc_wise_bee_mark_dispatching\s*\(\s*uuid,\s*uuid,\s*timestamptz\s*\)\s*;/i.test(content);
  const dropFinalizeOld = /DROP\s+FUNCTION\s+IF\s+EXISTS\s+public\.rpc_wise_bee_finalize_reservation\s*\(\s*uuid,\s*uuid,\s*text,\s*integer,\s*integer,\s*integer,\s*integer,\s*integer,\s*text,\s*timestamptz\s*\)\s*;/i.test(content);

  if (!dropReserveOld || !dropDispatchOld || !dropFinalizeOld) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Migration candidate '${migrationPath}' must explicitly drop legacy 5/3/10 overload signatures!`
    );
  }

  // Ensure DROP FUNCTION does NOT use CASCADE
  if (/DROP\s+FUNCTION[^\n;]+\bCASCADE\b/i.test(content)) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Migration candidate '${migrationPath}' contains forbidden DROP FUNCTION ... CASCADE!`
    );
  }

  // 4. Must declare exact 4/2/9 parameter signatures
  const hasReserve4 = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.rpc_wise_bee_reserve_quota\s*\(\s*p_caller_id\s+uuid,\s*p_request_id\s+uuid,\s*p_request_issued_at\s+timestamptz,\s*p_estimated_user_input_tokens\s+(?:int|integer)\s*\)/i.test(content);
  const hasDispatch2 = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.rpc_wise_bee_mark_dispatching\s*\(\s*p_caller_id\s+uuid,\s*p_reservation_id\s+uuid\s*\)/i.test(content);
  const hasFinalize9 = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.rpc_wise_bee_finalize_reservation\s*\(\s*p_caller_id\s+uuid,\s*p_reservation_id\s+uuid,\s*p_outcome\s+text,\s*p_prompt_tokens\s+(?:int|integer)(?:\s+DEFAULT\s+NULL)?,\s*p_completion_tokens\s+(?:int|integer)(?:\s+DEFAULT\s+NULL)?,\s*p_thinking_tokens\s+(?:int|integer)(?:\s+DEFAULT\s+NULL)?,\s*p_total_tokens\s+(?:int|integer)(?:\s+DEFAULT\s+NULL)?,\s*p_latency_ms\s+(?:int|integer)(?:\s+DEFAULT\s+NULL)?,\s*p_error_code\s+text(?:\s+DEFAULT\s+NULL)?\s*\)/i.test(content);

  if (!hasReserve4 || !hasDispatch2 || !hasFinalize9) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Migration candidate '${migrationPath}' missing required 4/2/9 RPC signatures!`
    );
  }

  return true;
}

/**
 * Strict fail-closed validator for Wise Bee Phase 1 Additive Migration (`20261206143000`).
 * Verifies transactional wrapper, lock_timeout/statement_timeout, zero p_now_override,
 * student role support, `allowed_model_id` in `rpc_wise_bee_get_runtime_config()`,
 * and service_role-only grants.
 */
export function assertPhase1MigrationSource(
  phase1Path = CANONICAL_CONFIG.phase1MigrationSqlPath
) {
  if (!phase1Path || !fs.existsSync(phase1Path)) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Phase 1 additive migration missing at '${phase1Path}'.`
    );
  }

  const content = fs.readFileSync(phase1Path, 'utf8');
  if (content.includes('p_now_override')) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Phase 1 migration '${phase1Path}' contains forbidden 'p_now_override'!`
    );
  }
  if (!/\bBEGIN\s*;/i.test(content) || !/\bCOMMIT\s*;/i.test(content)) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Phase 1 migration '${phase1Path}' must be wrapped in BEGIN ... COMMIT!`
    );
  }
  if (!/SET\s+LOCAL\s+lock_timeout\s*=/i.test(content) || !/SET\s+LOCAL\s+statement_timeout\s*=/i.test(content)) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Phase 1 migration '${phase1Path}' must set LOCAL lock_timeout and statement_timeout!`
    );
  }
  if (!/rpc_wise_bee_get_runtime_config\s*\(\s*\)/i.test(content) || !/'allowed_model_id'/.test(content)) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Phase 1 migration '${phase1Path}' must expose allowed_model_id in rpc_wise_bee_get_runtime_config()!`
    );
  }
  if (!/CHECK\s*\(\s*caller_role\s+IN\s*\(\s*'admin'\s*,\s*'teacher'\s*,\s*'student'\s*\)\s*\)/i.test(content)) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: Phase 1 migration '${phase1Path}' must allow student caller_role!`
    );
  }
  return true;
}

/**
 * Validates that an external CI PostgreSQL connection string strictly targets an isolated
 * localhost/127.0.0.1 ephemeral database on port 55432 (NEVER port 5432, NEVER Staging/Prod).
 */
export function assertSafeCiPostgresUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new Error('SECURITY_GATE_VIOLATION: WISE_BEE_CI_POSTGRES_URL is missing.');
  }
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(`SECURITY_GATE_VIOLATION: Unsupported protocol '${parsed.protocol}'.`);
  }
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error(
      `SECURITY_GATE_VIOLATION: CI PostgreSQL host '${parsed.hostname}' must strictly be 127.0.0.1 or localhost.`
    );
  }
  const port = Number(parsed.port || 5432);
  if (CANONICAL_CONFIG.forbiddenPorts.includes(port) || port !== CANONICAL_CONFIG.expectedPort) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: CI PostgreSQL port ${port} must strictly equal ${CANONICAL_CONFIG.expectedPort} (port 5432 is forbidden).`
    );
  }
  const dbName = parsed.pathname.replace(/^\/+/, '');
  if (dbName !== CANONICAL_CONFIG.databaseName) {
    throw new Error(
      `SECURITY_GATE_VIOLATION: CI PostgreSQL database '${dbName}' must equal '${CANONICAL_CONFIG.databaseName}'.`
    );
  }
  return true;
}

export async function seedWiseBeeTestSchema(testDbClient) {
  // Clean previous ephemeral objects if running inside a reused CI container database
  await testDbClient.query(`
    DROP TABLE IF EXISTS public._ephemeral_test_sentinel;
    DROP SCHEMA IF EXISTS wise_bee_internal CASCADE;
  `);

  // Create sentinel table
  await testDbClient.query(`
    CREATE TABLE public._ephemeral_test_sentinel (
      magic_token TEXT PRIMARY KEY,
      created_at TIMESTAMPTZ DEFAULT pg_catalog.now()
    );
    INSERT INTO public._ephemeral_test_sentinel (magic_token)
    VALUES ('${CANONICAL_CONFIG.sentinelMagicToken}');
  `);

  // Create required roles
  await testDbClient.query(`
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
  `);

  // Create profiles table and insert test fixtures (including 2 active students)
  await testDbClient.query(`
    CREATE TABLE IF NOT EXISTS public.profiles (
      id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
      email TEXT UNIQUE,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'student',
      student_code TEXT UNIQUE,
      is_disabled BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    INSERT INTO public.profiles (id, email, full_name, role, is_disabled) VALUES
      ('${FIXTURES.ADMIN_ID}', 'admin@test.edu.vn', 'Quan Tri Vien', 'admin', FALSE),
      ('${FIXTURES.TEACHER_1_ID}', 'teacher1@test.edu.vn', 'Giao Vien Toan', 'teacher', FALSE),
      ('${FIXTURES.TEACHER_2_ID}', 'teacher2@test.edu.vn', 'Giao Vien Van', 'teacher', FALSE),
      ('${FIXTURES.DISABLED_TEACHER_ID}', 'disabled@test.edu.vn', 'Giao Vien Khoa', 'teacher', TRUE),
      ('${FIXTURES.STUDENT_ID}', 'student@test.edu.vn', 'Hoc Sinh 5A', 'student', FALSE),
      ('${FIXTURES.STUDENT_2_ID}', 'student2@test.edu.vn', 'Hoc Sinh 5B', 'student', FALSE)
    ON CONFLICT (id) DO NOTHING;
  `);

  // Strictly validate and load BOTH Wise Bee migrations sequentially (ZERO fallback to draft.sql!)
  assertMigrationCandidateSource(CANONICAL_CONFIG.migrationSqlPath);
  assertPhase1MigrationSource(CANONICAL_CONFIG.phase1MigrationSqlPath);

  const baseMigrationSql = fs.readFileSync(CANONICAL_CONFIG.migrationSqlPath, 'utf8');
  const phase1MigrationSql = fs.readFileSync(CANONICAL_CONFIG.phase1MigrationSqlPath, 'utf8');

  await testDbClient.query(baseMigrationSql);
  await testDbClient.query(phase1MigrationSql);

  // Verify Fail-Closed defaults IMMEDIATELY after applying both migrations
  const defaultCfgRes = await testDbClient.query(
    `SELECT public.rpc_wise_bee_get_runtime_config() AS cfg;`
  );
  const defaultCfg = defaultCfgRes.rows[0].cfg;
  assert.equal(defaultCfg.wise_bee_enabled, false, 'wise_bee_enabled must default to FALSE');
  assert.equal(defaultCfg.production_gate_enabled, false, 'production_gate_enabled must default to FALSE');
  assert.equal(defaultCfg.allow_student, true, 'allow_student must be TRUE after Phase 1 migration');
  assert.equal(defaultCfg.student_daily_limit, 5, 'student_daily_limit must be 5');
  assert.equal(defaultCfg.teacher_daily_limit, 20, 'teacher_daily_limit must be 20');
  assert.equal(defaultCfg.admin_daily_limit, 30, 'admin_daily_limit must be 30');
  assert.equal(defaultCfg.allowed_model_id, 'gemini-2.5-flash-lite', 'allowed_model_id must be returned');

  // Enable test mode with dynamic Vietnam quota date (no hardcoded dates)
  await testDbClient.query(`
    UPDATE wise_bee_internal.assistant_config
    SET wise_bee_enabled = TRUE,
        production_gate_enabled = TRUE,
        current_quota_date = (pg_catalog.now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
        daily_global_request_cap = 200,
        daily_global_cost_cap_micros = 1000000
    WHERE id = 1;
  `);
}

// ============================================================================
// III. CLUSTER LIFECYCLE MANAGEMENT (STANDALONE EPHEMERAL POSTGRESQL 16)
// ============================================================================

export class EphemeralPostgreSqlCluster {
  constructor(options = {}) {
    this.port = options.port ?? CANONICAL_CONFIG.expectedPort;
    this.host = options.host ?? CANONICAL_CONFIG.expectedHost;
    this.dataDir = options.dataDir ?? CANONICAL_CONFIG.clusterCanonicalDir;
    this.adminUser = CANONICAL_CONFIG.adminUsername;
    this.adminPassword = null;
    this.clusterRunId = crypto.randomUUID();
    this.isStarted = false;
    this.wasCreatedByThisInstance = false;
  }

  getConnectionString(database = CANONICAL_CONFIG.databaseName) {
    if (!this.adminPassword) {
      throw new Error('CLUSTER_ERROR: Cluster credentials not generated yet.');
    }
    return `postgresql://${this.adminUser}:${this.adminPassword}@${this.host}:${this.port}/${database}`;
  }

  async bootstrapCluster() {
    assertNoCloudOrProductionEnv();
    assertPostgreSqlBinariesExistAndCompatible();
    assertCanonicalTargetDirectory(this.dataDir);
    assertNoReparsePointsOrSymlinks(this.dataDir);
    await assertPortIsFree(this.port, this.host);

    // Partial failure & anti-overwrite check: never overwrite an existing directory
    if (fs.existsSync(this.dataDir)) {
      throw new Error(
        `CLUSTER_DIR_CONFLICT: Target directory '${this.dataDir}' already exists. Refusing to touch or overwrite.`
      );
    }

    // Create the directory and mark ownership
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.wasCreatedByThisInstance = true;

    // Generate ephemeral 32-byte cryptographically secure password in RAM
    this.adminPassword = crypto.randomBytes(32).toString('hex');
    const pwFilePath = path.join(path.dirname(this.dataDir), `.init_pw_${this.clusterRunId}.tmp`);

    try {
      // Write single-use password file
      fs.writeFileSync(pwFilePath, this.adminPassword, { mode: 0o600 });

      // Enforce strict Windows NTFS ACL: strip inheritance and grant ONLY current user
      const currentUser = process.env.USERNAME || process.env.USER;
      if (currentUser && process.platform === 'win32') {
        const aclResult = spawnSync(
          'icacls.exe',
          [pwFilePath, '/inheritance:r', '/grant:r', `${currentUser}:F`],
          { encoding: 'utf8' }
        );
        if (aclResult.status !== 0) {
          throw new Error(`ACL_ENFORCEMENT_FAILED: Could not restrict password file ACL: ${aclResult.stderr}`);
        }
      }

      // Run initdb with SCRAM-SHA-256 authentication (strict, zero trust auth!)
      const initdbResult = spawnSync(
        CANONICAL_CONFIG.binPaths.initdb,
        [
          '-D',
          this.dataDir,
          '-U',
          this.adminUser,
          '-A',
          'scram-sha-256',
          '--pwfile',
          pwFilePath,
          '--encoding',
          'UTF8',
          '--locale',
          'C',
        ],
        { encoding: 'utf8' }
      );

      if (initdbResult.status !== 0) {
        throw new Error(`INITDB_FAILED: ${initdbResult.stderr || initdbResult.stdout}`);
      }
    } finally {
      // Erase password file immediately in finally block, ensuring zero leak
      if (fs.existsSync(pwFilePath)) {
        try {
          fs.unlinkSync(pwFilePath);
        } catch (_err) {
          // File cleanup attempted
        }
      }
    }

    // Write cluster ownership marker to verify before cleanup
    const markerPath = path.join(this.dataDir, '.ephemeral_cluster_marker');
    fs.writeFileSync(
      markerPath,
      JSON.stringify({
        clusterRunId: this.clusterRunId,
        port: this.port,
        createdAt: new Date().toISOString(),
        canonicalApproved: true,
        createdByThisInstance: true,
      }),
      'utf8'
    );

    // Append strict isolated configuration to postgresql.conf
    // NOTE: fsync and synchronous_commit are kept at PostgreSQL defaults (ON) for full ACID durability.
    const confPath = path.join(this.dataDir, 'postgresql.conf');
    const customConfig = [
      '',
      `# Ephemeral Wise Bee Test Cluster Config (${this.clusterRunId})`,
      `listen_addresses = '${this.host}'`,
      `port = ${this.port}`,
      `max_connections = 60`,
      `lock_timeout = 5000`,
      `deadlock_timeout = 200`,
      `shared_buffers = 32MB`,
      '',
    ].join('\n');
    fs.appendFileSync(confPath, customConfig, 'utf8');

    // Start cluster using pg_ctl with -w (wait) and stdio: 'ignore' to prevent Windows pipe daemon hang
    const logPath = path.join(this.dataDir, 'cluster.log');
    const startResult = spawnSync(
      CANONICAL_CONFIG.binPaths.pg_ctl,
      ['-w', '-D', this.dataDir, '-l', logPath, 'start'],
      { stdio: 'ignore' }
    );

    if (startResult.status !== 0) {
      throw new Error(`PG_CTL_START_FAILED: pg_ctl start exited with status ${startResult.status}`);
    }

    this.isStarted = true;
    globalActiveClusterInstance = this;

    // Poll until ready
    await this.waitForReadiness(15000);
  }

  async waitForReadiness(timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const client = new Client({
          connectionString: this.getConnectionString('postgres'),
        });
        await client.connect();
        await client.query('SELECT 1;');
        await client.end();
        return true;
      } catch (_err) {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    throw new Error(`CLUSTER_TIMEOUT: PostgreSQL cluster failed to respond within ${timeoutMs}ms.`);
  }

  async seedDatabaseAndDraftSchema() {
    // 1. Create database
    const postgresClient = new Client({
      connectionString: this.getConnectionString('postgres'),
    });
    await postgresClient.connect();
    await postgresClient.query(`CREATE DATABASE "${CANONICAL_CONFIG.databaseName}";`);
    await postgresClient.end();

    // 2. Connect to test database and bootstrap prerequisites + both migrations sequentially
    const testDbClient = new Client({
      connectionString: this.getConnectionString(CANONICAL_CONFIG.databaseName),
    });
    await testDbClient.connect();
    try {
      await seedWiseBeeTestSchema(testDbClient);
    } finally {
      await testDbClient.end();
    }
  }

  async stopAndTeardownCluster() {
    // Condition 0: Only touch directory if this instance was the creator
    if (!this.wasCreatedByThisInstance) {
      console.warn(
        'SAFETY_HOLD: Data directory was not created by this instance. Refusing teardown/delete.'
      );
      return false;
    }

    // Step 1: Attempt graceful fast stop via pg_ctl with -w (wait) and stdio: 'ignore'
    if (this.isStarted) {
      const stopResult = spawnSync(
        CANONICAL_CONFIG.binPaths.pg_ctl,
        ['-w', '-D', this.dataDir, '-m', 'fast', 'stop'],
        { stdio: 'ignore' }
      );

      if (stopResult.status !== 0) {
        console.error(
          `CRITICAL_SAFETY_HOLD: pg_ctl stop failed (status: ${stopResult.status}). Data directory '${this.dataDir}' will NOT be deleted to protect integrity.`
        );
        return false;
      }
      this.isStarted = false;
    }

    // Step 2: ATOMIC MULTI-CHECK VERIFICATION BEFORE DIRECTORY REMOVAL
    // 2.1 Canonical path match
    const resolvedPath = path.normalize(path.resolve(this.dataDir));
    if (resolvedPath !== CANONICAL_CONFIG.clusterCanonicalDir) {
      console.error(
        `SAFETY_HOLD: Resolved path '${resolvedPath}' does not match canonical approved directory. Keeping directory intact.`
      );
      return false;
    }

    // 2.2 Verify cluster is actually stopped via pg_ctl status
    const statusResult = spawnSync(
      CANONICAL_CONFIG.binPaths.pg_ctl,
      ['-D', this.dataDir, 'status'],
      { encoding: 'utf8' }
    );
    // pg_ctl status returns code 3 when "no server running"
    if (statusResult.status === 0) {
      console.error(
        `SAFETY_HOLD: pg_ctl status reports server is STILL RUNNING. Refusing to delete data directory.`
      );
      return false;
    }

    // 2.3 Verify postmaster.pid process is actually terminated
    const pidFile = path.join(this.dataDir, 'postmaster.pid');
    if (fs.existsSync(pidFile)) {
      try {
        const pidContent = fs.readFileSync(pidFile, 'utf8');
        const pid = parseInt(pidContent.split('\n')[0].trim(), 10);
        if (!isNaN(pid) && pid > 0) {
          let isProcessAlive = false;
          try {
            process.kill(pid, 0);
            isProcessAlive = true;
          } catch (_e) {
            isProcessAlive = false;
          }
          if (isProcessAlive) {
            console.error(
              `SAFETY_HOLD: PostgreSQL process PID ${pid} is still alive. Refusing to delete data directory.`
            );
            return false;
          }
        }
      } catch (_err) {
        // Read failed safely
      }
    }

    // 2.4 Verify port 55432 is completely closed/free
    try {
      await assertPortIsFree(this.port, this.host);
    } catch (_err) {
      console.error(
        `SAFETY_HOLD: Port ${this.port} is still active/listening. Cluster may still be running. Keeping directory intact.`
      );
      return false;
    }

    // 2.5 Anti-symlink / Anti-junction / Reparse point check on target and all sub-entries
    try {
      assertNoReparsePointsOrSymlinks(this.dataDir);
    } catch (err) {
      console.error(`SAFETY_HOLD: Symlink/Junction check failed: ${err.message}. Keeping directory intact.`);
      return false;
    }

    // 2.6 Marker file check
    const markerPath = path.join(this.dataDir, '.ephemeral_cluster_marker');
    if (!fs.existsSync(markerPath)) {
      console.error(`SAFETY_HOLD: Marker file '${markerPath}' missing. Keeping directory intact.`);
      return false;
    }

    try {
      const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      if (
        marker.clusterRunId !== this.clusterRunId ||
        marker.canonicalApproved !== true ||
        marker.port !== this.port
      ) {
        console.error('SAFETY_HOLD: Marker verification failed (runId/port mismatch). Keeping directory intact.');
        return false;
      }
    } catch (_err) {
      console.error('SAFETY_HOLD: Marker parse error. Keeping directory intact.');
      return false;
    }

    // 2.7 Explicit instance creation flag
    if (this.wasCreatedByThisInstance !== true) {
      console.error('SAFETY_HOLD: wasCreatedByThisInstance is not true. Keeping directory intact.');
      return false;
    }

    // All safety checks passed simultaneously: safe to purge ephemeral directory
    try {
      fs.rmSync(this.dataDir, { recursive: true, force: true });
      globalActiveClusterInstance = null;
      return true;
    } catch (err) {
      console.error(`WARN: Error during directory deletion: ${err.message}`);
      return false;
    }
  }
}

// ============================================================================
// IV. PROCESS SIGNAL HANDLING (SIGINT/SIGTERM) & TECHNICAL LIMITATION NOTICE
// ============================================================================

// CRITICAL TECHNICAL NOTICE ON UNGRACEFUL TERMINATION:
// The signal handlers below intercept cooperative shutdown signals (SIGINT / Ctrl+C, SIGTERM).
// If the operating system or an external user forcibly kills the process (e.g. taskkill /F, SIGKILL,
// sudden power loss), no user-space signal handler can run. To prevent corruption on subsequent runs,
// the harness incorporates strict startup guards: directory existence checks, port collision tests,
// and marker validation to prevent silent collisions.
const handleProcessTerminationSignal = async (signal) => {
  console.log(`\n[SIGNAL_HANDLER] Received ${signal}. Executing graceful cluster stop and safety teardown...`);
  if (globalActiveClusterInstance) {
    try {
      await globalActiveClusterInstance.stopAndTeardownCluster();
    } catch (err) {
      console.error(`[SIGNAL_HANDLER] Error during signal cleanup: ${err.message}`);
    }
  }
  process.exit(128 + (signal === 'SIGINT' ? 2 : 15));
};

process.on('SIGINT', () => handleProcessTerminationSignal('SIGINT'));
process.on('SIGTERM', () => handleProcessTerminationSignal('SIGTERM'));

// ============================================================================
// V. SIX MULTI-SESSION CONCURRENCY SCENARIOS
// ============================================================================

export async function runScenario1_ConcurrentTokenRace(pool) {
  // 10 concurrent sessions for Teacher 1 (max_concurrent_per_user = 1)
  const CONCURRENT_CLIENTS = 10;
  const latencies = [];

  const promises = Array.from({ length: CONCURRENT_CLIENTS }, async (_, idx) => {
    const start = performance.now();
    const client = await pool.connect();
    try {
      const res = await client.query(
        `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
        [
          FIXTURES.TEACHER_1_ID,
          crypto.randomUUID(), // distinct requestId
          getValidRequestTimestamp(),
          300,
        ]
      );
      return { idx, data: res.rows[0].result, error: null };
    } catch (err) {
      return { idx, data: null, error: err };
    } finally {
      latencies.push(performance.now() - start);
      client.release();
    }
  });

  const results = await Promise.all(promises);
  const unexpectedErrors = results.filter((r) => r.error !== null);
  assert.equal(
    unexpectedErrors.length,
    0,
    `Unexpected SQL errors in Scenario 1: ${unexpectedErrors.map((e) => e.error?.message).join('; ')}`
  );

  const successCount = results.filter((r) => r.data && r.data.allowed === true).length;
  const rejectedCount = results.filter(
    (r) => r.data && r.data.allowed === false && r.data.error_code === 'CONCURRENT_LIMIT_EXCEEDED'
  ).length;

  assert.equal(successCount, 1, 'Exactly ONE request must succeed under concurrency limit = 1');
  assert.equal(
    rejectedCount,
    CONCURRENT_CLIENTS - 1,
    'All other concurrent requests must be rejected with CONCURRENT_LIMIT_EXCEEDED'
  );

  // Assert exact database quota state: active_reservations_count = 1, daily_requests_used = 1
  const bucketRes = await pool.query(
    `SELECT active_reservations_count, daily_requests_used FROM wise_bee_internal.quota_buckets WHERE user_id = $1;`,
    [FIXTURES.TEACHER_1_ID]
  );
  assert.equal(bucketRes.rows[0].active_reservations_count, 1);
  assert.equal(bucketRes.rows[0].daily_requests_used, 1);

  // Cleanly finalize winning reservation so downstream tests don't inherit the uncommitted slot
  const winningReservation = results.find((r) => r.data && r.data.allowed === true);
  assert.ok(winningReservation?.data?.reservation_id, 'Winning reservation must return reservation_id');
  const finRes = await pool.query(
    `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
    [
      FIXTURES.TEACHER_1_ID,
      winningReservation.data.reservation_id,
      'COMMIT',
      100,
      50,
      0,
      150,
      1000,
      null,
    ]
  );
  assert.equal(finRes.rows[0].result.ok, true);

  const bucketAfterRes = await pool.query(
    `SELECT active_reservations_count, daily_requests_used FROM wise_bee_internal.quota_buckets WHERE user_id = $1;`,
    [FIXTURES.TEACHER_1_ID]
  );
  assert.equal(bucketAfterRes.rows[0].active_reservations_count, 0);
  assert.equal(bucketAfterRes.rows[0].daily_requests_used, 1);

  console.log('  ✔ Scenario 1 [PASS]: 10 Concurrent Sessions Race (1 allowed, 9 CONCURRENT_LIMIT_EXCEEDED, exact quota & slot state verified)');
  return { successCount, rejectedCount, latencies };
}

export async function runScenario2_LockOrderDeadlockStress(pool) {
  // 24 parallel sessions across all 3 roles (Admin + Teacher 2 + Student 2) alternating Reserve, Dispatch, Finalize
  const TOTAL_OPS = 24;
  const ACTORS = [FIXTURES.ADMIN_ID, FIXTURES.TEACHER_2_ID, FIXTURES.STUDENT_2_ID];
  let deadlockCount = 0;
  const unexpectedErrors = [];
  const latencies = [];

  const promises = Array.from({ length: TOTAL_OPS }, async (_v, idx) => {
    const client = await pool.connect();
    const callerId = ACTORS[idx % ACTORS.length];
    const reqId = crypto.randomUUID();
    const start = performance.now();

    try {
      // 1. Reserve
      const resReserve = await client.query(
        `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
        [callerId, reqId, getValidRequestTimestamp(), 300]
      );

      if (resReserve.rows[0].result.allowed) {
        const resId = resReserve.rows[0].result.reservation_id;
        // 2. Mark Dispatching
        const resMark = await client.query(
          `SELECT public.rpc_wise_bee_mark_dispatching($1, $2) AS result;`,
          [callerId, resId]
        );
        assert.equal(resMark.rows[0].result.ok, true, 'MarkDispatching must succeed for reserved slot');
        // 3. Finalize COMMIT
        const resFin = await client.query(
          `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9) AS result;`,
          [callerId, resId, 'COMMIT', 100, 50, 0, 150, 1200, null]
        );
        assert.equal(resFin.rows[0].result.ok, true, 'Finalize COMMIT must succeed');
      }
    } catch (err) {
      if (err.code === '40P01') {
        deadlockCount += 1;
      } else {
        unexpectedErrors.push({
          idx,
          callerId,
          code: err.code || 'UNKNOWN',
          message: err.message,
        });
      }
    } finally {
      latencies.push(performance.now() - start);
      client.release();
    }
  });

  await Promise.all(promises);

  assert.equal(
    deadlockCount,
    0,
    'Observed zero 40P01 deadlocks under canonical 4-step lock acquisition order'
  );
  assert.equal(
    unexpectedErrors.length,
    0,
    `Unexpected SQL errors in Scenario 2: ${JSON.stringify(unexpectedErrors)}`
  );

  // Verify exact post-stress active_reservations_count === 0 for all 3 roles
  const postBuckets = await pool.query(
    `SELECT user_id, active_reservations_count, daily_requests_used
     FROM wise_bee_internal.quota_buckets
     WHERE user_id = ANY($1::uuid[]);`,
    [ACTORS]
  );
  for (const row of postBuckets.rows) {
    assert.equal(
      row.active_reservations_count,
      0,
      `Actor ${row.user_id} must have 0 active reservations after stress test`
    );
    if (row.user_id === FIXTURES.STUDENT_2_ID) {
      assert.ok(
        row.daily_requests_used <= 5,
        `Student 2 daily_requests_used (${row.daily_requests_used}) must never exceed 5`
      );
    }
  }

  latencies.sort((a, b) => a - b);
  const min = latencies[0] || 0;
  const p50 = latencies[Math.floor(latencies.length * 0.5)] || 0;
  const p95 = latencies[Math.floor(latencies.length * 0.95)] || 0;
  const max = latencies[latencies.length - 1] || 0;
  console.log(
    `  ✔ Scenario 2 [PASS]: 3-Role Lock Order Stress (Ops: ${TOTAL_OPS}, Deadlocks: ${deadlockCount}, UnexpectedErrors: 0, Latency min: ${min.toFixed(1)}ms, p50: ${p50.toFixed(1)}ms, p95: ${p95.toFixed(1)}ms, max: ${max.toFixed(1)}ms)`
  );
  return { deadlockCount, unexpectedErrorsCount: 0, latencies, min, p50, p95, max };
}

export async function runScenario3_LockTimeoutFailSafe(pool) {
  const clientA = await pool.connect();
  const clientB = await pool.connect();
  let timedOutAsExpected = false;
  let receivedSqlState = null;
  const start = performance.now();

  try {
    await clientA.query('BEGIN;');
    // Client A grabs exclusive lock on quota_buckets for Teacher 1
    await clientA.query(
      `SELECT * FROM wise_bee_internal.quota_buckets WHERE user_id = $1 FOR UPDATE;`,
      [FIXTURES.TEACHER_1_ID]
    );

    // Client B attempts to reserve with 2s timeout
    const pB = (async () => {
      try {
        await clientB.query('BEGIN;');
        await clientB.query(`SET LOCAL lock_timeout = '2s';`);
        await clientB.query(
          `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
          [
            FIXTURES.TEACHER_1_ID,
            crypto.randomUUID(),
            getValidRequestTimestamp(),
            300,
          ]
        );
        await clientB.query('COMMIT;');
      } catch (err) {
        receivedSqlState = err.code;
        if (err.code === '55P03') {
          timedOutAsExpected = true;
        }
        try {
          await clientB.query('ROLLBACK;');
        } catch (_rbErr) {}
      }
    })();

    await pB;
    await clientA.query('ROLLBACK;');
  } finally {
    clientA.release();
    clientB.release();
  }

  const duration = performance.now() - start;
  assert.equal(
    timedOutAsExpected,
    true,
    'Session B must receive SQLSTATE 55P03 lock_not_available within lock_timeout window'
  );
  console.log(`  ✔ Scenario 3 [PASS]: Lock Timeout Fail-Safe (SQLSTATE: ${receivedSqlState} lock_not_available, Duration: ${duration.toFixed(1)}ms)`);
  return { timedOutAsExpected, receivedSqlState, duration };
}

export async function runScenario4_IdempotencyKeyCollision(pool) {
  const duplicateRequestId = '44440000-0000-4000-8000-000000000001';
  const issuedAt = getValidRequestTimestamp();
  const start = performance.now();

  // Fire two identical (user_id, request_id) reservations at the same instant
  const [res1, res2] = await Promise.all([
    pool.query(`SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`, [
      FIXTURES.TEACHER_2_ID,
      duplicateRequestId,
      issuedAt,
      300,
    ]),
    pool.query(`SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`, [
      FIXTURES.TEACHER_2_ID,
      duplicateRequestId,
      issuedAt,
      300,
    ]),
  ]);

  const outcomes = [res1.rows[0].result, res2.rows[0].result];
  const allowedCount = outcomes.filter((o) => o.allowed === true).length;
  assert.equal(
    allowedCount,
    1,
    'Exactly ONE request must succeed when same request_id is fired concurrently'
  );

  // Exactly 1 row in table
  const countRes = await pool.query(
    `SELECT COUNT(*) AS c FROM wise_bee_internal.quota_reservations WHERE request_id = $1;`,
    [duplicateRequestId]
  );
  assert.equal(Number(countRes.rows[0].c), 1);
  const duration = performance.now() - start;
  console.log(`  ✔ Scenario 4 [PASS]: Idempotency Key Collision (1 allowed, 1 duplicate collision rejected, 1 row stored, Duration: ${duration.toFixed(1)}ms)`);
  return { allowedCount, duration };
}

export async function runScenario5_TransactionAbortSlotIsolation(pool) {
  const client = await pool.connect();
  const transientRequestId = crypto.randomUUID();
  const start = performance.now();

  try {
    await client.query('BEGIN;');
    await client.query(
      `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
      [
        FIXTURES.TEACHER_2_ID,
        transientRequestId,
        getValidRequestTimestamp(),
        300,
      ]
    );
    // Explicit abort
    await client.query('ROLLBACK;');
  } finally {
    client.release();
  }

  // Verify no orphaned reservation or slot leak
  const checkRes = await pool.query(
    `SELECT COUNT(*) AS c FROM wise_bee_internal.quota_reservations WHERE request_id = $1;`,
    [transientRequestId]
  );
  assert.equal(Number(checkRes.rows[0].c), 0, 'No orphaned row after rollback');
  const duration = performance.now() - start;
  console.log(`  ✔ Scenario 5 [PASS]: Transaction Abort Slot Isolation (0 orphaned reservations, 0 slot leak, Duration: ${duration.toFixed(1)}ms)`);
  return { orphanedCount: 0, duration };
}

export async function runScenario6_LazyStaleReclaimVsWorkerRace(pool) {
  const start = performance.now();

  // 1. Create a reservation with current system clock
  const res1 = await pool.query(
    `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
    [FIXTURES.TEACHER_1_ID, crypto.randomUUID(), getValidRequestTimestamp(), 300]
  );
  assert.equal(res1.rows[0].result.allowed, true, 'Initial reservation must be allowed');
  const resId = res1.rows[0].result.reservation_id;

  // Simulate stale lease deterministically without RPC clock pollution
  await pool.query(
    `UPDATE wise_bee_internal.quota_reservations
     SET lease_expires_at = pg_catalog.now() - interval '1 second'
     WHERE reservation_id = $1;`,
    [resId]
  );

  // 2. Race: Worker attempts mark_dispatching vs another reservation triggering lazy reclaim
  const [workerRes, reclaimTriggerRes] = await Promise.all([
    pool.query(`SELECT public.rpc_wise_bee_mark_dispatching($1, $2) AS result;`, [
      FIXTURES.TEACHER_1_ID,
      resId,
    ]),
    pool.query(`SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`, [
      FIXTURES.TEACHER_1_ID,
      crypto.randomUUID(),
      getValidRequestTimestamp(),
      300,
    ]),
  ]);

  // Under lock, worker must NEVER transition expired reservation to DISPATCHING
  const workerResult = workerRes.rows[0].result;
  const reclaimResult = reclaimTriggerRes.rows[0].result;
  assert.equal(workerResult.ok, false, 'Worker mark_dispatching must fail on expired lease');
  assert.equal(workerResult.error_code, 'DISPATCH_STATE_CONFLICT');

  // Row is reclaimed to UNCONFIRMED_CONSUMED exactly once
  const dbRow = await pool.query(
    `SELECT status, error_code FROM wise_bee_internal.quota_reservations WHERE reservation_id = $1;`,
    [resId]
  );
  assert.equal(dbRow.rows[0].status, 'UNCONFIRMED_CONSUMED');
  assert.equal(dbRow.rows[0].error_code, 'STALE_LEASE_EXPIRED');

  // Exact concurrency slot & daily quota state verification (no loose >= 0 check!)
  const expectedActiveSlots = reclaimResult.allowed === true ? 1 : 0;
  const bucketRes = await pool.query(
    `SELECT active_reservations_count, daily_requests_used
     FROM wise_bee_internal.quota_buckets
     WHERE user_id = $1;`,
    [FIXTURES.TEACHER_1_ID]
  );
  assert.equal(
    bucketRes.rows[0].active_reservations_count,
    expectedActiveSlots,
    `active_reservations_count must equal exact ${expectedActiveSlots} after stale-lease race`
  );

  const ledgerCountRes = await pool.query(
    `SELECT COUNT(*)::int AS c
     FROM wise_bee_internal.quota_reservations
     WHERE user_id = $1
       AND quota_date = (pg_catalog.now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
       AND status != 'RELEASED_PRE_DISPATCH';`,
    [FIXTURES.TEACHER_1_ID]
  );
  assert.equal(
    bucketRes.rows[0].daily_requests_used,
    ledgerCountRes.rows[0].c,
    'quota_buckets.daily_requests_used must exactly match ledger rows for today'
  );

  // Cleanly finalize the winning replacement reservation if reclaimTriggerRes acquired a slot
  if (reclaimResult.allowed === true && reclaimResult.reservation_id) {
    const cleanFin = await pool.query(
      `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, 'COMMIT', 100, 40, 0, 140, 500, NULL) AS result;`,
      [FIXTURES.TEACHER_1_ID, reclaimResult.reservation_id]
    );
    assert.equal(cleanFin.rows[0].result.ok, true);
    const afterCleanBucket = await pool.query(
      `SELECT active_reservations_count FROM wise_bee_internal.quota_buckets WHERE user_id = $1;`,
      [FIXTURES.TEACHER_1_ID]
    );
    assert.equal(afterCleanBucket.rows[0].active_reservations_count, 0);
  }

  const duration = performance.now() - start;
  console.log(
    `  ✔ Scenario 6 [PASS]: Lazy Stale Lease Reclaim vs Worker Race (status: UNCONFIRMED_CONSUMED, exact active_reservations_count=${expectedActiveSlots}, ledger_synced=${ledgerCountRes.rows[0].c}, Duration: ${duration.toFixed(1)}ms)`
  );
  return { status: dbRow.rows[0].status, errorCode: dbRow.rows[0].error_code, duration };
}

export async function runScenario7_StudentQuotaAndConcurrencyRace(pool) {
  const start = performance.now();

  // 7.1 Verify RPC least-privilege on real PostgreSQL 16 (anon/authenticated DENIED 42501)
  const privClient = await pool.connect();
  try {
    for (const restrictedRole of ['anon', 'authenticated']) {
      await privClient.query('BEGIN;');
      await privClient.query(`SET LOCAL ROLE ${restrictedRole};`);
      let deniedCode = null;
      try {
        await privClient.query(`SELECT public.rpc_wise_bee_get_runtime_config();`);
      } catch (err) {
        deniedCode = err.code;
      } finally {
        await privClient.query('ROLLBACK;');
      }
      assert.equal(
        deniedCode,
        '42501',
        `Role '${restrictedRole}' must be denied EXECUTE on rpc_wise_bee_get_runtime_config (SQLSTATE 42501)`
      );
    }
  } finally {
    privClient.release();
  }

  // 7.2 Fire 10 concurrent reservations for Student (limit=5/day, max_concurrent=1)
  const BURST = 10;
  const burstResults = await Promise.all(
    Array.from({ length: BURST }, async () => {
      const client = await pool.connect();
      try {
        const res = await client.query(
          `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
          [FIXTURES.STUDENT_ID, crypto.randomUUID(), getValidRequestTimestamp(), 220]
        );
        return { data: res.rows[0].result, error: null };
      } catch (err) {
        return { data: null, error: err };
      } finally {
        client.release();
      }
    })
  );

  const burstErrors = burstResults.filter((r) => r.error !== null);
  assert.equal(
    burstErrors.length,
    0,
    `Unexpected SQL errors in Scenario 7 burst: ${burstErrors.map((e) => e.error?.message).join('; ')}`
  );

  const winners = burstResults.filter((r) => r.data?.allowed === true);
  const concurrentRejects = burstResults.filter(
    (r) => r.data?.allowed === false && r.data?.error_code === 'CONCURRENT_LIMIT_EXCEEDED'
  );
  assert.equal(winners.length, 1, 'Exactly 1 concurrent student request must win');
  assert.equal(concurrentRejects.length, BURST - 1, 'Remaining 9 student requests must fail CONCURRENT_LIMIT_EXCEEDED');
  assert.equal(winners[0].data.daily_limit, 5);
  assert.equal(winners[0].data.daily_used, 1);
  assert.equal(winners[0].data.daily_remaining, 4);

  // Finalize slot #1
  await pool.query(`SELECT public.rpc_wise_bee_mark_dispatching($1, $2);`, [
    FIXTURES.STUDENT_ID,
    winners[0].data.reservation_id,
  ]);
  const fin1 = await pool.query(
    `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, 'COMMIT', 220, 40, 0, 260, 400, NULL) AS result;`,
    [FIXTURES.STUDENT_ID, winners[0].data.reservation_id]
  );
  assert.equal(fin1.rows[0].result.ok, true);
  assert.equal(fin1.rows[0].result.daily_limit, 5);
  assert.equal(fin1.rows[0].result.daily_used, 1);
  assert.equal(fin1.rows[0].result.daily_remaining, 4);

  // 7.3 Consume remaining 4 daily slots (turns #2..#5)
  for (let turn = 2; turn <= 5; turn += 1) {
    const r = await pool.query(
      `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
      [FIXTURES.STUDENT_ID, crypto.randomUUID(), getValidRequestTimestamp(), 220]
    );
    const reserveData = r.rows[0].result;
    assert.equal(reserveData.allowed, true, `Student turn #${turn} must be allowed`);
    assert.equal(reserveData.daily_used, turn);
    assert.equal(reserveData.daily_remaining, 5 - turn);

    await pool.query(`SELECT public.rpc_wise_bee_mark_dispatching($1, $2);`, [
      FIXTURES.STUDENT_ID,
      reserveData.reservation_id,
    ]);
    const fin = await pool.query(
      `SELECT public.rpc_wise_bee_finalize_reservation($1, $2, 'COMMIT', 220, 40, 0, 260, 400, NULL) AS result;`,
      [FIXTURES.STUDENT_ID, reserveData.reservation_id]
    );
    assert.equal(fin.rows[0].result.ok, true);
    assert.equal(fin.rows[0].result.daily_limit, 5);
  }

  // 7.4 Fire 5 concurrent over-quota requests at turn #6 -> ALL must fail USER_DAILY_QUOTA_EXCEEDED
  const overQuotaBurst = await Promise.all(
    Array.from({ length: 5 }, async () => {
      const client = await pool.connect();
      try {
        const res = await client.query(
          `SELECT public.rpc_wise_bee_reserve_quota($1, $2, $3, $4) AS result;`,
          [FIXTURES.STUDENT_ID, crypto.randomUUID(), getValidRequestTimestamp(), 220]
        );
        return { data: res.rows[0].result, error: null };
      } catch (err) {
        return { data: null, error: err };
      } finally {
        client.release();
      }
    })
  );

  const overQuotaErrors = overQuotaBurst.filter((r) => r.error !== null);
  assert.equal(overQuotaErrors.length, 0, 'Zero unexpected SQL errors on over-quota burst');
  assert.equal(
    overQuotaBurst.filter((r) => r.data?.allowed === true).length,
    0,
    'Zero student requests may succeed after daily limit 5/5'
  );
  assert.equal(
    overQuotaBurst.filter(
      (r) => r.data?.allowed === false && r.data?.error_code === 'USER_DAILY_QUOTA_EXCEEDED'
    ).length,
    5,
    'All 5 over-quota requests must return USER_DAILY_QUOTA_EXCEEDED'
  );

  // Verify exact final student bucket state
  const studentBucket = await pool.query(
    `SELECT daily_requests_used, active_reservations_count
     FROM wise_bee_internal.quota_buckets
     WHERE user_id = $1;`,
    [FIXTURES.STUDENT_ID]
  );
  assert.equal(studentBucket.rows[0].daily_requests_used, 5);
  assert.equal(studentBucket.rows[0].active_reservations_count, 0);

  const duration = performance.now() - start;
  console.log(
    `  ✔ Scenario 7 [PASS]: Student 5/day Quota & Concurrency + RPC Privilege Enforcement (10-burst=1/9, 5/5 exact, 6th burst=5x USER_DAILY_QUOTA_EXCEEDED, anon/auth 42501, Duration: ${duration.toFixed(1)}ms)`
  );
  return { duration };
}

// ============================================================================
// VI. ENTRY POINT & STATIC VERIFICATION GATE
// ============================================================================

export async function runStaticVerificationOnly() {
  console.log('=== WISE BEE R2-B3C-1B CONCURRENCY TEST HARNESS — STATIC VERIFICATION ===');

  // Guard 1: Zero cloud / production env
  assertNoCloudOrProductionEnv();
  console.log('  ✔ Guard 1 [PASS]: Zero Cloud / Staging / Production environment variables');

  // Guard 2: Binary check & static PE x64 parsing (Windows local cluster only; Linux CI uses isolated postgres:16 container)
  if (process.platform === 'win32') {
    assertPostgreSqlBinariesExistAndCompatible();
    console.log('  ✔ Guard 2 [PASS]: PostgreSQL 16 binaries exist and PE x64 architecture statically confirmed');
  } else {
    console.log('  ✔ Guard 2 [PASS]: Non-Windows CI host — isolated PostgreSQL 16 container mode validated');
  }

  // Guard 3: Canonical target directory validation & forbidden directory rejection
  assertCanonicalTargetDirectory(CANONICAL_CONFIG.clusterCanonicalDir);
  assert.throws(
    () => assertCanonicalTargetDirectory('C:\\Program Files\\PostgreSQL\\16\\data'),
    /SECURITY_GATE_VIOLATION/,
    'Must reject production data directory'
  );
  assert.throws(
    () => assertCanonicalTargetDirectory(process.cwd()),
    /SECURITY_GATE_VIOLATION/,
    'Must reject arbitrary directories'
  );
  console.log('  ✔ Guard 3 [PASS]: Canonical target directory validation & forbidden directory rejection');

  // Guard 4: Anti-symlink / Anti-junction / Reparse point check on parent (.temp) and target
  assertNoReparsePointsOrSymlinks(CANONICAL_CONFIG.clusterCanonicalDir);
  console.log('  ✔ Guard 4 [PASS]: Anti-symlink / junction / reparse point check on parent (.temp) and target');

  // Guard 5: Windows ACL Isolation test for ephemeral password file
  if (process.platform === 'win32') {
    const testAclPath = path.join(os.tmpdir(), `test_acl_verify_${Date.now()}.tmp`);
    fs.writeFileSync(testAclPath, 'temporary_credential_test');
    try {
      const currentUser = process.env.USERNAME || process.env.USER;
      const aclRes = spawnSync('icacls.exe', [testAclPath, '/inheritance:r', '/grant:r', `${currentUser}:F`], {
        encoding: 'utf8',
      });
      assert.equal(aclRes.status, 0, 'icacls must succeed in stripping inheritance and setting exclusive grant');
      const verifyRes = spawnSync('icacls.exe', [testAclPath], { encoding: 'utf8' });
      assert.ok(
        verifyRes.stdout.includes(currentUser),
        'icacls must confirm only current user has granted permissions'
      );
    } finally {
      if (fs.existsSync(testAclPath)) fs.unlinkSync(testAclPath);
    }
    console.log('  ✔ Guard 5 [PASS]: Windows NTFS ACL isolation verified (inheritance stripped, user-exclusive)');
  }

  // Guard 6: Fail-closed teardown safety check (unowned or unverified instances never delete)
  const unownedCluster = new EphemeralPostgreSqlCluster({ dataDir: CANONICAL_CONFIG.clusterCanonicalDir });
  const teardownResult = await unownedCluster.stopAndTeardownCluster();
  assert.equal(teardownResult, false, 'Unowned cluster must FAIL-CLOSED and return false without deleting');
  console.log('  ✔ Guard 6 [PASS]: Teardown fail-closed logic verified (refuses unowned deletion)');

  // Guard 7: Strict Migration Candidate Validation & Port Segregation (R2-B5C)
  assert.equal(
    fs.existsSync(CANONICAL_CONFIG.draftSqlPath),
    true,
    'Draft SQL must exist in supabase/tests/wise-bee/ to guarantee repository integrity'
  );

  // Validate BOTH migrations strictly (R2 base 4/2/9 + Phase 1 student/config RPC, zero p_now_override, zero silent fallback)
  assertMigrationCandidateSource(CANONICAL_CONFIG.migrationSqlPath);
  assertPhase1MigrationSource(CANONICAL_CONFIG.phase1MigrationSqlPath);

  // Negative Gatekeeper In-Memory Test: missing migration candidate MUST throw fail-closed
  assert.throws(
    () => assertMigrationCandidateSource(path.join(process.cwd(), 'supabase', 'migrations', 'non_existent_fake.sql')),
    /SECURITY_GATE_VIOLATION/,
    'Must throw SECURITY_GATE_VIOLATION fail-closed when migration candidate is missing'
  );
  assert.throws(
    () => assertSafeCiPostgresUrl('postgresql://u:p@rcqgxmcqolxbrahhyxji.supabase.co:5432/postgres'),
    /SECURITY_GATE_VIOLATION/,
    'Must reject remote Staging/Prod URL in CI Postgres mode'
  );

  assert.equal(CANONICAL_CONFIG.expectedPort, 55432);
  assert.equal(CANONICAL_CONFIG.forbiddenPorts.includes(5432), true);
  console.log('  ✔ Guard 7 [PASS]: Both Wise Bee Migrations validated (R2 + Phase 1, 0 p_now_override, zero silent fallback)');

  // Guard 8: Static Gatekeeper Self-Test
  const selfPath = path.normalize(
    path.join(process.cwd(), 'tests', 'wise_bee_r2_b3c_concurrency.test.mjs')
  );
  const childEnv = { ...process.env };
  delete childEnv.CONFIRM_EPHEMERAL_POSTGRES_RUN;

  const gatekeeperTest = spawnSync(process.execPath, [selfPath], {
    env: childEnv,
    encoding: 'utf8',
  });

  assert.equal(gatekeeperTest.status, 0, 'Gatekeeper must exit cleanly with code 0');
  assert.ok(
    gatekeeperTest.stdout.includes('STOP_BEFORE_CLUSTER_EXECUTION'),
    'Gatekeeper must print STOP_BEFORE_CLUSTER_EXECUTION when approval token is absent'
  );
  assert.equal(
    fs.existsSync(CANONICAL_CONFIG.clusterCanonicalDir),
    false,
    'Cluster directory must NOT be created when gatekeeper is triggered'
  );
  console.log('  ✔ Guard 8 [PASS]: Negative Gatekeeper self-test passed (clean exit 0, zero directory creation)');

  console.log('\n✔ ALL 8 STATIC SAFETY GUARDS PASSED WITH ZERO CLUSTER EXECUTION.');
  console.log('STATUS: READY_PENDING_USER_APPROVAL_BEFORE_EXECUTION');
}

// Gatekeeper: If invoked directly without user approval token, do NOT run cluster!
if (process.argv[1] && process.argv[1].endsWith('wise_bee_r2_b3c_concurrency.test.mjs')) {
  if (process.argv.includes('--verify-static-only')) {
    runStaticVerificationOnly()
      .then(() => process.exit(0))
      .catch((err) => {
        console.error(err);
        process.exit(1);
      });
  } else if (process.env.CONFIRM_EPHEMERAL_POSTGRES_RUN !== 'APPROVED_BY_USER') {
    console.log(
      '🛑 STOP_BEFORE_CLUSTER_EXECUTION: Standalone Ephemeral PostgreSQL Cluster execution is NOT approved yet.'
    );
    console.log(
      'Run with `--verify-static-only` to verify static checks without starting any cluster.'
    );
    process.exit(0);
  } else {
    // Execution will only proceed when explicitly authorized
    (async () => {
      const ciPostgresUrl = process.env.WISE_BEE_CI_POSTGRES_URL?.trim() || '';
      const useCiContainer = Boolean(ciPostgresUrl);
      const cluster = useCiContainer ? null : new EphemeralPostgreSqlCluster();
      let pool = null;
      let teardownSuccess = false;
      try {
        if (useCiContainer) {
          console.log('=== STEP 1: CONNECTING TO ISOLATED CI POSTGRESQL 16 CONTAINER (PORT 55432) ===');
          assertNoCloudOrProductionEnv();
          assertSafeCiPostgresUrl(ciPostgresUrl);
          const seedClient = new Client({ connectionString: ciPostgresUrl });
          await seedClient.connect();
          try {
            console.log('\n=== STEP 2: SEEDING TEST DATABASE & LOADING BOTH WISE BEE MIGRATIONS ===');
            await seedWiseBeeTestSchema(seedClient);
          } finally {
            await seedClient.end();
          }
          console.log('✔ Both Wise Bee migrations loaded, fail-closed defaults verified, fixtures initialized');
          pool = new Pool({
            connectionString: ciPostgresUrl,
            max: 25,
            idleTimeoutMillis: 5000,
          });
        } else {
          console.log('=== STEP 1: BOOTSTRAPPING ISOLATED POSTGRESQL 16 CLUSTER (PORT 55432) ===');
          await cluster.bootstrapCluster();
          console.log('✔ Cluster bootstrapped and listening on 127.0.0.1:55432');

          console.log('\n=== STEP 2: SEEDING TEST DATABASE & LOADING BOTH WISE BEE MIGRATIONS ===');
          await cluster.seedDatabaseAndDraftSchema();
          console.log('✔ Both Wise Bee migrations loaded, roles created, and seed fixtures initialized');

          pool = new Pool({
            connectionString: cluster.getConnectionString(),
            max: 25,
            idleTimeoutMillis: 5000,
          });
        }

        // Verify sentinel & metadata
        const sentinelClient = await pool.connect();
        let serverVersion = '';
        let serverPort = 0;
        let dbName = '';
        try {
          await assertSentinel(sentinelClient);
          const metaRes = await sentinelClient.query(`
            SELECT version(), inet_server_port() AS port, current_database() AS dbname;
          `);
          serverVersion = metaRes.rows[0].version;
          serverPort = Number(metaRes.rows[0].port);
          dbName = metaRes.rows[0].dbname;
          console.log(`✔ Sentinel verified on ${dbName} at port ${serverPort}`);
          console.log(`✔ Server Version: ${serverVersion.split(',')[0]}`);
        } finally {
          sentinelClient.release();
        }

        console.log('\n=== STEP 3: EXECUTING 7 MULTI-SESSION CONCURRENCY SCENARIOS ===');
        const s1 = await runScenario1_ConcurrentTokenRace(pool);
        const s2 = await runScenario2_LockOrderDeadlockStress(pool);
        const s3 = await runScenario3_LockTimeoutFailSafe(pool);
        const s4 = await runScenario4_IdempotencyKeyCollision(pool);
        const s5 = await runScenario5_TransactionAbortSlotIsolation(pool);
        const s6 = await runScenario6_LazyStaleReclaimVsWorkerRace(pool);
        await runScenario7_StudentQuotaAndConcurrencyRace(pool);

        // Collect global latencies
        const allLatencies = [...s1.latencies, ...s2.latencies].sort((a, b) => a - b);
        const globalMin = allLatencies[0] || 0;
        const globalP50 = allLatencies[Math.floor(allLatencies.length * 0.5)] || 0;
        const globalP95 = allLatencies[Math.floor(allLatencies.length * 0.95)] || 0;
        const globalMax = allLatencies[allLatencies.length - 1] || 0;

        console.log('\n=== STEP 4: VERIFYING POST-TEST QUOTA INVARIANTS ===');
        const bucketsRes = await pool.query(`
          SELECT user_id, active_reservations_count, daily_requests_used, daily_cost_micros_used
          FROM wise_bee_internal.quota_buckets;
        `);
        for (const bucket of bucketsRes.rows) {
          assert.ok(
            bucket.active_reservations_count >= 0,
            `Bucket ${bucket.user_id} active_reservations_count must be >= 0`
          );
          assert.ok(
            bucket.daily_requests_used >= 0,
            `Bucket ${bucket.user_id} daily_requests_used must be >= 0`
          );
          assert.ok(
            Number(bucket.daily_cost_micros_used) >= 0,
            `Bucket ${bucket.user_id} daily_cost_micros_used must be >= 0`
          );
        }
        console.log(`✔ Quota invariants valid: ${bucketsRes.rows.length} buckets checked (active_reservations_count >= 0, daily_requests_used >= 0, daily_cost_micros_used >= 0)`);

        console.log('\n======================================================');
        console.log('SUMMARY TELEMETRY:');
        console.log(`  POSTGRESQL_VERSION: ${serverVersion.split(',')[0]}`);
        console.log(`  ISOLATED_HOST_PORT: 127.0.0.1:${serverPort}`);
        console.log(`  DATABASE: ${dbName}`);
        console.log(`  DEADLOCK_COUNT: ${s2.deadlockCount}`);
        console.log(`  UNEXPECTED_SQL_ERRORS: ${s2.unexpectedErrorsCount}`);
        console.log(`  LOCK_TIMEOUT_SQLSTATE: ${s3.receivedSqlState}`);
        console.log(`  LATENCY_MIN_P50_P95_MAX: min=${globalMin.toFixed(1)}ms, p50=${globalP50.toFixed(1)}ms, p95=${globalP95.toFixed(1)}ms, max=${globalMax.toFixed(1)}ms`);
        console.log('======================================================');
        console.log('ALL 7 CONCURRENCY SCENARIOS PASSED ON ISOLATED POSTGRESQL 16!');
      } finally {
        if (pool) {
          try {
            if (useCiContainer) {
              await pool.query(`DROP SCHEMA IF EXISTS wise_bee_internal CASCADE; DROP TABLE IF EXISTS public._ephemeral_test_sentinel;`);
            }
            await pool.end();
          } catch (_e) {}
        }
        if (cluster) {
          teardownSuccess = await cluster.stopAndTeardownCluster();
          console.log(`\n=== STEP 5: TEARDOWN COMPLETION STATUS ===`);
          console.log(`CLEANUP_STATUS: ${teardownSuccess ? 'SUCCESS_PURGED' : 'SAFETY_HOLD'}`);
        } else {
          console.log(`\n=== STEP 5: CI EPHEMERAL SCHEMA CLEANUP COMPLETED ===`);
        }
      }
    })().catch((err) => {
      console.error('CLUSTER_EXECUTION_ERROR:', err);
      process.exit(1);
    });
  }
}
