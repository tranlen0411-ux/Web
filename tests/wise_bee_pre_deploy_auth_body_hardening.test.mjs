// tests/wise_bee_pre_deploy_auth_body_hardening.test.mjs
// Wise Bee Gemini V1 (Phase 1) — Pre-Deploy Auth & Raw Body Limit Hardening Regression Tests
// 100% OFFLINE: Mock Supabase Auth + Mock service_role RPC + Mock AI Provider.
// ZERO Supabase Staging/Production connections, ZERO real Gemini API calls.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  createWiseBeeEdgeRuntimeHandler,
  MAX_RAW_REQUEST_BODY_BYTES,
  readAndParseJsonBodyWithLimit,
} from '../supabase/functions/wise-bee-assistant/handler.ts';
import {
  inspectBearerTokenPreAuth,
} from '../supabase/functions/wise-bee-assistant/auth.ts';
import { DeterministicMockWiseBeeProvider } from '../supabase/functions/wise-bee-assistant/mockProvider.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const ALLOWED_ORIGIN = 'https://staging-preview.vercel.app';
const NOW_MS = Date.parse('2026-12-11T10:00:00.000Z');

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const TEACHER_ID = '22222222-2222-4222-8222-222222222222';
const STUDENT_ID = '33333333-3333-4333-8333-333333333333';
const DISABLED_ID = '44444444-4444-4444-8444-444444444444';

