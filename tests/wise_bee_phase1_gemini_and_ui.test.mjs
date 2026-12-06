// tests/wise_bee_phase1_gemini_and_ui.test.mjs
// Wise Bee Gemini V1 (Phase 1) — Backend Live Gemini Adapter, Additive Migration PGlite & Frontend Integration Tests
// Runs 100% locally with mocked fetch + PGlite. Zero live Google Gemini / Staging / Production network calls.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

import {
  buildRuntimeConfigFromDbRow,
  createPhase1Config,
  formatVietnamQuotaDate,
} from '../supabase/functions/wise-bee-assistant/contracts.ts';
import { GeminiApiWiseBeeProvider } from '../supabase/functions/wise-bee-assistant/geminiProvider.ts';
import { validateAndProjectInput } from '../supabase/functions/wise-bee-assistant/guardrails.ts';
import { InMemoryWiseBeeQuotaStore } from '../supabase/functions/wise-bee-assistant/stateMachine.ts';
import {
  evaluateCorsPolicy,
  handleWiseBeeAssistantRequest,
  parseAllowedOrigins,
} from '../supabase/functions/wise-bee-assistant/handler.ts';
import {
  detectExternalBlockingOverlay,
  isWiseBeeSuppressedRoute,
  tokenizeWiseBeeFormattedText,
} from '../src/services/wiseBeeClient.js';
import {
  isWiseBeeAppMountEnabled,
  isWiseBeeLiveFeatureEnabled,
  requestWiseBeeLiveReply,
} from '../src/services/wiseBeeLiveClient.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const MIGRATION_R2 = path.join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20261106000001_wise_bee_v1_r2_quota_and_security.sql'
);
const MIGRATION_PHASE1 = path.join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20261206143000_wise_bee_v1_student_and_quota_update.sql'
);

const STUDENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TEACHER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ADMIN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NOW_MS = Date.parse('2026-12-06T08:00:00.000Z');

function createAuthAndProfiles() {
  const tokenMap = new Map([
    ['student-jwt', { id: STUDENT_ID, role: 'authenticated', is_anonymous: false }],
    ['teacher-jwt', { id: TEACHER_ID, role: 'authenticated', is_anonymous: false }],
    ['admin-jwt', { id: ADMIN_ID, role: 'authenticated', is_anonymous: false }],
  ]);
  const profiles = new Map([
    [STUDENT_ID, { id: STUDENT_ID, role: 'student', is_disabled: false }],
    [TEACHER_ID, { id: TEACHER_ID, role: 'teacher', is_disabled: false }],
    [ADMIN_ID, { id: ADMIN_ID, role: 'admin', is_disabled: false }],
  ]);
  return {
    authClient: {
      auth: {
        async getUser(jwt) {
          const user = jwt ? tokenMap.get(jwt) ?? null : null;
          return { data: { user }, error: user ? null : { message: 'Invalid JWT' } };
        },
      },
    },
    profileDirectory: {
      async getProfileById(userId) {
        return { data: profiles.get(userId) ?? null, error: null };
      },
    },
  };
}

