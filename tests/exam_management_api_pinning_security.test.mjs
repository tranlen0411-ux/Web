// tests/exam_management_api_pinning_security.test.mjs
// PHASE 75BW — EXAM MANAGEMENT API SAFE PROJECT PINNING PATCH TEST SUITE
// Tests resolveRuntimeConfig, validateProjectUrl, and all Project Pinning / Fail-Closed gates offline.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveRuntimeConfig,
  validateProjectUrl,
  APPROVED_STAGING_HOSTNAME,
  APPROVED_PRODUCTION_CORE_HOSTNAME,
  APPROVED_PRODUCTION_EXAM_HOSTNAME,
} from '../supabase/functions/_shared/examRuntime.ts';

test('EXAM MANAGEMENT API — SAFE PROJECT PINNING SECURITY GATE SUITE', async (t) => {

  const STAGING_URL = 'https://rcqgxmcqolxbrahhyxji.supabase.co';
  const PROD_CORE_URL = 'https://nddimmxpymipalpxlops.supabase.co';
  const PROD_EXAM_URL = 'https://szptvqkoiphrhlionfoh.supabase.co';
  const FAKE_ANON_KEY = 'test-anon-key';
  const FAKE_SERVICE_KEY = 'test-service-role-key';

  // --------------------------------------------------------------------------
  // 1. STAGING SINGLE-PROJECT MODE: VALID BASELINE
  // --------------------------------------------------------------------------
  await t.test('1. STAGING VALID: Matches APPROVED_STAGING_HOSTNAME and EXAM_RUNTIME_MODE=staging -> PASS', () => {
    const env = {
      SUPABASE_URL: STAGING_URL,
      SUPABASE_ANON_KEY: FAKE_ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_KEY,
      EXAM_RUNTIME_MODE: 'staging',
    };

    const cfg = resolveRuntimeConfig((key) => env[key]);
    assert.ok(cfg !== null, 'Config must resolve successfully on valid Staging');
    assert.strictEqual(cfg.mode, 'single-project');
    assert.strictEqual(cfg.coreUrl, STAGING_URL);
    assert.strictEqual(cfg.examUrl, STAGING_URL);
    assert.strictEqual(cfg.coreAnonKey, FAKE_ANON_KEY);
    assert.strictEqual(cfg.coreServiceKey, FAKE_SERVICE_KEY);
    assert.strictEqual(cfg.examServiceKey, FAKE_SERVICE_KEY);
  });

  // --------------------------------------------------------------------------
  // 2. STAGING HOSTNAME PINNING & MALFORMED URL CHECKS
  // --------------------------------------------------------------------------
  await t.test('2. REJECT WRONG HOSTNAME: Foreign or spoofed hostname in SUPABASE_URL -> REJECT', () => {
    const foreignUrls = [
      'https://malicious-project.supabase.co',
      'https://rcqgxmcqolxbrahhyxji.evil.com',
      'https://szptvqkoiphrhlionfoh.supabase.co', // Production Exam in Staging
      'https://nddimmxpymipalpxlops.supabase.co', // Production Core in Staging
    ];

    for (const badUrl of foreignUrls) {
      const env = {
        SUPABASE_URL: badUrl,
        SUPABASE_ANON_KEY: FAKE_ANON_KEY,
        SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_KEY,
        EXAM_RUNTIME_MODE: 'staging',
      };
      const cfg = resolveRuntimeConfig((key) => env[key]);
      assert.strictEqual(cfg, null, `Must reject foreign/unpinned URL: ${badUrl}`);
    }
  });

  await t.test('3. REJECT INSECURE / MALFORMED URL: HTTP, credentials, custom port, hash/query -> REJECT', () => {
    const malformedUrls = [
      'http://rcqgxmcqolxbrahhyxji.supabase.co', // Insecure HTTP
      'https://user:pass@rcqgxmcqolxbrahhyxji.supabase.co', // Embedded credentials
      'https://rcqgxmcqolxbrahhyxji.supabase.co:8443', // Custom port
      'https://rcqgxmcqolxbrahhyxji.supabase.co/path/sub', // Path included in base
      'https://rcqgxmcqolxbrahhyxji.supabase.co?query=1', // Query params
      'https://rcqgxmcqolxbrahhyxji.supabase.co#hash', // Hash fragment
      'not-a-valid-url', // Malformed syntax
    ];

    for (const badUrl of malformedUrls) {
      const res = validateProjectUrl(badUrl, 'TEST_URL', {
        requireHttps: true,
        allowedHostname: APPROVED_STAGING_HOSTNAME,
      });
      assert.strictEqual(res.ok, false, `Must reject malformed URL: ${badUrl}`);
    }
  });

  // --------------------------------------------------------------------------
  // 3. FAIL-CLOSED ON MISSING KEYS / URLS
  // --------------------------------------------------------------------------
  await t.test('4. FAIL-CLOSED: Missing SUPABASE_URL -> REJECT (null)', () => {
    const env = {
      SUPABASE_ANON_KEY: FAKE_ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_KEY,
      EXAM_RUNTIME_MODE: 'staging',
    };
    const cfg = resolveRuntimeConfig((key) => env[key]);
    assert.strictEqual(cfg, null, 'Must fail-closed when SUPABASE_URL is missing');
  });

  await t.test('5. FAIL-CLOSED: Missing SUPABASE_SERVICE_ROLE_KEY -> REJECT (null)', () => {
    const env = {
      SUPABASE_URL: STAGING_URL,
      SUPABASE_ANON_KEY: FAKE_ANON_KEY,
      EXAM_RUNTIME_MODE: 'staging',
    };
    const cfg = resolveRuntimeConfig((key) => env[key]);
    assert.strictEqual(cfg, null, 'Must fail-closed when SUPABASE_SERVICE_ROLE_KEY is missing');
  });

  await t.test('6. FAIL-CLOSED: Missing SUPABASE_ANON_KEY -> REJECT (null)', () => {
    const env = {
      SUPABASE_URL: STAGING_URL,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_KEY,
      EXAM_RUNTIME_MODE: 'staging',
    };
    const cfg = resolveRuntimeConfig((key) => env[key]);
    assert.strictEqual(cfg, null, 'Must fail-closed when SUPABASE_ANON_KEY is missing');
  });

  await t.test('7. FAIL-CLOSED: Missing EXAM_RUNTIME_MODE=staging -> REJECT (null)', () => {
    const env = {
      SUPABASE_URL: STAGING_URL,
      SUPABASE_ANON_KEY: FAKE_ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_KEY,
      // EXAM_RUNTIME_MODE missing or wrong
    };
    const cfg1 = resolveRuntimeConfig((key) => env[key]);
    assert.strictEqual(cfg1, null, 'Must reject when EXAM_RUNTIME_MODE is missing');

    const envWrongMode = { ...env, EXAM_RUNTIME_MODE: 'development' };
    const cfg2 = resolveRuntimeConfig((key) => envWrongMode[key]);
    assert.strictEqual(cfg2, null, 'Must reject when EXAM_RUNTIME_MODE is not staging');
  });

  // --------------------------------------------------------------------------
  // 4. PRODUCTION EXCLUSION GUARD (INDEPENDENT OF NODE_ENV ONLY)
  // --------------------------------------------------------------------------
  await t.test('8. PRODUCTION EXCLUSION GUARD: Rejects Single-Project when any production flag is set', () => {
    const prodFlags = [
      { ENVIRONMENT: 'production' },
      { APP_ENV: 'production' },
      { NODE_ENV: 'production' },
      { DENO_ENV: 'production' },
      { ENVIRONMENT: 'PRODUCTION' }, // Case-insensitive
    ];

    for (const flag of prodFlags) {
      const env = {
        SUPABASE_URL: STAGING_URL,
        SUPABASE_ANON_KEY: FAKE_ANON_KEY,
        SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_KEY,
        EXAM_RUNTIME_MODE: 'staging',
        ...flag,
      };
      const cfg = resolveRuntimeConfig((key) => env[key]);
      assert.strictEqual(cfg, null, `Must reject Single-Project when production indicator is set: ${JSON.stringify(flag)}`);
    }
  });

  // --------------------------------------------------------------------------
  // 5. PRODUCTION TWO-PROJECT COMPATIBILITY
  // --------------------------------------------------------------------------
  await t.test('9. PRODUCTION TWO-PROJECT: Valid Core and Exam URLs resolve cleanly -> PASS', () => {
    const env = {
      CORE_SUPABASE_URL: PROD_CORE_URL,
      CORE_SUPABASE_ANON_KEY: 'core-anon-key-prod',
      CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service-key-prod',
      EXAM_SUPABASE_URL: PROD_EXAM_URL,
      EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service-key-prod',
      EXAM_RUNTIME_MODE: 'two-project',
      ENVIRONMENT: 'production',
    };

    const cfg = resolveRuntimeConfig((key) => env[key]);
    assert.ok(cfg !== null, 'Production Two-Project must resolve cleanly');
    assert.strictEqual(cfg.mode, 'two-project');
    assert.strictEqual(cfg.coreUrl, PROD_CORE_URL);
    assert.strictEqual(cfg.examUrl, PROD_EXAM_URL);
    assert.strictEqual(cfg.coreAnonKey, 'core-anon-key-prod');
    assert.strictEqual(cfg.coreServiceKey, 'core-service-key-prod');
    assert.strictEqual(cfg.examServiceKey, 'exam-service-key-prod');
  });

  await t.test('10. PRODUCTION TWO-PROJECT: Rejects if Core or Exam URL points to wrong host or same host', () => {
    // Case 1: Core URL wrong host
    const envBadCore = {
      CORE_SUPABASE_URL: 'https://wrong-core.supabase.co',
      CORE_SUPABASE_ANON_KEY: 'core-anon',
      CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service',
      EXAM_SUPABASE_URL: PROD_EXAM_URL,
      EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service',
    };
    assert.strictEqual(resolveRuntimeConfig((k) => envBadCore[k]), null, 'Must reject wrong Core host');

    // Case 2: Exam URL wrong host
    const envBadExam = {
      CORE_SUPABASE_URL: PROD_CORE_URL,
      CORE_SUPABASE_ANON_KEY: 'core-anon',
      CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service',
      EXAM_SUPABASE_URL: 'https://wrong-exam.supabase.co',
      EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service',
    };
    assert.strictEqual(resolveRuntimeConfig((k) => envBadExam[k]), null, 'Must reject wrong Exam host');

    // Case 3: Core and Exam pointing to the same host (collapsing two-project)
    const envSameHost = {
      CORE_SUPABASE_URL: PROD_CORE_URL,
      CORE_SUPABASE_ANON_KEY: 'core-anon',
      CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service',
      EXAM_SUPABASE_URL: PROD_CORE_URL, // Same as core!
      EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service',
    };
    assert.strictEqual(resolveRuntimeConfig((k) => envSameHost[k]), null, 'Must reject when Core and Exam share same host in Two-Project');
  });

  // --------------------------------------------------------------------------
  // 6. ACCIDENTAL PRODUCTION URL IN STAGING INJECTION
  // --------------------------------------------------------------------------
  await t.test('11. INJECTION DEFENSE: Accidental EXAM_SUPABASE_URL pointing to Prod on Staging -> REJECT', () => {
    // If someone accidentally sets EXAM_SUPABASE_URL=PROD_EXAM_URL on Staging,
    // hasAnyTwoProjectVar triggers, but CORE_* are missing -> returns null immediately!
    const envAccidentalProdExam = {
      SUPABASE_URL: STAGING_URL,
      SUPABASE_ANON_KEY: FAKE_ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_KEY,
      EXAM_RUNTIME_MODE: 'staging',
      EXAM_SUPABASE_URL: PROD_EXAM_URL, // Injected prod URL!
    };

    const cfg = resolveRuntimeConfig((key) => envAccidentalProdExam[key]);
    assert.strictEqual(cfg, null, 'Must reject partial two-project injection and never connect to Production!');
  });
});
