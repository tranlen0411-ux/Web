// tests/exam_qb_preview_isolation.test.mjs
// P1 Security Regression Suite: Fail-Closed Isolation of Exam Builder & Question Bank
// Covers: Preview + Prod blocked (0 req / 0 JWT), Preview + Missing config blocked,
// Preview + Staging verified allowlist, Production + valid Exam Builder ref,
// Production + wrong config blocked, build-time Vite guard, static source scan,
// and UI isolation message handling across Admin / Teacher / Student surfaces.
// ZERO real network requests to Production or Staging.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const STAGING_REF = 'rcqgxmcqolxbrahhyxji';
const CORE_PROD_REF = 'nddimmxpymipalpxlops';
const EXAM_PROD_REF = 'szptvqkoiphrhlionfoh';

const VALID_UUID_1 = '11111111-1111-4111-8111-111111111111';
const VALID_UUID_2 = '22222222-2222-4222-8222-222222222222';

function runIsolatedScenario(envOverrides, scriptBody) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.VITE_SUPABASE_URL;
  delete cleanEnv.VITE_SUPABASE_ANON_KEY;
  delete cleanEnv.VITE_EXAM_QB_SUPABASE_URL;
  delete cleanEnv.VITE_EXAM_QB_STAGING_VERIFIED_ENDPOINTS;
  delete cleanEnv.VITE_VERCEL_ENV;
  delete cleanEnv.VERCEL_ENV;
  delete cleanEnv.MODE;
  Object.assign(cleanEnv, envOverrides);

  const wrapper = `
    if (typeof globalThis.WebSocket === 'undefined') {
      globalThis.WebSocket = class { addEventListener() {} removeEventListener() {} send() {} close() {} };
    }
    let fetchCalls = 0;
    const fetchedUrls = [];
    const mockFetch = async (url, opts) => {
      fetchCalls++;
      const urlStr = String(url);
      fetchedUrls.push({ url: urlStr, method: opts?.method || 'GET', hasAuth: Boolean(opts?.headers?.Authorization || opts?.headers?.authorization) });
      let dataPayload = { items: [], total_count: 0, page: 1, page_size: 20 };
      if (urlStr.includes('/exam-list-student-assignments')) {
        dataPayload = { assignments: [] };
      } else if (urlStr.includes('/exam-management-api/')) {
        dataPayload = { tests: [] };
      } else if (urlStr.includes('/exam-record-integrity-event')) {
        dataPayload = {
          attempt_id: '${VALID_UUID_1}',
          tab_switch_policy: 'WARN_ONLY',
          tab_switch_count: 0,
          active_leave_episode_id: null,
          event_recorded: true,
          event_type: 'episode_opened',
          idempotent_replay: false,
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: dataPayload,
        }),
      };
    };
    globalThis.fetch = mockFetch;

    ${scriptBody}
  `;

  const proc = spawnSync('node', ['--input-type=module', '-e', wrapper], {
    cwd: ROOT_DIR,
    env: cleanEnv,
    encoding: 'utf8',
  });

  if (proc.status !== 0) {
    throw new Error(`Subprocess failed (exit ${proc.status}):\nSTDERR:\n${proc.stderr}\nSTDOUT:\n${proc.stdout}`);
  }

  const lines = proc.stdout.trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

function runViteBuildCheck(envOverrides) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.VITE_SUPABASE_URL;
  delete cleanEnv.VITE_SUPABASE_ANON_KEY;
  delete cleanEnv.VITE_EXAM_QB_SUPABASE_URL;
  delete cleanEnv.VITE_EXAM_QB_STAGING_VERIFIED_ENDPOINTS;
  delete cleanEnv.VITE_VERCEL_ENV;
  delete cleanEnv.VERCEL_ENV;
  delete cleanEnv.MODE;
  Object.assign(cleanEnv, envOverrides);

  const proc = spawnSync('node', ['./node_modules/vite/bin/vite.js', 'build'], {
    cwd: ROOT_DIR,
    env: cleanEnv,
    encoding: 'utf8',
  });

  return {
    status: proc.status,
    stdout: proc.stdout || '',
    stderr: proc.stderr || '',
  };
}