function makeReq(token, body) {
  return new Request('https://local.test/functions/v1/wise-bee-assistant', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
}

describe('Phase 1 — Suite 1: GeminiApiWiseBeeProvider & Backend Role/History Orchestration', () => {
  it('1.1 GeminiApiWiseBeeProvider gửi header x-goog-api-key (không qua URL), thinkingBudget=0, không gửi tools', async () => {
    let capturedUrl = '';
    let capturedHeaders = null;
    let capturedBody = null;

    const mockFetch = async (url, init) => {
      capturedUrl = String(url);
      capturedHeaders = init.headers;
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: '### Gợi ý\nEm cộng **chiều dài** và **chiều rộng** rồi nhân `2` nhé!' }],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 280,
            candidatesTokenCount: 45,
            thoughtsTokenCount: 0,
            totalTokenCount: 325,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const provider = new GeminiApiWiseBeeProvider({
      apiKey: 'secret-test-gemini-key',
      fetchImpl: mockFetch,
    });

    assert.equal(provider.isMockProvider, false);

    const out = await provider.generatePedagogicalHint({
      reservationId: 'res-1',
      requestId: 'req-1',
      modelId: 'gemini-2.5-flash-lite',
      callerRole: 'student',
      lessonId: 'grade3-math-perimeter-rectangle',
      lessonContextSummary: 'Toán Lớp 3: Chu vi hình chữ nhật',
      normalizedQuestion: 'Làm sao tính chu vi hình chữ nhật ạ?',
      conversationHistory: [
        { sender: 'user', text: 'Chào Ong ạ' },
        { sender: 'assistant', text: 'Chào em! Hôm nay em học bài nào?' },
      ],
      maxOutputTokens: 320,
      thinkingBudget: 0,
      tools: [],
    });

    assert.equal(out.ok, true);
    assert.ok(capturedUrl.endsWith('/gemini-2.5-flash-lite:generateContent'));
    assert.equal(capturedUrl.includes('secret-test-gemini-key'), false);
    assert.equal(capturedHeaders['x-goog-api-key'], 'secret-test-gemini-key');
    assert.equal(capturedBody.generationConfig.thinkingConfig.thinkingBudget, 0);
    assert.equal(capturedBody.generationConfig.maxOutputTokens, 320);
    assert.equal(capturedBody.tools, undefined);
    assert.equal(capturedBody.contents.length, 3);
    assert.equal(capturedBody.contents[0].role, 'user');
    assert.equal(capturedBody.contents[1].role, 'model');
    assert.equal(capturedBody.contents[2].role, 'user');
  });

  it('1.2 GeminiApiWiseBeeProvider xử lý thiếu key (4xx unbilled), 429 (unbilled), timeout (unconfirmed), 500 (unconfirmed)', async () => {
    const missingKeyProvider = new GeminiApiWiseBeeProvider({
      apiKey: '',
      fetchImpl: async () => {
        throw new Error('Should not be called');
      },
    });
    const missingRes = await missingKeyProvider.generatePedagogicalHint({
      reservationId: 'r1',
      requestId: 'q1',
      modelId: 'gemini-2.5-flash-lite',
      lessonId: 'general-primary-study',
      lessonContextSummary: 'Test',
      normalizedQuestion: 'Xin chào',
      maxOutputTokens: 200,
      thinkingBudget: 0,
      tools: [],
    });
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.failureType, 'PROVIDER_4XX_UNBILLED');
    assert.equal(missingRes.zeroBillableTokens, true);

    const rateLimitProvider = new GeminiApiWiseBeeProvider({
      apiKey: 'valid-key',
      fetchImpl: async () => new Response('{}', { status: 429 }),
    });
    const rateRes = await rateLimitProvider.generatePedagogicalHint({
      reservationId: 'r2',
      requestId: 'q2',
      modelId: 'gemini-2.5-flash-lite',
      lessonId: 'general-primary-study',
      lessonContextSummary: 'Test',
      normalizedQuestion: 'Xin chào',
      maxOutputTokens: 200,
      thinkingBudget: 0,
      tools: [],
    });
    assert.equal(rateRes.failureType, 'PROVIDER_4XX_UNBILLED');
    assert.equal(rateRes.zeroBillableTokens, true);

    const timeoutProvider = new GeminiApiWiseBeeProvider({
      apiKey: 'valid-key',
      fetchImpl: async () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      },
    });
    const timeoutRes = await timeoutProvider.generatePedagogicalHint({
      reservationId: 'r3',
      requestId: 'q3',
      modelId: 'gemini-2.5-flash-lite',
      lessonId: 'general-primary-study',
      lessonContextSummary: 'Test',
      normalizedQuestion: 'Xin chào',
      maxOutputTokens: 200,
      thinkingBudget: 0,
      tools: [],
    });
    assert.equal(timeoutRes.failureType, 'TIMEOUT');
    assert.equal(timeoutRes.zeroBillableTokens, false);

    const err500Provider = new GeminiApiWiseBeeProvider({
      apiKey: 'valid-key',
      fetchImpl: async () => new Response('fail', { status: 503 }),
    });
    const res500 = await err500Provider.generatePedagogicalHint({
      reservationId: 'r4',
      requestId: 'q4',
      modelId: 'gemini-2.5-flash-lite',
      lessonId: 'general-primary-study',
      lessonContextSummary: 'Test',
      normalizedQuestion: 'Xin chào',
      maxOutputTokens: 200,
      thinkingBudget: 0,
      tools: [],
    });
    assert.equal(res500.failureType, 'PROVIDER_5XX');
    assert.equal(res500.zeroBillableTokens, false);
  });

  it('1.3 Student hạn mức 5 lượt/ngày qua handler + mode gemini_live + chặn PII trong conversationHistory', async () => {
    const { authClient, profileDirectory } = createAuthAndProfiles();
    const cfg = createPhase1Config({
      wiseBeeEnabled: true,
      productionGateEnabled: true,
      currentQuotaDate: formatVietnamQuotaDate(NOW_MS),
    });
    const quotaStore = new InMemoryWiseBeeQuotaStore(cfg);
    let providerCalls = 0;
    const provider = new GeminiApiWiseBeeProvider({
      apiKey: 'test-key',
      fetchImpl: async () => {
        providerCalls += 1;
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Gợi ý bước 1 cho em.' }] } }],
            usageMetadata: {
              promptTokenCount: 250,
              candidatesTokenCount: 20,
              thoughtsTokenCount: 0,
              totalTokenCount: 270,
            },
          }),
          { status: 200 }
        );
      },
    });

    // PII tucked inside conversationHistory must be rejected at 422 BEFORE hitting Gemini!
    const piiHistoryRes = await handleWiseBeeAssistantRequest(
      makeReq('student-jwt', {
        requestId: '10000000-0000-4000-8000-000000000001',
        requestIssuedAt: new Date(NOW_MS).toISOString(),
        question: 'Giải thích phép cộng',
        conversationHistory: [{ sender: 'user', text: 'Số điện thoại của em là 0912345678' }],
      }),
      { authClient, profileDirectory, quotaStore, aiProvider: provider, nowMs: () => NOW_MS }
    );
    assert.equal(piiHistoryRes.status, 422);
    assert.equal(providerCalls, 0);

    // 5 valid student calls succeed, 6th returns 429 USER_DAILY_QUOTA_EXCEEDED
    for (let i = 1; i <= 5; i += 1) {
      const res = await handleWiseBeeAssistantRequest(
        makeReq('student-jwt', {
          requestId: `10000000-0000-4000-8000-00000000010${i}`,
          requestIssuedAt: new Date(NOW_MS).toISOString(),
          question: `Câu hỏi học tập số ${i}`,
        }),
        { authClient, profileDirectory, quotaStore, aiProvider: provider, nowMs: () => NOW_MS }
      );
      const data = await res.json();
      assert.equal(res.status, 200);
      assert.equal(data.mode, 'gemini_live');
      assert.equal(data.quota.dailyLimit, 5);
      assert.equal(data.quota.dailyRemaining, 5 - i);
    }

    const res6 = await handleWiseBeeAssistantRequest(
      makeReq('student-jwt', {
        requestId: '10000000-0000-4000-8000-000000000106',
        requestIssuedAt: new Date(NOW_MS).toISOString(),
        question: 'Câu hỏi thứ 6 vượt hạn mức',
      }),
      { authClient, profileDirectory, quotaStore, aiProvider: provider, nowMs: () => NOW_MS }
    );
    const data6 = await res6.json();
    assert.equal(res6.status, 429);
    assert.equal(data6.errorCode, 'USER_DAILY_QUOTA_EXCEEDED');
    assert.equal(providerCalls, 5);
  });

  it('1.4 Guardrails giới hạn tối đa 4 lượt history và anomaly thinkingTokens>0 kích hoạt circuit breaker', async () => {
    const cfg = createPhase1Config({
      wiseBeeEnabled: true,
      productionGateEnabled: true,
      currentQuotaDate: formatVietnamQuotaDate(NOW_MS),
    });
    const history6 = Array.from({ length: 6 }, (_, idx) => ({
      sender: idx % 2 === 0 ? 'user' : 'assistant',
      text: `Lượt ${idx + 1}`,
    }));
    const valid = validateAndProjectInput(
      {
        requestId: '20000000-0000-4000-8000-000000000001',
        requestIssuedAt: new Date(NOW_MS).toISOString(),
        question: 'Hỏi tiếp theo',
        conversationHistory: history6,
      },
      cfg,
      NOW_MS
    );
    assert.equal(valid.ok, true);
    assert.equal(valid.conversationHistory.length, 4);
    assert.equal(valid.conversationHistory[0].text, 'Lượt 3');

    const { authClient, profileDirectory } = createAuthAndProfiles();
    const quotaStore = new InMemoryWiseBeeQuotaStore(cfg);
    const sneakyThinkingProvider = new GeminiApiWiseBeeProvider({
      apiKey: 'key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Trả lời' }] } }],
            usageMetadata: {
              promptTokenCount: 250,
              candidatesTokenCount: 30,
              thoughtsTokenCount: 200,
              totalTokenCount: 480,
            },
          }),
          { status: 200 }
        ),
    });

    const res = await handleWiseBeeAssistantRequest(
      makeReq('teacher-jwt', {
        requestId: '20000000-0000-4000-8000-000000000002',
        requestIssuedAt: new Date(NOW_MS).toISOString(),
        question: 'Gợi ý cách dạy phép cộng',
      }),
      { authClient, profileDirectory, quotaStore, aiProvider: sneakyThinkingProvider, nowMs: () => NOW_MS }
    );
    const errData = await res.json();
    assert.equal(res.status, 503);
    assert.equal(errData.errorCode, 'COST_ANOMALY_CIRCUIT_TRIPPED');
    assert.equal(quotaStore.getConfig().circuitBreakerTripped, true);
  });
});