function toBase64Url(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function makeFakeCompactJwt(header, payload, sig = 'fake_signature_segment_only_for_unit_test') {
  return `${toBase64Url(header)}.${toBase64Url(payload)}.${sig}`;
}

const VALID_ES256_TEACHER_JWT = makeFakeCompactJwt(
  { alg: 'ES256', typ: 'JWT', kid: 'staging-ecc-p256-key' },
  { sub: TEACHER_ID, role: 'authenticated', aud: 'authenticated', exp: 1900000000 }
);

const VALID_HS256_ADMIN_JWT = makeFakeCompactJwt(
  { alg: 'HS256', typ: 'JWT' },
  { sub: ADMIN_ID, role: 'authenticated', aud: 'authenticated', exp: 1900000000 }
);

const VALID_ES256_STUDENT_WITH_FORGED_ADMIN_CLAIM_JWT = makeFakeCompactJwt(
  { alg: 'ES256', typ: 'JWT', kid: 'staging-ecc-p256-key' },
  {
    sub: STUDENT_ID,
    role: 'authenticated',
    user_role: 'admin',
    app_metadata: { role: 'admin' },
    exp: 1900000000,
  }
);

const VALID_ES256_DISABLED_JWT = makeFakeCompactJwt(
  { alg: 'ES256', typ: 'JWT' },
  { sub: DISABLED_ID, role: 'authenticated', exp: 1900000000 }
);

const EXPIRED_OR_BAD_SIG_ES256_JWT = makeFakeCompactJwt(
  { alg: 'ES256', typ: 'JWT' },
  { sub: TEACHER_ID, role: 'authenticated', exp: 1600000000 },
  'tampered_invalid_signature'
);

const LEGACY_ANON_JWT = makeFakeCompactJwt(
  { alg: 'HS256', typ: 'JWT' },
  { iss: 'supabase', ref: 'rcqgxmcqolxbrahhyxji', role: 'anon', iat: 1700000000, exp: 1900000000 }
);

const ALG_NONE_JWT = makeFakeCompactJwt(
  { alg: 'none', typ: 'JWT' },
  { sub: TEACHER_ID, role: 'authenticated' }
);

const MISSING_SUB_JWT = makeFakeCompactJwt(
  { alg: 'ES256', typ: 'JWT' },
  { role: 'authenticated', aud: 'authenticated' }
);

function createDbConfigRow(overrides = {}) {
  return {
    id: 1,
    wise_bee_enabled: false,
    production_gate_enabled: false,
    circuit_breaker_tripped: false,
    circuit_breaker_reason: null,
    allow_admin: true,
    allow_teacher: true,
    allow_student: true,
    admin_daily_limit: 30,
    teacher_daily_limit: 20,
    student_daily_limit: 5,
    max_concurrent_per_user: 1,
    reservation_lease_seconds: 20,
    idempotency_retention_days: 7,
    allowed_model_id: 'gemini-2.5-flash-lite',
    max_input_chars: 300,
    max_input_utf8_bytes: 900,
    max_system_and_framing_tokens_cap: 1100,
    max_total_input_tokens_cap: 3500,
    max_output_tokens_cap: 320,
    max_thinking_tokens_cap: 0,
    input_price_micros_per_1m: 300000,
    output_price_micros_per_1m: 2500000,
    cost_safety_multiplier_pct: 150,
    min_reserved_cost_micros: 2800,
    daily_global_request_cap: 50,
    daily_global_cost_cap_micros: 100000,
    current_quota_date: '2026-12-11',
    daily_global_requests_used: 0,
    daily_global_cost_micros_used: 0,
    ...overrides,
  };
}

function createRuntimeHarness({
  dbEnabled = false,
  dbProdGate = false,
  envEnabled = false,
  envPilotGate = false,
  providerMode = 'mock',
  hasGeminiApiKey = false,
} = {}) {
  const callTrace = [];
  const authCalls = [];
  const rpcCalls = [];
  const profileCalls = [];
  const logs = [];

  const tokenDirectory = new Map([
    [VALID_ES256_TEACHER_JWT, { id: TEACHER_ID, role: 'authenticated', is_anonymous: false }],
    [VALID_HS256_ADMIN_JWT, { id: ADMIN_ID, role: 'authenticated', is_anonymous: false }],
    [
      VALID_ES256_STUDENT_WITH_FORGED_ADMIN_CLAIM_JWT,
      { id: STUDENT_ID, role: 'authenticated', is_anonymous: false },
    ],
    [VALID_ES256_DISABLED_JWT, { id: DISABLED_ID, role: 'authenticated', is_anonymous: false }],
  ]);

  const profiles = new Map([
    [ADMIN_ID, { id: ADMIN_ID, role: 'admin', is_disabled: false }],
    [TEACHER_ID, { id: TEACHER_ID, role: 'teacher', is_disabled: false }],
    [STUDENT_ID, { id: STUDENT_ID, role: 'student', is_disabled: false }],
    [DISABLED_ID, { id: DISABLED_ID, role: 'teacher', is_disabled: true }],
  ]);

  const authClient = {
    auth: {
      async getUser(jwt) {
        callTrace.push('auth.getUser');
        authCalls.push(jwt);
        const user = jwt ? tokenDirectory.get(jwt) ?? null : null;
        if (!user) {
          return { data: { user: null }, error: { message: 'Invalid or expired JWT' } };
        }
        return { data: { user }, error: null };
      },
    },
  };

  const profileDirectory = {
    async getProfileById(userId) {
      callTrace.push('service_role.profiles');
      profileCalls.push(userId);
      return { data: profiles.get(userId) ?? null, error: null };
    },
  };

  let resSeq = 1;
  const rpcClient = {
    async rpc(fnName, args) {
      callTrace.push(`service_role.rpc:${fnName}`);
      rpcCalls.push({ fnName, args });

      if (fnName === 'rpc_wise_bee_get_runtime_config') {
        return {
          data: createDbConfigRow({
            wise_bee_enabled: dbEnabled,
            production_gate_enabled: dbProdGate,
          }),
          error: null,
        };
      }
      if (fnName === 'rpc_wise_bee_reserve_quota') {
        const profile = profiles.get(args.p_caller_id);
        const limit = profile?.role === 'admin' ? 30 : profile?.role === 'student' ? 5 : 20;
        return {
          data: {
            allowed: true,
            reservation_id: `90000000-0000-4000-8000-${String(resSeq++).padStart(12, '0')}`,
            request_id: args.p_request_id,
            user_id: args.p_caller_id,
            caller_role: profile?.role ?? 'teacher',
            quota_date: '2026-12-11',
            status: 'RESERVED',
            reserved_cost_micros: 2800,
            daily_limit: limit,
            daily_used: 1,
            daily_remaining: limit - 1,
          },
          error: null,
        };
      }
      if (fnName === 'rpc_wise_bee_mark_dispatching') {
        return {
          data: {
            ok: true,
            status: 'DISPATCHING',
            outcome_known: true,
            verified_still_reserved_pre_dispatch: false,
          },
          error: null,
        };
      }
      if (fnName === 'rpc_wise_bee_finalize_reservation') {
        const profile = profiles.get(args.p_caller_id);
        const limit = profile?.role === 'admin' ? 30 : profile?.role === 'student' ? 5 : 20;
        return {
          data: {
            ok: true,
            idempotent_replay: false,
            late_finalization_after_reclaim: false,
            status: 'COMMITTED',
            reserved_cost_micros: 2800,
            raw_estimated_actual_cost_micros: 300,
            accounted_cost_micros: 300,
            cost_anomaly_flag: false,
            anomaly_reason: null,
            circuit_breaker_tripped: false,
            quota_date: '2026-12-11',
            daily_limit: limit,
            daily_used: 1,
            daily_remaining: limit - 1,
          },
          error: null,
        };
      }
      throw new Error(`Unexpected RPC: ${fnName}`);
    },
  };

  const aiProvider = new DeterministicMockWiseBeeProvider('normal');

  const handle = createWiseBeeEdgeRuntimeHandler({
    allowedOrigins: [ALLOWED_ORIGIN],
    authClient,
    profileDirectory,
    rpcClient,
    aiProvider,
    envWiseBeeEnabled: envEnabled,
    envPilotGateEnabled: envPilotGate,
    providerMode,
    hasGeminiApiKey,
    nowMs: () => NOW_MS,
    telemetryLogger: (entry) => logs.push(entry),
  });

  return {
    handle,
    callTrace,
    authCalls,
    rpcCalls,
    profileCalls,
    aiProvider,
    logs,
    serviceRoleCallCount: () => rpcCalls.length + profileCalls.length,
  };
}

function buildValidPayload(overrides = {}) {
  return {
    requestId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    requestIssuedAt: new Date(NOW_MS).toISOString(),
    question: 'Làm sao giảng bài phân số lớp 4 dễ hiểu?',
    lessonId: 'grade4-math-fractions',
    ...overrides,
  };
}

function makePostReq({
  origin = ALLOWED_ORIGIN,
  authorization = `Bearer ${VALID_ES256_TEACHER_JWT}`,
  contentType = 'application/json',
  body = JSON.stringify(buildValidPayload()),
  extraHeaders = {},
} = {}) {
  const headers = { ...extraHeaders };
  if (origin !== null) headers.Origin = origin;
  if (authorization !== null) headers.Authorization = authorization;
  if (contentType !== null) headers['Content-Type'] = contentType;
  return new Request('https://rcqgxmcqolxbrahhyxji.supabase.co/functions/v1/wise-bee-assistant', {
    method: 'POST',
    headers,
    body,
  });
}

describe('Wise Bee Pre-Deploy Auth & Raw Body Hardening', () => {
  it('1. Thiếu Authorization Bearer -> 401 AUTH_REQUIRED, 0 service_role DB, 0 Auth, 0 AI', async () => {
    const h = createRuntimeHarness();
    const res = await h.handle(makePostReq({ authorization: null }));
    const data = await res.json();

    assert.equal(res.status, 401);
    assert.equal(data.errorCode, 'AUTH_REQUIRED');
    assert.equal(h.serviceRoleCallCount(), 0);
    assert.equal(h.authCalls.length, 0);
    assert.equal(h.aiProvider.getCallCount(), 0);
  });

  it('2. JWT rác, sai cấu trúc, alg=none, thiếu sub, legacy anon JWT và sb_publishable/sb_secret -> chặn 401 trước Auth & trước service_role DB', async () => {
    const rejectedCases = [
      { label: 'garbage', token: 'not-a-jwt-at-all', expectedCode: 'INVALID_TOKEN' },
      { label: 'short', token: 'a.b.c', expectedCode: 'INVALID_TOKEN' },
      { label: 'publishable_key', token: 'sb_publishable_1234567890abcdef1234567890', expectedCode: 'INVALID_TOKEN' },
      { label: 'secret_key', token: 'sb_secret_1234567890abcdef1234567890', expectedCode: 'INVALID_TOKEN' },
      { label: 'alg_none', token: ALG_NONE_JWT, expectedCode: 'INVALID_TOKEN' },
      { label: 'missing_sub', token: MISSING_SUB_JWT, expectedCode: 'INVALID_TOKEN' },
      { label: 'legacy_anon_jwt', token: LEGACY_ANON_JWT, expectedCode: 'AUTH_REQUIRED' },
      { label: 'literal_anon', token: 'anon', expectedCode: 'AUTH_REQUIRED' },
    ];

    for (const tc of rejectedCases) {
      const h = createRuntimeHarness();
      const res = await h.handle(makePostReq({ authorization: `Bearer ${tc.token}` }));
      const data = await res.json();

      assert.equal(res.status, 401, `Case ${tc.label} must return 401`);
      assert.equal(data.errorCode, tc.expectedCode, `Case ${tc.label} errorCode mismatch`);
      assert.equal(h.serviceRoleCallCount(), 0, `Case ${tc.label} must make 0 service_role DB calls`);
      assert.equal(h.authCalls.length, 0, `Case ${tc.label} must be blocked before Auth network call`);
      assert.equal(h.aiProvider.getCallCount(), 0, `Case ${tc.label} must make 0 AI calls`);
    }
  });

  it('3. JWT đúng cấu trúc ES256 nhưng sai chữ ký / hết hạn -> Auth từ chối 401, 0 service_role DB, 0 AI', async () => {
    const h = createRuntimeHarness({ dbEnabled: true, dbProdGate: true, envEnabled: true, envPilotGate: true });
    const res = await h.handle(makePostReq({ authorization: `Bearer ${EXPIRED_OR_BAD_SIG_ES256_JWT}` }));
    const data = await res.json();

    assert.equal(res.status, 401);
    assert.equal(data.errorCode, 'INVALID_TOKEN');
    assert.equal(h.authCalls.length, 1);
    assert.equal(h.authCalls[0], EXPIRED_OR_BAD_SIG_ES256_JWT);
    assert.equal(h.serviceRoleCallCount(), 0);
    assert.equal(h.aiProvider.getCallCount(), 0);
  });

  it('4. Body vượt 16 KB có Content-Length -> 413 PAYLOAD_BYTES_EXCEEDED, 0 service_role DB, 0 Auth', async () => {
    const h = createRuntimeHarness();
    const oversizedPayload = JSON.stringify({
      ...buildValidPayload(),
      padding: 'x'.repeat(MAX_RAW_REQUEST_BODY_BYTES + 100),
    });
    const byteLen = Buffer.byteLength(oversizedPayload, 'utf8');
    assert.ok(byteLen > MAX_RAW_REQUEST_BODY_BYTES);

    const res = await h.handle(
      makePostReq({
        body: oversizedPayload,
        extraHeaders: { 'Content-Length': String(byteLen) },
      })
    );
    const data = await res.json();

    assert.equal(res.status, 413);
    assert.equal(data.errorCode, 'PAYLOAD_BYTES_EXCEEDED');
    assert.equal(h.serviceRoleCallCount(), 0);
    assert.equal(h.authCalls.length, 0);
    assert.equal(h.aiProvider.getCallCount(), 0);
  });

  it('5. Body streaming/chunked vượt 16 KB KHÔNG có Content-Length -> hủy stream ngay, 413 PAYLOAD_BYTES_EXCEEDED, 0 service_role DB', async () => {
    const h = createRuntimeHarness();
    let chunksPulled = 0;
    let streamCancelled = false;

    const oversizedChunkedStream = new ReadableStream({
      pull(controller) {
        chunksPulled += 1;
        // 4 KB per chunk; 5th chunk pushes cumulative bytes to 20 KB (> 16,384 B)
        if (chunksPulled <= 20) {
          controller.enqueue(new Uint8Array(4096).fill(0x61));
        } else {
          controller.close();
        }
      },
      cancel() {
        streamCancelled = true;
      },
    });

    const streamingReq = new Request(
      'https://rcqgxmcqolxbrahhyxji.supabase.co/functions/v1/wise-bee-assistant',
      {
        method: 'POST',
        headers: {
          Origin: ALLOWED_ORIGIN,
          Authorization: `Bearer ${VALID_ES256_TEACHER_JWT}`,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: oversizedChunkedStream,
        duplex: 'half',
      }
    );

    assert.equal(streamingReq.headers.get('content-length'), null);
    const res = await h.handle(streamingReq);
    const data = await res.json();

    assert.equal(res.status, 413);
    assert.equal(data.errorCode, 'PAYLOAD_BYTES_EXCEEDED');
    assert.equal(streamCancelled, true, 'Oversized stream must be cancelled safely');
    assert.ok(chunksPulled <= 6, `Stream must abort early upon exceeding 16 KB (pulled=${chunksPulled})`);
    assert.equal(h.serviceRoleCallCount(), 0);
    assert.equal(h.authCalls.length, 0);
    assert.equal(h.aiProvider.getCallCount(), 0);
  });

  it('5b. Content-Type không phải application/json -> 400 INVALID_JSON_BODY, 0 service_role DB, 0 Auth', async () => {
    const h = createRuntimeHarness();
    const res = await h.handle(
      makePostReq({
        contentType: 'text/plain',
        body: JSON.stringify(buildValidPayload()),
      })
    );
    const data = await res.json();

    assert.equal(res.status, 400);
    assert.equal(data.errorCode, 'INVALID_JSON_BODY');
    assert.equal(h.serviceRoleCallCount(), 0);
    assert.equal(h.authCalls.length, 0);
  });

  it('6. OPTIONS hợp lệ -> 204 với CORS allowlist chính xác, 0 Auth, 0 service_role DB, 0 AI', async () => {
    const h = createRuntimeHarness();
    const optReq = new Request(
      'https://rcqgxmcqolxbrahhyxji.supabase.co/functions/v1/wise-bee-assistant',
      {
        method: 'OPTIONS',
        headers: { Origin: ALLOWED_ORIGIN },
      }
    );
    const res = await h.handle(optReq);

    assert.equal(res.status, 204);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), ALLOWED_ORIGIN);
    assert.equal(res.headers.get('Vary'), 'Origin');
    assert.equal(h.authCalls.length, 0);
    assert.equal(h.serviceRoleCallCount(), 0);
    assert.equal(h.aiProvider.getCallCount(), 0);
  });

  it('7. Origin không hợp lệ hoặc thiếu Origin -> 403 CORS_ORIGIN_FORBIDDEN, 0 Auth, 0 service_role DB', async () => {
    for (const badOrigin of ['https://evil.example', null]) {
      const h = createRuntimeHarness();
      const res = await h.handle(makePostReq({ origin: badOrigin }));
      const data = await res.json();

      assert.equal(res.status, 403);
      assert.equal(data.errorCode, 'CORS_ORIGIN_FORBIDDEN');
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
      assert.equal(h.authCalls.length, 0);
      assert.equal(h.serviceRoleCallCount(), 0);
      assert.equal(h.aiProvider.getCallCount(), 0);
    }
  });

  it('8. Phương thức GET không hợp lệ -> 405 METHOD_NOT_ALLOWED, 0 Auth, 0 service_role DB, 0 AI', async () => {
    const h = createRuntimeHarness();
    const getReq = new Request(
      'https://rcqgxmcqolxbrahhyxji.supabase.co/functions/v1/wise-bee-assistant',
      {
        method: 'GET',
        headers: {
          Origin: ALLOWED_ORIGIN,
          Authorization: `Bearer ${VALID_ES256_TEACHER_JWT}`,
        },
      }
    );
    const res = await h.handle(getReq);
    const data = await res.json();

    assert.equal(res.status, 405);
    assert.equal(data.errorCode, 'METHOD_NOT_ALLOWED');
    assert.equal(h.authCalls.length, 0);
    assert.equal(h.serviceRoleCallCount(), 0);
    assert.equal(h.aiProvider.getCallCount(), 0);
  });

  it('9. JWT hợp lệ (cả ES256 và HS256) + hai cờ OFF -> 503 FEATURE_DISABLED, auth chạy TRƯỚC service_role DB, 0 AI, 0 reservation', async () => {
    for (const jwt of [VALID_ES256_TEACHER_JWT, VALID_HS256_ADMIN_JWT]) {
      const h = createRuntimeHarness({
        dbEnabled: false,
        dbProdGate: false,
        envEnabled: false,
        envPilotGate: false,
      });
      const res = await h.handle(makePostReq({ authorization: `Bearer ${jwt}` }));
      const data = await res.json();

      assert.equal(res.status, 503);
      assert.equal(data.errorCode, 'FEATURE_DISABLED');
      assert.deepEqual(h.callTrace, ['auth.getUser', 'service_role.rpc:rpc_wise_bee_get_runtime_config']);
      assert.equal(h.rpcCalls.filter((c) => c.fnName === 'rpc_wise_bee_reserve_quota').length, 0);
      assert.equal(h.aiProvider.getCallCount(), 0);
    }
  });

  it('10. Phân quyền Admin/Teacher/Student, tài khoản khóa, chống giả mạo và KHÔNG tin claim JWT chưa xác minh', async () => {
    // 10a. Student JWT carrying forged admin claims in payload MUST still be authorized as student (5/day) from public.profiles
    const hStudent = createRuntimeHarness({
      dbEnabled: true,
      dbProdGate: true,
      envEnabled: true,
      envPilotGate: true,
    });
    const studentRes = await hStudent.handle(
      makePostReq({ authorization: `Bearer ${VALID_ES256_STUDENT_WITH_FORGED_ADMIN_CLAIM_JWT}` })
    );
    const studentData = await studentRes.json();
    assert.equal(studentRes.status, 200);
    assert.equal(studentData.ok, true);
    assert.equal(studentData.quota.dailyLimit, 5);
    assert.equal(hStudent.callTrace[0], 'auth.getUser');
    assert.equal(hStudent.callTrace[1], 'service_role.rpc:rpc_wise_bee_get_runtime_config');
    assert.equal(hStudent.callTrace[2], 'service_role.profiles');

    // 10b. Admin (HS256) gets 30/day
    const hAdmin = createRuntimeHarness({
      dbEnabled: true,
      dbProdGate: true,
      envEnabled: true,
      envPilotGate: true,
    });
    const adminRes = await hAdmin.handle(
      makePostReq({
        authorization: `Bearer ${VALID_HS256_ADMIN_JWT}`,
        body: JSON.stringify(buildValidPayload({ requestId: '11111111-2222-4333-8444-555555555555' })),
      })
    );
    const adminData = await adminRes.json();
    assert.equal(adminRes.status, 200);
    assert.equal(adminData.quota.dailyLimit, 30);

    // 10c. Disabled account -> 403 ACCOUNT_DISABLED, 0 AI
    const hDisabled = createRuntimeHarness({
      dbEnabled: true,
      dbProdGate: true,
      envEnabled: true,
      envPilotGate: true,
    });
    const disabledRes = await hDisabled.handle(
      makePostReq({ authorization: `Bearer ${VALID_ES256_DISABLED_JWT}` })
    );
    const disabledData = await disabledRes.json();
    assert.equal(disabledRes.status, 403);
    assert.equal(disabledData.errorCode, 'ACCOUNT_DISABLED');
    assert.equal(hDisabled.aiProvider.getCallCount(), 0);

    // 10d. Client role spoofing -> 403 ROLE_SPOOFING_DETECTED, 0 AI
    const hSpoof = createRuntimeHarness({
      dbEnabled: true,
      dbProdGate: true,
      envEnabled: true,
      envPilotGate: true,
    });
    const spoofRes = await hSpoof.handle(
      makePostReq({
        authorization: `Bearer ${VALID_ES256_TEACHER_JWT}`,
        body: JSON.stringify(buildValidPayload({ role: 'admin' })),
      })
    );
    const spoofData = await spoofRes.json();
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofData.errorCode, 'ROLE_SPOOFING_DETECTED');
    assert.equal(hSpoof.aiProvider.getCallCount(), 0);
  });

  it('11. Telemetry logs KHÔNG lộ JWT, nội dung câu hỏi/body, hay Gemini API key', async () => {
    const h = createRuntimeHarness({
      dbEnabled: true,
      dbProdGate: true,
      envEnabled: true,
      envPilotGate: true,
      providerMode: 'gemini',
      hasGeminiApiKey: false,
    });
    const secretQuestion = 'UNIQUE_SECRET_QUESTION_BODY_MARKER_99182';
    const res = await h.handle(
      makePostReq({
        authorization: `Bearer ${VALID_ES256_TEACHER_JWT}`,
        body: JSON.stringify(buildValidPayload({ question: secretQuestion })),
      })
    );
    assert.equal(res.status, 503);
    assert.equal(h.logs.length, 1);

    const serializedLogs = JSON.stringify(h.logs);
    assert.equal(serializedLogs.includes(VALID_ES256_TEACHER_JWT), false);
    assert.equal(serializedLogs.includes('fake_signature_segment'), false);
    assert.equal(serializedLogs.includes(secretQuestion), false);
    assert.equal(serializedLogs.includes('GEMINI_API_KEY'), false);
  });

  it('12. Kiểm tra tĩnh index.ts & helper: getUser(jwt) tường minh, không gọi service_role RPC trước Auth, không sửa config.toml', () => {
    const indexSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase', 'functions', 'wise-bee-assistant', 'index.ts'),
      'utf8'
    );
    const configToml = fs.readFileSync(path.join(REPO_ROOT, 'supabase', 'config.toml'), 'utf8');

    assert.ok(
      indexSrc.includes('await callerClient.auth.getUser(jwt)'),
      'index.ts must pass explicit jwt to callerClient.auth.getUser(jwt)'
    );
    assert.ok(
      indexSrc.includes('createWiseBeeEdgeRuntimeHandler'),
      'index.ts must delegate to createWiseBeeEdgeRuntimeHandler'
    );
    assert.equal(
      indexSrc.includes("rpcClient.rpc('rpc_wise_bee_get_runtime_config'"),
      false,
      'index.ts must NOT call rpc_wise_bee_get_runtime_config eagerly before JWT auth'
    );
    assert.ok(
      configToml.includes('[functions.wise-bee-assistant]\nverify_jwt = false') ||
        configToml.includes('[functions.wise-bee-assistant]\r\nverify_jwt = false'),
      'supabase/config.toml must preserve verify_jwt = false in this local hardening step'
    );

    // Direct helper sanity check
    const preAuth = inspectBearerTokenPreAuth(
      new Request('https://local.test', {
        headers: { Authorization: `Bearer ${VALID_ES256_TEACHER_JWT}` },
      }),
      { requireStrictJwtStructure: true }
    );
    assert.equal(preAuth.ok, true);
    assert.equal(typeof readAndParseJsonBodyWithLimit, 'function');
  });
});