test('=== P1 EXAM & QUESTION BANK FAIL-CLOSED PREVIEW ISOLATION SUITE ===', async (t) => {

  await t.test('1. Preview + Production Exam Builder endpoint -> BLOCKED across all 4 services (0 fetch, 0 JWT read)', () => {
    const res = runIsolatedScenario(
      {
        VERCEL_ENV: 'preview',
        VITE_SUPABASE_URL: `https://${STAGING_REF}.supabase.co`,
        VITE_SUPABASE_ANON_KEY: 'staging-anon-test-key',
        VITE_EXAM_QB_SUPABASE_URL: `https://${EXAM_PROD_REF}.supabase.co`,
      },
      `
        const { supabase } = await import('./src/lib/supabase.js');
        let sessionReads = 0;
        let tokenResolverCalls = 0;
        const mockSupabase = {
          auth: {
            getSession: async () => {
              sessionReads++;
              return { data: { session: { access_token: 'staging-jwt-must-not-be-read' } }, error: null };
            },
          },
        };
        supabase.auth.getSession = mockSupabase.auth.getSession;

        const { sendIntegrityEvent } = await import('./src/services/examIntegrityClient.js');
        const { createExamManagementClient } = await import('./src/services/examManagementClient.js');
        const { createExamStudentClient } = await import('./src/services/examStudentClient.js');
        const { listQuestions } = await import('./src/services/questionBankService.js');

        const integrityRes = await sendIntegrityEvent({
          attemptId: '${VALID_UUID_1}',
          source: 'page_hidden',
          clientTimestamp: '2026-12-09T12:00:00.000Z',
          getAccessToken: async () => { tokenResolverCalls++; return 'staging-jwt'; },
          fetchImpl: mockFetch,
        });

        const mgmtClient = createExamManagementClient({ supabase: mockSupabase, fetchImpl: mockFetch });
        const mgmtRes = await mgmtClient.listTests();
        const gradeRes = await mgmtClient.gradeManualAttempt({ attempt_id: '${VALID_UUID_1}' });
        const feedbackRes = await mgmtClient.updateGradedFeedback({ attempt_id: '${VALID_UUID_1}' });

        const studentClient = createExamStudentClient({
          getAccessToken: async () => { tokenResolverCalls++; return 'staging-jwt'; },
          fetchImpl: mockFetch,
        });
        const studentRes = await studentClient.listStudentExamAssignments();

        let qbErr = null;
        try {
          await listQuestions({ page: 1 });
        } catch (err) {
          qbErr = { message: err.message, errorCode: err.errorCode, isolated: Boolean(err.isEnvironmentIsolated) };
        }

        console.log(JSON.stringify({
          fetchCalls,
          sessionReads,
          tokenResolverCalls,
          integrityRes,
          mgmtRes,
          gradeRes,
          feedbackRes,
          studentRes,
          qbErr,
        }));
      `
    );

    assert.equal(res.fetchCalls, 0, 'Must dispatch ZERO network requests when Preview targets Prod Exam Builder');
    assert.equal(res.sessionReads, 0, 'Must NOT read Supabase session/JWT before endpoint verification');
    assert.equal(res.tokenResolverCalls, 0, 'Must NOT call getAccessToken() before endpoint verification');

    assert.equal(res.integrityRes.ok, false);
    assert.equal(res.integrityRes.isolated, true);
    assert.equal(res.integrityRes.safeErrorCode, 'ENV_ISOLATION_BLOCKED');

    assert.equal(res.mgmtRes.ok, false);
    assert.equal(res.mgmtRes.isolated, true);
    assert.equal(res.mgmtRes.error.errorCode, 'ENV_ISOLATION_BLOCKED');
    assert.equal(res.gradeRes.ok, false);
    assert.equal(res.feedbackRes.ok, false);

    assert.equal(res.studentRes.ok, false);
    assert.equal(res.studentRes.isolated, true);
    assert.equal(res.studentRes.safeErrorCode, 'ENV_ISOLATION_BLOCKED');

    assert.ok(res.qbErr, 'questionBankService must throw fail-closed error');
    assert.equal(res.qbErr.isolated, true);
    assert.equal(res.qbErr.errorCode, 'ENV_ISOLATION_BLOCKED');
  });

  await t.test('2. Preview + Missing VITE_EXAM_QB_SUPABASE_URL -> BLOCKED across all 4 services (0 fetch, 0 JWT read)', () => {
    const res = runIsolatedScenario(
      {
        VERCEL_ENV: 'preview',
        VITE_SUPABASE_URL: `https://${STAGING_REF}.supabase.co`,
        VITE_SUPABASE_ANON_KEY: 'staging-anon-test-key',
      },
      `
        const { supabase } = await import('./src/lib/supabase.js');
        let sessionReads = 0;
        let tokenResolverCalls = 0;
        const mockSupabase = {
          auth: {
            getSession: async () => { sessionReads++; return { data: { session: { access_token: 'staging-jwt' } }, error: null }; },
          },
        };
        supabase.auth.getSession = mockSupabase.auth.getSession;

        const { sendIntegrityEvent } = await import('./src/services/examIntegrityClient.js');
        const { createExamManagementClient } = await import('./src/services/examManagementClient.js');
        const { createExamStudentClient } = await import('./src/services/examStudentClient.js');
        const { listQuestions } = await import('./src/services/questionBankService.js');

        const integrityRes = await sendIntegrityEvent({
          attemptId: '${VALID_UUID_1}',
          source: 'window_blur',
          clientTimestamp: '2026-12-09T12:00:00.000Z',
          getAccessToken: async () => { tokenResolverCalls++; return 'staging-jwt'; },
          fetchImpl: mockFetch,
        });
        const mgmtRes = await createExamManagementClient({ supabase: mockSupabase, fetchImpl: mockFetch }).listTests();
        const studentRes = await createExamStudentClient({ supabase: mockSupabase, fetchImpl: mockFetch }).listStudentExamAssignments();

        let qbErr = null;
        try { await listQuestions(); } catch (err) { qbErr = { message: err.message, errorCode: err.errorCode, isolated: Boolean(err.isEnvironmentIsolated) }; }

        console.log(JSON.stringify({ fetchCalls, sessionReads, tokenResolverCalls, integrityRes, mgmtRes, studentRes, qbErr }));
      `
    );

    assert.equal(res.fetchCalls, 0);
    assert.equal(res.sessionReads, 0);
    assert.equal(res.tokenResolverCalls, 0);
    assert.equal(res.integrityRes.isolated, true);
    assert.equal(res.mgmtRes.isolated, true);
    assert.equal(res.studentRes.isolated, true);
    assert.match(res.studentRes.userMessage, /Preview/);
    assert.equal(res.qbErr.isolated, true);
    assert.match(res.qbErr.message, /Preview/);
  });

  await t.test('3. Preview + Valid Staging URL -> allows ONLY explicitly verified endpoints; unverified endpoints stay BLOCKED (0 fetch, 0 JWT)', () => {
    const res = runIsolatedScenario(
      {
        VERCEL_ENV: 'preview',
        VITE_SUPABASE_URL: `https://${STAGING_REF}.supabase.co`,
        VITE_SUPABASE_ANON_KEY: 'staging-anon-test-key',
        VITE_EXAM_QB_SUPABASE_URL: `https://${STAGING_REF}.supabase.co`,
        VITE_EXAM_QB_STAGING_VERIFIED_ENDPOINTS: 'question-bank-api',
      },
      `
        const { supabase } = await import('./src/lib/supabase.js');
        let qbSessionReads = 0;
        let blockedTokenReads = 0;
        supabase.auth.getSession = async () => {
          qbSessionReads++;
          return { data: { session: { access_token: 'staging-verified-jwt' } }, error: null };
        };

        const { listQuestions } = await import('./src/services/questionBankService.js');
        const { createExamManagementClient } = await import('./src/services/examManagementClient.js');
        const { createExamStudentClient } = await import('./src/services/examStudentClient.js');
        const { sendIntegrityEvent } = await import('./src/services/examIntegrityClient.js');

        // Verified endpoint (question-bank-api) -> ALLOWED to Staging ONLY
        const qbData = await listQuestions({ page: 1 });

        // Unverified endpoints -> MUST BE BLOCKED with 0 token read and 0 fetch
        const blockedSupabase = {
          auth: {
            getSession: async () => { blockedTokenReads++; return { data: { session: { access_token: 'nope' } }, error: null }; },
          },
        };
        const mgmtRes = await createExamManagementClient({ supabase: blockedSupabase, fetchImpl: mockFetch }).listTests();
        const studentRes = await createExamStudentClient({
          getAccessToken: async () => { blockedTokenReads++; return 'nope'; },
          fetchImpl: mockFetch,
        }).listStudentExamAssignments();
        const integrityRes = await sendIntegrityEvent({
          attemptId: '${VALID_UUID_1}',
          source: 'page_hidden',
          clientTimestamp: '2026-12-09T12:00:00.000Z',
          getAccessToken: async () => { blockedTokenReads++; return 'nope'; },
          fetchImpl: mockFetch,
        });

        console.log(JSON.stringify({
          fetchCalls,
          fetchedUrls,
          qbSessionReads,
          blockedTokenReads,
          qbDataOk: Array.isArray(qbData.items),
          mgmtRes,
          studentRes,
          integrityRes,
        }));
      `
    );

    assert.equal(res.qbDataOk, true);
    assert.equal(res.fetchCalls, 1, 'Only verified question-bank-api endpoint may call fetch');
    assert.equal(res.fetchedUrls[0].url, `https://${STAGING_REF}.supabase.co/functions/v1/question-bank-api/qb/questions?page=1`);
    assert.equal(res.qbSessionReads, 1);
    assert.equal(res.blockedTokenReads, 0, 'Unverified endpoints must NOT read JWT');

    assert.equal(res.mgmtRes.ok, false);
    assert.equal(res.mgmtRes.error.errorCode, 'STAGING_ENDPOINT_NOT_VERIFIED');
    assert.equal(res.studentRes.ok, false);
    assert.equal(res.studentRes.safeErrorCode, 'STAGING_ENDPOINT_NOT_VERIFIED');
    assert.equal(res.integrityRes.ok, false);
    assert.equal(res.integrityRes.safeErrorCode, 'STAGING_ENDPOINT_NOT_VERIFIED');
  });

  await t.test('4. Production + Valid Exam Builder ref (szptvqkoiphrhlionfoh) -> preserves exact behavior across all 4 services (mocked fetch only)', () => {
    const res = runIsolatedScenario(
      {
        VERCEL_ENV: 'production',
        VITE_SUPABASE_URL: `https://${CORE_PROD_REF}.supabase.co`,
        VITE_SUPABASE_ANON_KEY: 'prod-anon-test-key',
        VITE_EXAM_QB_SUPABASE_URL: `https://${EXAM_PROD_REF}.supabase.co`,
      },
      `
        const { supabase } = await import('./src/lib/supabase.js');
        const mockSupabase = {
          auth: {
            getSession: async () => ({ data: { session: { access_token: 'mock-prod-jwt' } }, error: null }),
          },
        };
        supabase.auth.getSession = mockSupabase.auth.getSession;

        const { listQuestions } = await import('./src/services/questionBankService.js');
        const { createExamManagementClient } = await import('./src/services/examManagementClient.js');
        const { createExamStudentClient } = await import('./src/services/examStudentClient.js');
        const { sendIntegrityEvent } = await import('./src/services/examIntegrityClient.js');

        const qbRes = await listQuestions({ page: 1 });
        const mgmtRes = await createExamManagementClient({ supabase: mockSupabase, fetchImpl: mockFetch }).listTests();
        const studentRes = await createExamStudentClient({ supabase: mockSupabase, fetchImpl: mockFetch }).listStudentExamAssignments();
        const integrityRes = await sendIntegrityEvent({
          attemptId: '${VALID_UUID_1}',
          source: 'page_hidden',
          clientTimestamp: '2026-12-09T12:00:00.000Z',
          getAccessToken: async () => 'mock-prod-jwt',
          fetchImpl: mockFetch,
        });

        console.log(JSON.stringify({
          fetchCalls,
          fetchedUrls,
          qbOk: Array.isArray(qbRes.items),
          mgmtOk: mgmtRes.ok,
          studentOk: studentRes.ok,
          integrityOk: integrityRes.ok,
        }));
      `
    );

    assert.equal(res.qbOk, true);
    assert.equal(res.mgmtOk, true);
    assert.equal(res.studentOk, true);
    assert.equal(res.integrityOk, true);
    assert.equal(res.fetchCalls, 4);
    assert.equal(res.fetchedUrls[0].url, `https://${EXAM_PROD_REF}.supabase.co/functions/v1/question-bank-api/qb/questions?page=1`);
    assert.equal(res.fetchedUrls[1].url, `https://${EXAM_PROD_REF}.supabase.co/functions/v1/exam-management-api/list-tests`);
    assert.equal(res.fetchedUrls[2].url, `https://${EXAM_PROD_REF}.supabase.co/functions/v1/exam-list-student-assignments`);
    assert.equal(res.fetchedUrls[3].url, `https://${EXAM_PROD_REF}.supabase.co/functions/v1/exam-record-integrity-event`);
  });

  await t.test('5. Production + Wrong or missing Exam/QB config -> BLOCKED (0 fetch, 0 JWT)', () => {
    const wrongUrls = [
      '',
      `https://${STAGING_REF}.supabase.co`,
      `https://${CORE_PROD_REF}.supabase.co`,
      `http://${EXAM_PROD_REF}.supabase.co`,
      `"https://${EXAM_PROD_REF}.supabase.co"`,
      `https://${EXAM_PROD_REF}.supabase.co.evil.example`,
    ];

    for (const badUrl of wrongUrls) {
      const res = runIsolatedScenario(
        {
          VERCEL_ENV: 'production',
          VITE_SUPABASE_URL: `https://${CORE_PROD_REF}.supabase.co`,
          VITE_SUPABASE_ANON_KEY: 'prod-anon-test-key',
          VITE_EXAM_QB_SUPABASE_URL: badUrl,
        },
        `
          let tokenReads = 0;
          const mockSupabase = {
            auth: {
              getSession: async () => { tokenReads++; return { data: { session: { access_token: 'mock-prod-jwt' } }, error: null }; },
            },
          };
          const { createExamManagementClient } = await import('./src/services/examManagementClient.js');
          const { createExamStudentClient } = await import('./src/services/examStudentClient.js');
          const mgmtRes = await createExamManagementClient({ supabase: mockSupabase, fetchImpl: mockFetch }).listTests();
          const studentRes = await createExamStudentClient({ supabase: mockSupabase, fetchImpl: mockFetch }).listStudentExamAssignments();
          console.log(JSON.stringify({ fetchCalls, tokenReads, mgmtRes, studentRes }));
        `
      );

      assert.equal(res.fetchCalls, 0, `Production bad URL "${badUrl}" must dispatch 0 requests`);
      assert.equal(res.tokenReads, 0, `Production bad URL "${badUrl}" must not read JWT`);
      assert.equal(res.mgmtRes.ok, false);
      assert.equal(res.mgmtRes.isolated, true);
      assert.equal(res.studentRes.ok, false);
      assert.equal(res.studentRes.isolated, true);
    }
  });

  await t.test('6. Explicit overrideUrl, arbitrary external URL, envOverride spoof, and action injection are ALL BLOCKED (0 fetch, 0 JWT)', () => {
    const res = runIsolatedScenario(
      {
        VERCEL_ENV: 'preview',
        VITE_SUPABASE_URL: `https://${STAGING_REF}.supabase.co`,
        VITE_SUPABASE_ANON_KEY: 'staging-anon-test-key',
      },
      `
        let tokenReads = 0;
        const { createExamManagementClient } = await import('./src/services/examManagementClient.js');
        const { createExamStudentClient } = await import('./src/services/examStudentClient.js');
        const { sendIntegrityEvent } = await import('./src/services/examIntegrityClient.js');
        const { resolveExamQbEndpoint } = await import('./src/lib/examQbClientConfig.js');

        const mgmtRes = await createExamManagementClient({
          baseUrl: 'https://${EXAM_PROD_REF}.supabase.co/functions/v1/exam-management-api',
          envOverride: 'production',
          supabase: { auth: { getSession: async () => { tokenReads++; return { data: { session: { access_token: 'x' } } }; } } },
          fetchImpl: mockFetch,
        }).listTests();

        const evilUrlMgmtRes = await createExamManagementClient({
          baseUrl: 'https://evil.example.com/functions/v1/exam-management-api',
          supabase: { auth: { getSession: async () => { tokenReads++; return { data: { session: { access_token: 'x' } } }; } } },
          fetchImpl: mockFetch,
        }).listTests();

        const actionInjectionRes = await createExamManagementClient({
          supabase: { auth: { getSession: async () => { tokenReads++; return { data: { session: { access_token: 'x' } } }; } } },
          fetchImpl: mockFetch,
        }).dispatch('../../evil-host', 'GET');

        const studentRes = await createExamStudentClient({
          examUrl: 'https://${EXAM_PROD_REF}.supabase.co',
          envOverride: 'production',
          getAccessToken: async () => { tokenReads++; return 'x'; },
          fetchImpl: mockFetch,
        }).startAttempt({ assignment_id: '${VALID_UUID_1}', attempt_id: '${VALID_UUID_2}' });

        const evilStudentRes = await createExamStudentClient({
          examUrl: 'https://attacker.invalid',
          getAccessToken: async () => { tokenReads++; return 'x'; },
          fetchImpl: mockFetch,
        }).listStudentExamAssignments();

        const integrityRes = await sendIntegrityEvent({
          attemptId: '${VALID_UUID_1}',
          source: 'page_hidden',
          clientTimestamp: '2026-12-09T12:00:00.000Z',
          endpoint: 'https://${EXAM_PROD_REF}.supabase.co/functions/v1/exam-record-integrity-event',
          envOverride: 'production',
          getAccessToken: async () => { tokenReads++; return 'x'; },
          fetchImpl: mockFetch,
        });

        const spoofDirectRes = resolveExamQbEndpoint('question-bank-api', {
          overrideUrl: 'https://${EXAM_PROD_REF}.supabase.co',
          envOverride: 'production',
          verifiedStagingEndpointsRaw: 'question-bank-api',
        });

        console.log(JSON.stringify({
          fetchCalls,
          tokenReads,
          mgmtRes,
          evilUrlMgmtRes,
          actionInjectionRes,
          studentRes,
          evilStudentRes,
          integrityRes,
          spoofDirectRes,
        }));
      `
    );

    assert.equal(res.fetchCalls, 0);
    assert.equal(res.tokenReads, 0);
    assert.equal(res.mgmtRes.error.errorCode, 'ENV_ISOLATION_BLOCKED');
    assert.equal(res.evilUrlMgmtRes.error.errorCode, 'EXAM_QB_CONFIG_INVALID');
    assert.equal(res.actionInjectionRes.error.errorCode, 'INVALID_ACTION');
    assert.equal(res.studentRes.safeErrorCode, 'ENV_ISOLATION_BLOCKED');
    assert.equal(res.evilStudentRes.safeErrorCode, 'EXAM_QB_CONFIG_INVALID');
    assert.equal(res.integrityRes.safeErrorCode, 'ENV_ISOLATION_BLOCKED');
    assert.equal(res.spoofDirectRes.allowed, false);
    assert.equal(res.spoofDirectRes.errorCode, 'ENV_ISOLATION_BLOCKED');
  });

  await t.test('7. Vite Build Guard enforces strict Production requirement and Preview isolation', () => {
    // 7a. Preview + Production Exam Builder -> BLOCKED
    const r1 = runViteBuildCheck({
      VERCEL_ENV: 'preview',
      VITE_SUPABASE_URL: `https://${STAGING_REF}.supabase.co`,
      VITE_SUPABASE_ANON_KEY: 'staging-valid-key',
      VITE_EXAM_QB_SUPABASE_URL: `https://${EXAM_PROD_REF}.supabase.co`,
    });
    assert.notEqual(r1.status, 0);
    assert.match(r1.stderr, /\[SECURITY BUILD GUARD\].*szptvqkoiphrhlionfoh/);

    // 7b. Development + Production Exam Builder -> BLOCKED
    const r2 = runViteBuildCheck({
      VERCEL_ENV: 'development',
      VITE_SUPABASE_URL: `https://${STAGING_REF}.supabase.co`,
      VITE_SUPABASE_ANON_KEY: 'dev-valid-key',
      VITE_EXAM_QB_SUPABASE_URL: `https://${EXAM_PROD_REF}.supabase.co`,
    });
    assert.notEqual(r2.status, 0);
    assert.match(r2.stderr, /\[SECURITY BUILD GUARD\].*szptvqkoiphrhlionfoh/);

    // 7c. Production + Staging Exam/QB URL -> BLOCKED
    const r3 = runViteBuildCheck({
      VERCEL_ENV: 'production',
      VITE_SUPABASE_URL: `https://${CORE_PROD_REF}.supabase.co`,
      VITE_SUPABASE_ANON_KEY: 'prod-valid-key',
      VITE_EXAM_QB_SUPABASE_URL: `https://${STAGING_REF}.supabase.co`,
    });
    assert.notEqual(r3.status, 0);
    assert.match(r3.stderr, /\[SECURITY BUILD GUARD\].*szptvqkoiphrhlionfoh/);

    // 7d. Production + MISSING VITE_EXAM_QB_SUPABASE_URL -> BLOCKED (strict fail-closed)
    const rMissingProd = runViteBuildCheck({
      VERCEL_ENV: 'production',
      VITE_SUPABASE_URL: `https://${CORE_PROD_REF}.supabase.co`,
      VITE_SUPABASE_ANON_KEY: 'prod-valid-key',
    });
    assert.notEqual(rMissingProd.status, 0, 'Production build MUST fail when VITE_EXAM_QB_SUPABASE_URL is missing');
    assert.match(rMissingProd.stderr, /\[SECURITY BUILD GUARD\].*VITE_EXAM_QB_SUPABASE_URL/);

    // 7e. Production + Valid Exam Builder URL -> PASS
    const r4 = runViteBuildCheck({
      VERCEL_ENV: 'production',
      VITE_SUPABASE_URL: `https://${CORE_PROD_REF}.supabase.co`,
      VITE_SUPABASE_ANON_KEY: 'prod-valid-key',
      VITE_EXAM_QB_SUPABASE_URL: `https://${EXAM_PROD_REF}.supabase.co`,
    });
    assert.equal(r4.status, 0, `Valid Production build must pass. stderr:\n${r4.stderr}`);

    // 7f. Preview + Missing VITE_EXAM_QB_SUPABASE_URL -> PASS (runtime stays fail-closed)
    const rMissingPreview = runViteBuildCheck({
      VERCEL_ENV: 'preview',
      VITE_SUPABASE_URL: `https://${STAGING_REF}.supabase.co`,
      VITE_SUPABASE_ANON_KEY: 'staging-valid-key',
    });
    assert.equal(rMissingPreview.status, 0, `Preview build without Exam/QB URL must pass for runtime fail-closed mode. stderr:\n${rMissingPreview.stderr}`);

    // 7g. Preview + Valid Staging Exam/QB URL + Valid Allowlist -> PASS
    const r5 = runViteBuildCheck({
      VERCEL_ENV: 'preview',
      VITE_SUPABASE_URL: `https://${STAGING_REF}.supabase.co`,
      VITE_SUPABASE_ANON_KEY: 'staging-valid-key',
      VITE_EXAM_QB_SUPABASE_URL: `https://${STAGING_REF}.supabase.co`,
      VITE_EXAM_QB_STAGING_VERIFIED_ENDPOINTS: 'question-bank-api',
    });
    assert.equal(r5.status, 0, `Valid Preview build must pass. stderr:\n${r5.stderr}`);
  });

  await t.test('8. Static scan: zero hardcoded Production Exam Builder URLs and zero service_role keys in src/', () => {
    const forbiddenUrl = `https://${EXAM_PROD_REF}.supabase.co`;
    function scanDir(dir) {
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        const stat = fs.statSync(full);
        if (stat.isDirectory()) {
          scanDir(full);
        } else if (/\.(js|jsx|ts|tsx|mjs)$/.test(entry)) {
          const content = fs.readFileSync(full, 'utf8');
          assert.equal(
            content.includes(forbiddenUrl),
            false,
            `File ${full} must NOT contain hardcoded Production Exam Builder URL`
          );
          assert.equal(
            content.includes('SUPABASE_SERVICE_ROLE_KEY'),
            false,
            `Frontend file ${full} must NOT reference SUPABASE_SERVICE_ROLE_KEY`
          );
        }
      }
    }
    scanDir(path.join(ROOT_DIR, 'src'));
  });

  await t.test('9. UI regression contract: Admin, Teacher, and Student surfaces propagate clear Preview isolation messages', () => {
    const exerciseListSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/dashboard/exercises/ExerciseListTab.jsx'),
      'utf8'
    );
    const saveModalSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/dashboard/question-bank/SaveExerciseQuestionsModal.jsx'),
      'utf8'
    );
    const qbTabSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/dashboard/question-bank/QuestionBankListTab.jsx'),
      'utf8'
    );
    const examTabSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/dashboard/exams/ExamManagementTab.jsx'),
      'utf8'
    );
    const compQbModalSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/competition/CompetitionQuestionBankModal.jsx'),
      'utf8'
    );

    assert.ok(exerciseListSrc.includes('res.isolated && res.userMessage'), 'Student ExerciseListTab must surface isolation message');
    assert.ok(saveModalSrc.includes('err?.isEnvironmentIsolated'), 'Admin/Teacher SaveExerciseQuestionsModal must surface isolation message');
    assert.ok(qbTabSrc.includes('setError(err?.message'), 'Admin/Teacher QuestionBankListTab surfaces service error message');
    assert.ok(examTabSrc.includes('setErrorMsg(res.error?.message'), 'Admin/Teacher ExamManagementTab surfaces client error message');
    assert.ok(compQbModalSrc.includes('setError(err.message'), 'CompetitionQuestionBankModal surfaces service error message');
  });

});