describe('Phase 1 — Suite 2: PGlite Additive SQL Migration Verification', () => {
  it('2.1 Migration 20261206143000 chạy sạch trên schema R2, mặc định Fail-Closed, bật hạn mức 5/20/30', async () => {
    const db = new PGlite();
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $$ SELECT NULL::uuid; $$;
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      END $$;
      CREATE TABLE public.profiles (
        id UUID PRIMARY KEY,
        role TEXT NOT NULL,
        is_disabled BOOLEAN NOT NULL DEFAULT FALSE
      );
      INSERT INTO public.profiles (id, role, is_disabled) VALUES
        ('${STUDENT_ID}', 'student', FALSE),
        ('${TEACHER_ID}', 'teacher', FALSE),
        ('${ADMIN_ID}', 'admin', FALSE);
    `);

    await db.exec(fs.readFileSync(MIGRATION_R2, 'utf8'));
    await db.exec(fs.readFileSync(MIGRATION_PHASE1, 'utf8'));

    const cfgBefore = await db.query(`SELECT public.rpc_wise_bee_get_runtime_config() AS cfg`);
    const c = cfgBefore.rows[0].cfg;
    assert.equal(c.wise_bee_enabled, false);
    assert.equal(c.production_gate_enabled, false);
    assert.equal(c.allow_student, true);
    assert.equal(c.student_daily_limit, 5);
    assert.equal(c.teacher_daily_limit, 20);
    assert.equal(c.admin_daily_limit, 30);
    assert.equal(c.allowed_model_id, 'gemini-2.5-flash-lite');

    // Verify staging_readonly_preflight.sql executes cleanly in READ-ONLY mode after both migrations
    const preflightSql = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase', 'tests', 'wise-bee', 'staging_readonly_preflight.sql'),
      'utf8'
    );
    await db.exec(preflightSql);

    // Enable feature flags inside test PGlite instance and test Student 5/day limit + finalize daily_limit=5
    await db.exec(`
      UPDATE wise_bee_internal.assistant_config
      SET wise_bee_enabled = TRUE, production_gate_enabled = TRUE
      WHERE id = 1;
    `);

    for (let i = 1; i <= 5; i += 1) {
      const reqId = `30000000-0000-4000-8000-00000000000${i}`;
      const resReserve = await db.query(
        `SELECT public.rpc_wise_bee_reserve_quota($1::uuid, $2::uuid, pg_catalog.now(), 200) AS out`,
        [STUDENT_ID, reqId]
      );
      const r = resReserve.rows[0].out;
      assert.equal(r.allowed, true);
      assert.equal(r.daily_limit, 5);
      assert.equal(r.daily_remaining, 5 - i);

      await db.query(`SELECT public.rpc_wise_bee_mark_dispatching($1::uuid, $2::uuid)`, [
        STUDENT_ID,
        r.reservation_id,
      ]);

      const resFin = await db.query(
        `SELECT public.rpc_wise_bee_finalize_reservation($1::uuid, $2::uuid, 'COMMIT', 250, 40, 0, 290, 120, NULL) AS out`,
        [STUDENT_ID, r.reservation_id]
      );
      assert.equal(resFin.rows[0].out.ok, true);
      assert.equal(resFin.rows[0].out.daily_limit, 5);
    }

    const res6 = await db.query(
      `SELECT public.rpc_wise_bee_reserve_quota($1::uuid, $2::uuid, pg_catalog.now(), 200) AS out`,
      [STUDENT_ID, '30000000-0000-4000-8000-000000000006']
    );
    assert.equal(res6.rows[0].out.allowed, false);
    assert.equal(res6.rows[0].out.error_code, 'USER_DAILY_QUOTA_EXCEEDED');

    // Verify allow_student = FALSE blocks student cleanly with STUDENT_PILOT_DISABLED
    await db.exec(`UPDATE wise_bee_internal.assistant_config SET allow_student = FALSE WHERE id = 1`);
    const blockedStudent = await db.query(
      `SELECT public.rpc_wise_bee_reserve_quota($1::uuid, $2::uuid, pg_catalog.now(), 200) AS out`,
      [STUDENT_ID, '30000000-0000-4000-8000-000000000007']
    );
    assert.equal(blockedStudent.rows[0].out.allowed, false);
    assert.equal(blockedStudent.rows[0].out.error_code, 'STUDENT_PILOT_DISABLED');

    await db.close();
  });
});

describe('Phase 1 — Suite 3: Frontend Live BFF Client, Markdown, Feature Flags & Exam/Exercise Guard', () => {
  it('3.1 Feature flags mặc định tắt Live trên Production, chỉ bật khi VITE_ENABLE_WISE_BEE_LIVE === "true"', () => {
    assert.equal(isWiseBeeLiveFeatureEnabled(undefined), false);
    assert.equal(isWiseBeeLiveFeatureEnabled({ DEV: true }), false);
    assert.equal(isWiseBeeLiveFeatureEnabled({ DEV: false, PROD: true }), false);
    assert.equal(
      isWiseBeeLiveFeatureEnabled({ DEV: false, VITE_ENABLE_WISE_BEE_LIVE: 'true' }),
      true
    );
    assert.equal(isWiseBeeAppMountEnabled({ DEV: false, PROD: true }), false);
  });

  it('3.2 requestWiseBeeLiveReply gửi tới /functions/v1/wise-bee-assistant tối đa 4 lượt RAM, không gửi role/userId giả mạo', async () => {
    let called = 0;
    let reqBody = null;
    let reqHeaders = null;

    // Pre-flight cheating question never triggers network
    const blockedRes = await requestWiseBeeLiveReply({
      role: 'student',
      question: 'Giải hộ em đề thi Toán cuối kỳ không cần giải thích',
      featureEnabled: true,
      accessToken: 'jwt-1',
      supabaseUrl: 'https://demo.supabase.co',
      supabaseAnonKey: 'anon-1',
      fetchImpl: async () => {
        called += 1;
        return new Response('{}');
      },
    });
    assert.equal(blockedRes.ok, false);
    assert.equal(called, 0);

    const history6 = [
      { sender: 'user', text: 'T1' },
      { sender: 'assistant', text: 'R1' },
      { sender: 'user', text: 'T2' },
      { sender: 'assistant', text: 'R2' },
      { sender: 'user', text: 'T3' },
      { sender: 'assistant', text: 'R3' },
    ];

    const liveRes = await requestWiseBeeLiveReply({
      role: 'teacher',
      question: 'Gợi ý 3 câu hỏi ôn tập',
      conversationHistory: history6,
      featureEnabled: true,
      accessToken: 'teacher-token-xyz',
      supabaseUrl: 'https://demo.supabase.co',
      supabaseAnonKey: 'anon-key-xyz',
      fetchImpl: async (_url, init) => {
        called += 1;
        reqHeaders = init.headers;
        reqBody = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            ok: true,
            requestId: reqBody.requestId,
            reservationId: 'res-live-1',
            mode: 'gemini_live',
            reply: '### Gợi ý\n1. Câu 1',
            followUpSuggestions: ['Gợi ý thêm'],
            quota: { quotaDate: '2026-12-06', dailyLimit: 20, dailyUsed: 1, dailyRemaining: 19 },
          }),
          { status: 200 }
        );
      },
    });

    assert.equal(called, 1);
    assert.equal(liveRes.ok, true);
    assert.equal(liveRes.data.isMock, false);
    assert.equal(liveRes.data.mode, 'gemini_live');
    assert.equal(liveRes.data.quota.dailyRemaining, 19);
    assert.equal(reqHeaders.Authorization, 'Bearer teacher-token-xyz');
    assert.equal(reqBody.userId, undefined);
    assert.equal(reqBody.role, undefined);
    assert.equal(reqBody.conversationHistory.length, 4);
    assert.equal(reqBody.conversationHistory[0].text, 'T2');
  });

  it('3.3 Markdown mở rộng (### Heading, `inline code`, fenced code block) an toàn tuyệt đối', () => {
    const blocks = tokenizeWiseBeeFormattedText(
      [
        '### Quy tắc tính **chu vi**',
        'Dùng công thức `(a + b) * 2` nhé <script>alert(1)</script>!',
        '```math',
        'P = (8 + 4) * 2 = 24 cm',
        '```',
      ].join('\n')
    );

    assert.equal(blocks[0].type, 'heading');
    assert.equal(blocks[0].segments[1].type, 'bold');
    assert.equal(blocks[0].segments[1].value, 'chu vi');
    assert.equal(blocks[1].type, 'paragraph');
    assert.equal(blocks[1].segments[1].type, 'code');
    assert.equal(blocks[1].segments[1].value, '(a + b) * 2');
    assert.equal(blocks[2].type, 'code_block');
    assert.equal(blocks[2].value, 'P = (8 + 4) * 2 = 24 cm');
  });

  it('3.4 Bộ lọc tuyến đường (/exam, /competition, /play/) và DOM Modal thi/bài tập ẩn Ong Thông Thái', () => {
    assert.equal(isWiseBeeSuppressedRoute('/exam/123'), true);
    assert.equal(isWiseBeeSuppressedRoute('/competition/join'), true);
    assert.equal(isWiseBeeSuppressedRoute('/play/abc'), true);
    assert.equal(isWiseBeeSuppressedRoute('/student'), false);

    // Mock document with Exam/Exercise [data-wise-bee-suppress="true"]
    const docWithExam = {
      fullscreenElement: null,
      querySelectorAll(selector) {
        if (typeof selector === 'string' && selector.includes('[data-wise-bee-suppress="true"]')) {
          return [{ closest: () => null }];
        }
        return [];
      },
    };
    assert.equal(detectExternalBlockingOverlay(docWithExam), true);

    // Portal-only node inside Wise Bee does NOT suppress itself
    const docOnlyWiseBee = {
      fullscreenElement: null,
      querySelectorAll() {
        return [
          {
            closest: (sel) => (sel === '[data-wise-bee-portal="true"]' ? {} : null),
          },
        ];
      },
    };
    assert.equal(detectExternalBlockingOverlay(docOnlyWiseBee), false);

    // Static check verifying modals carry data-wise-bee-suppress="true" and Edge entrypoint wires PostgresRpc + Gemini
    const examModalSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'components', 'dashboard', 'exams', 'ExamTakingModal.jsx'),
      'utf8'
    );
    const exerciseModalSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'components', 'dashboard', 'exercises', 'ExercisePlayModal.jsx'),
      'utf8'
    );
    const indexSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase', 'functions', 'wise-bee-assistant', 'index.ts'),
      'utf8'
    );
    assert.ok(examModalSrc.includes('data-wise-bee-suppress="true"'));
    assert.ok(exerciseModalSrc.includes('data-wise-bee-suppress="true"'));
    assert.ok(indexSrc.includes('PostgresRpcWiseBeeQuotaStore'));
    assert.ok(indexSrc.includes('GeminiApiWiseBeeProvider'));
  });
});

describe('Phase 1 — Suite 4: Preflight Hardening (allowed_model_id, Fail-Closed CORS, Finalize Error, Guarded URL, Readonly SQL)', () => {
  it('4.1 buildRuntimeConfigFromDbRow truyền allowed_model_id hợp lệ và fallback an toàn khi model lạ', () => {
    const validFlash = buildRuntimeConfigFromDbRow(
      {
        wise_bee_enabled: true,
        production_gate_enabled: true,
        allowed_model_id: 'gemini-2.5-flash',
      },
      true,
      true
    );
    assert.equal(validFlash.allowedModelId, 'gemini-2.5-flash');
    assert.equal(validFlash.wiseBeeEnabled, true);
    assert.equal(validFlash.productionGateEnabled, true);

    const invalidModel = buildRuntimeConfigFromDbRow(
      {
        wise_bee_enabled: true,
        production_gate_enabled: true,
        allowed_model_id: 'gemini-ultra-unapproved',
      },
      false,
      false
    );
    assert.equal(invalidModel.allowedModelId, 'gemini-2.5-flash-lite');
    assert.equal(invalidModel.wiseBeeEnabled, false);
    assert.equal(invalidModel.productionGateEnabled, false);
  });

  it('4.2 CORS allowlist fail-closed: cấm wildcard *, chặn Origin lạ và OPTIONS không có Origin', async () => {
    assert.deepEqual(
      parseAllowedOrigins('*, https://staging.vercel.app/, http://localhost:3000, javascript:alert(1)'),
      ['https://staging.vercel.app', 'http://localhost:3000']
    );

    const emptyPolicy = evaluateCorsPolicy('https://staging.vercel.app', []);
    assert.equal(emptyPolicy.allowed, false);
    assert.equal(emptyPolicy.headers['Access-Control-Allow-Origin'], undefined);

    const { authClient, profileDirectory } = createAuthAndProfiles();
    const cfg = createPhase1Config({
      wiseBeeEnabled: true,
      productionGateEnabled: true,
      currentQuotaDate: formatVietnamQuotaDate(NOW_MS),
    });
    const quotaStore = new InMemoryWiseBeeQuotaStore(cfg);
    const provider = new GeminiApiWiseBeeProvider({
      apiKey: 'test-key',
      fetchImpl: async () => {
        throw new Error('Provider must never be called on CORS rejection');
      },
    });

    // Disallowed Origin on POST -> 403 CORS_ORIGIN_FORBIDDEN
    const badOriginReq = new Request('https://local.test/functions/v1/wise-bee-assistant', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
        Authorization: 'Bearer teacher-jwt',
      },
      body: JSON.stringify({
        requestId: '40000000-0000-4000-8000-000000000001',
        requestIssuedAt: new Date(NOW_MS).toISOString(),
        question: 'Xin chào',
      }),
    });
    const badRes = await handleWiseBeeAssistantRequest(badOriginReq, {
      authClient,
      profileDirectory,
      quotaStore,
      aiProvider: provider,
      allowedOrigins: ['https://staging.vercel.app'],
      nowMs: () => NOW_MS,
    });
    const badJson = await badRes.json();
    assert.equal(badRes.status, 403);
    assert.equal(badJson.errorCode, 'CORS_ORIGIN_FORBIDDEN');
    assert.equal(badRes.headers.get('Access-Control-Allow-Origin'), null);

    // Allowed Origin on OPTIONS -> 204 echoing exact allowlisted origin
    const okOptionsReq = new Request('https://local.test/functions/v1/wise-bee-assistant', {
      method: 'OPTIONS',
      headers: { Origin: 'https://staging.vercel.app' },
    });
    const okOptionsRes = await handleWiseBeeAssistantRequest(okOptionsReq, {
      authClient,
      profileDirectory,
      quotaStore,
      aiProvider: provider,
      allowedOrigins: ['https://staging.vercel.app'],
      nowMs: () => NOW_MS,
    });
    assert.equal(okOptionsRes.status, 204);
    assert.equal(okOptionsRes.headers.get('Access-Control-Allow-Origin'), 'https://staging.vercel.app');
    assert.equal(okOptionsRes.headers.get('Vary'), 'Origin');

    // OPTIONS without Origin -> 403 fail-closed
    const noOriginOptionsReq = new Request('https://local.test/functions/v1/wise-bee-assistant', {
      method: 'OPTIONS',
    });
    const noOriginOptionsRes = await handleWiseBeeAssistantRequest(noOriginOptionsReq, {
      authClient,
      profileDirectory,
      quotaStore,
      aiProvider: provider,
      allowedOrigins: ['https://staging.vercel.app'],
      nowMs: () => NOW_MS,
    });
    assert.equal(noOriginOptionsRes.status, 403);
  });

  it('4.3 Lỗi FinalizeReservation được chuẩn hóa JSON Fail-Closed (503) và ghi telemetry, không trả 200', async () => {
    const { authClient, profileDirectory } = createAuthAndProfiles();
    const cfg = createPhase1Config({
      wiseBeeEnabled: true,
      productionGateEnabled: true,
      currentQuotaDate: formatVietnamQuotaDate(NOW_MS),
    });
    const baseStore = new InMemoryWiseBeeQuotaStore(cfg);
    const throwingFinalizeStore = {
      getConfig: () => baseStore.getConfig(),
      ReserveQuota: (input) => baseStore.ReserveQuota(input),
      MarkDispatching: (input) => baseStore.MarkDispatching(input),
      FinalizeReservation: async () => {
        throw new Error('RPC_FINALIZE_RESERVATION_TRANSPORT_ERROR');
      },
    };
    const logs = [];
    const okProvider = new GeminiApiWiseBeeProvider({
      apiKey: 'test-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Gợi ý hợp lệ' }] } }],
            usageMetadata: {
              promptTokenCount: 200,
              candidatesTokenCount: 30,
              thoughtsTokenCount: 0,
              totalTokenCount: 230,
            },
          }),
          { status: 200 }
        ),
    });

    const res = await handleWiseBeeAssistantRequest(
      makeReq('teacher-jwt', {
        requestId: '50000000-0000-4000-8000-000000000001',
        requestIssuedAt: new Date(NOW_MS).toISOString(),
        question: 'Gợi ý bài giảng phân số',
      }),
      {
        authClient,
        profileDirectory,
        quotaStore: throwingFinalizeStore,
        aiProvider: okProvider,
        telemetryLogger: (entry) => logs.push(entry),
        nowMs: () => NOW_MS,
      }
    );
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.ok, false);
    assert.equal(body.errorCode, 'INTERNAL_ERROR');
    assert.equal(body.retryable, false);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].outcomeStatus, 'FINALIZE_COMMIT_ERROR_FAIL_CLOSED');
  });

  it('4.4 wiseBeeLiveClient fail-closed khi không inject URL và supabase.js chưa cấu hình môi trường hợp lệ', async () => {
    let fetchCalled = 0;
    const res = await requestWiseBeeLiveReply({
      role: 'teacher',
      question: 'Gợi ý cách giải bài toán tìm X',
      featureEnabled: true,
      accessToken: 'dummy-jwt',
      fetchImpl: async () => {
        fetchCalled += 1;
        return new Response('{}');
      },
    });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'FEATURE_DISABLED');
    assert.equal(fetchCalled, 0);
  });

  it('4.5 staging_readonly_preflight.sql chạy sạch trên PGlite ngay cả TRƯỚC khi áp migration Wise Bee', async () => {
    const db = new PGlite();
    await db.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      END $$;
      CREATE TABLE public.profiles (
        id UUID PRIMARY KEY,
        role TEXT NOT NULL,
        is_disabled BOOLEAN NOT NULL DEFAULT FALSE
      );
    `);

    const preflightSql = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase', 'tests', 'wise-bee', 'staging_readonly_preflight.sql'),
      'utf8'
    );
    await db.exec(preflightSql);
    await db.close();
  });

  it('4.6 staging_readonly_preflight_single_result.sql trả về duy nhất 1 bảng JSONB (6 dòng) chuẩn xác ở cả 3 trạng thái DB', async () => {
    const singleSql = fs.readFileSync(
      path.join(
        REPO_ROOT,
        'supabase',
        'tests',
        'wise-bee',
        'staging_readonly_preflight_single_result.sql'
      ),
      'utf8'
    );

    assert.match(singleSql, /BEGIN\s+TRANSACTION\s+READ\s+ONLY\s*;/i);
    assert.match(singleSql, /ROLLBACK\s*;/i);
    assert.equal(/\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\b/i.test(singleSql), false);

    const db = new PGlite();
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
        version TEXT PRIMARY KEY,
        name TEXT
      );
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      END $$;
      CREATE TABLE public.profiles (
        id UUID PRIMARY KEY,
        role TEXT NOT NULL,
        is_disabled BOOLEAN NOT NULL DEFAULT FALSE
      );
    `);

    const runSingleReport = async () => {
      const results = await db.exec(singleSql);
      const selectResults = results.filter((r) => Array.isArray(r.rows) && r.rows.length > 0);
      assert.equal(selectResults.length, 1, 'Must return exactly ONE result table');
      const rows = selectResults[0].rows;
      assert.equal(rows.length, 6, 'Single result table must contain 6 rows (CHECK 1-5 + ASSESSMENT)');
      return Object.fromEntries(rows.map((r) => [r.check_group, r.result_json]));
    };

    // State 1: Clean DB (BEFORE 20261106000001)
    const beforeAll = await runSingleReport();
    assert.equal(beforeAll.CHECK_1_TABLES_AND_RLS.schema_exists, false);
    assert.equal(beforeAll.CHECK_5_RUNTIME_CONFIG.assistant_config_exists, false);
    assert.equal(
      beforeAll.OVERALL_MIGRATION_ASSESSMENT.recommended_migration_action,
      'APPLY_BOTH_20261106000001_AND_20261206143000'
    );

    // State 2: After base migration 20261106000001 ONLY (matches Staging CHECK 5 profile!)
    await db.exec(fs.readFileSync(MIGRATION_R2, 'utf8'));
    await db.exec(`
      INSERT INTO supabase_migrations.schema_migrations (version, name)
      VALUES ('20261106000001', 'wise_bee_v1_r2_quota_and_security');
    `);
    const afterBase = await runSingleReport();
    assert.equal(afterBase.CHECK_1_TABLES_AND_RLS.all_3_base_tables_present_and_hardened, true);
    assert.equal(afterBase.CHECK_2_RPCS_AND_PRIVILEGES.has_base_reserve_4arg, true);
    assert.equal(afterBase.CHECK_2_RPCS_AND_PRIVILEGES.has_base_dispatch_2arg, true);
    assert.equal(afterBase.CHECK_2_RPCS_AND_PRIVILEGES.has_base_finalize_9arg, true);
    assert.equal(afterBase.CHECK_2_RPCS_AND_PRIVILEGES.has_phase1_runtime_config_rpc, false);
    assert.equal(afterBase.CHECK_2_RPCS_AND_PRIVILEGES.all_rpcs_least_privilege_hardened, true);
    assert.equal(afterBase.CHECK_4_MIGRATIONS_AND_CONSTRAINTS.recorded_20261106000001, true);
    assert.equal(afterBase.CHECK_4_MIGRATIONS_AND_CONSTRAINTS.caller_role_allows_student, false);
    assert.equal(afterBase.CHECK_5_RUNTIME_CONFIG.config_row.student_daily_limit, 0);
    assert.equal(afterBase.CHECK_5_RUNTIME_CONFIG.config_row.teacher_daily_limit, 10);
    assert.equal(afterBase.CHECK_5_RUNTIME_CONFIG.config_row.admin_daily_limit, 20);
    assert.equal(
      afterBase.OVERALL_MIGRATION_ASSESSMENT.base_20261106000001_objects_complete,
      true
    );
    assert.equal(afterBase.OVERALL_MIGRATION_ASSESSMENT.phase1_20261206143000_applied, false);
    assert.equal(
      afterBase.OVERALL_MIGRATION_ASSESSMENT.recommended_migration_action,
      'BASE_20261106000001_COMPLETE_APPLY_ONLY_20261206143000'
    );

    // State 3: After BOTH 20261106000001 + 20261206143000
    await db.exec(fs.readFileSync(MIGRATION_PHASE1, 'utf8'));
    await db.exec(`
      INSERT INTO supabase_migrations.schema_migrations (version, name)
      VALUES ('20261206143000', 'wise_bee_v1_student_and_quota_update');
    `);
    const afterBoth = await runSingleReport();
    assert.equal(afterBoth.CHECK_2_RPCS_AND_PRIVILEGES.has_phase1_runtime_config_rpc, true);
    assert.equal(afterBoth.CHECK_4_MIGRATIONS_AND_CONSTRAINTS.caller_role_allows_student, true);
    assert.equal(afterBoth.CHECK_5_RUNTIME_CONFIG.config_row.allow_student, true);
    assert.equal(afterBoth.CHECK_5_RUNTIME_CONFIG.config_row.student_daily_limit, 5);
    assert.equal(afterBoth.CHECK_5_RUNTIME_CONFIG.config_row.teacher_daily_limit, 20);
    assert.equal(afterBoth.CHECK_5_RUNTIME_CONFIG.config_row.admin_daily_limit, 30);
    assert.equal(afterBoth.OVERALL_MIGRATION_ASSESSMENT.phase1_20261206143000_applied, true);
    assert.equal(afterBoth.OVERALL_MIGRATION_ASSESSMENT.fail_closed_gates_still_off, true);
    assert.equal(
      afterBoth.OVERALL_MIGRATION_ASSESSMENT.recommended_migration_action,
      'BOTH_MIGRATIONS_ALREADY_APPLIED'
    );

    await db.close();
  });
});
