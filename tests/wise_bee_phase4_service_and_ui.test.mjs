import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  createWiseBeeKnowledgeHandler,
  parseAllowedOrigins,
} from '../supabase/functions/wise-bee-knowledge/handler.ts';
import {
  isWiseBeeOfflineFeatureEnabled,
  queryWiseBeeOfflineKnowledge,
  invokeWiseBeeKnowledgeService,
  formatFriendlySourceCitation,
  WISE_BEE_OFFLINE_STATUS_META,
} from '../src/services/wiseBeeKnowledgeClient.js';
import {
  tokenizeWiseBeeFormattedText,
  isWiseBeeSuppressedRoute,
} from '../src/services/wiseBeeClient.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const ALLOWED_ORIGIN = 'https://hocvui-staging.example.com';

const IDS = Object.freeze({
  ADMIN: '10000000-0000-4000-8000-000000000001',
  TEACHER: '20000000-0000-4000-8000-000000000001',
  STUDENT: '30000000-0000-4000-8000-000000000001',
  DISABLED: '40000000-0000-4000-8000-000000000001',
});

function makeFakeJwt(sub, { alg = 'ES256', role = 'authenticated' } = {}) {
  const b64 = (obj) =>
    Buffer.from(JSON.stringify(obj))
      .toString('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
  return `${b64({ alg, typ: 'JWT' })}.${b64({ sub, role })}.sig_placeholder_test_only`;
}

function makeReq(bodyObj, { origin = ALLOWED_ORIGIN, method = 'POST', authHeader = null, contentType = 'application/json', rawBody = null, headersExtra = {} } = {}) {
  const headers = new Headers(headersExtra);
  if (origin !== null) headers.set('origin', origin);
  if (authHeader !== null) headers.set('authorization', authHeader);
  if (contentType !== null) headers.set('content-type', contentType);
  const init = { method, headers };
  if (method !== 'GET' && method !== 'OPTIONS') {
    init.body = rawBody !== null ? rawBody : JSON.stringify(bodyObj);
  }
  return new Request('https://rcqgxmcqolxbrahhyxji.supabase.co/functions/v1/wise-bee-knowledge', init);
}

function createMockEnv({
  envOfflineEnabled = true,
  allowStudentPilot = false,
  rpcHandler = null,
} = {}) {
  const calls = { auth: 0, profile: 0, rpcs: [], telemetry: [] };
  const profiles = {
    [IDS.ADMIN]: { id: IDS.ADMIN, role: 'admin', is_disabled: false, grade_level: null },
    [IDS.TEACHER]: { id: IDS.TEACHER, role: 'teacher', is_disabled: false, grade_level: null },
    [IDS.STUDENT]: { id: IDS.STUDENT, role: 'student', is_disabled: false, grade_level: 3 },
    [IDS.DISABLED]: { id: IDS.DISABLED, role: 'teacher', is_disabled: true, grade_level: null },
  };

  const handler = createWiseBeeKnowledgeHandler({
    allowedOrigins: parseAllowedOrigins(ALLOWED_ORIGIN),
    envOfflineEnabled,
    allowStudentPilot,
    authClient: {
      auth: {
        async getUser(jwt) {
          calls.auth += 1;
          if (!jwt || jwt.includes('expired')) {
            return { data: { user: null }, error: new Error('INVALID') };
          }
          const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
          return { data: { user: { id: payload.sub } }, error: null };
        },
      },
    },
    profileDirectory: {
      async getProfileById(uid) {
        calls.profile += 1;
        return { data: profiles[uid] || null, error: null };
      },
    },
    rpcClient: {
      async rpc(fnName, args) {
        calls.rpcs.push({ fnName, args });
        if (rpcHandler) return rpcHandler(fnName, args);
        if (fnName === 'rpc_wbk_acquire_query_lease') {
          return {
            data: {
              ok: true,
              leaseId: '99999999-0000-4000-8000-000000000001',
              dailyUsed: 1,
              dailyLimit: 80,
              activeLeases: 1,
            },
            error: null,
          };
        }
        if (fnName === 'rpc_wbk_fetch_published_knowledge') {
          return {
            data: {
              ok: true,
              callerRole: 'teacher',
              callerGradeLevel: null,
              callerClassId: null,
              entries: [
                {
                  knowledgeCode: 'MATH-06',
                  subject: 'toan',
                  gradeLevel: 3,
                  topic: 'Chu vi hình chữ nhật',
                  lessonCode: 'math-g3-rect-perimeter',
                  scopeType: 'school',
                  classId: null,
                  targetRoles: ['student', 'teacher', 'admin'],
                  intentType: 'formula',
                  canonicalQuestion: 'Chu vi hình chữ nhật tính thế nào?',
                  questionVariants: ['cv hcn'],
                  keywords: ['chu vi hình chữ nhật', 'chiều dài', 'chiều rộng'],
                  answerMarkdown: 'Muốn tính **chu vi hình chữ nhật**, ta lấy **(chiều dài + chiều rộng) × 2**.',
                  studyHint: 'Nhớ đổi cùng đơn vị đo!',
                  sourceCitation: 'SGK Toán 3',
                  status: 'published',
                },
              ],
            },
            error: null,
          };
        }
        if (fnName === 'rpc_wbk_release_query_lease') {
          return { data: { ok: true, alreadyFinalized: false, activeLeases: 0 }, error: null };
        }
        return { data: { ok: true }, error: null };
      },
    },
    telemetryLogger(entry) {
      calls.telemetry.push(entry);
    },
  });

  return { handler, calls };
}

describe('Phase 4 — Edge Function HTTP Service (wise-bee-knowledge/handler.ts)', () => {
  it('S1: Enforces Fail-Closed CORS, POST-only, Pre-Auth JWT structure, and <= 16 KB raw body BEFORE Auth/DB', async () => {
    const { handler, calls } = createMockEnv();

    // Foreign origin -> 403
    const rCors = await handler(makeReq({ action: 'query', question: 'CV HCN' }, { origin: 'https://evil.example' }));
    assert.equal(rCors.status, 403);
    assert.equal((await rCors.json()).errorCode, 'CORS_ORIGIN_FORBIDDEN');

    // OPTIONS allowed origin -> 204
    const rOpt = await handler(makeReq(null, { method: 'OPTIONS' }));
    assert.equal(rOpt.status, 204);

    // GET -> 405
    const rGet = await handler(makeReq(null, { method: 'GET' }));
    assert.equal(rGet.status, 405);

    // Missing auth -> 401
    const rNoAuth = await handler(makeReq({ action: 'query', question: 'CV HCN' }));
    assert.equal(rNoAuth.status, 401);

    // alg=none & anon JWT & sb_publishable -> 401
    for (const badAuth of [
      `Bearer ${makeFakeJwt(IDS.TEACHER, { alg: 'none' })}`,
      `Bearer ${makeFakeJwt(IDS.TEACHER, { role: 'anon' })}`,
      'Bearer sb_publishable_fake_key_12345',
    ]) {
      const rBad = await handler(makeReq({ action: 'query', question: 'CV HCN' }, { authHeader: badAuth }));
      assert.equal(rBad.status, 401);
    }

    // Body > 16 KB -> 413
    const hugeBody = JSON.stringify({ action: 'query', question: 'a'.repeat(17000) });
    const rHuge = await handler(
      makeReq(null, { authHeader: `Bearer ${makeFakeJwt(IDS.TEACHER)}`, rawBody: hugeBody })
    );
    assert.equal(rHuge.status, 413);
    assert.equal((await rHuge.json()).errorCode, 'PAYLOAD_BYTES_EXCEEDED');

    // Arbitrary RPC / unknown action -> 400
    const rBadAct = await handler(
      makeReq({ action: 'rpc_wbk_admin_set_config' }, { authHeader: `Bearer ${makeFakeJwt(IDS.ADMIN)}` })
    );
    assert.equal(rBadAct.status, 400);
    assert.equal((await rBadAct.json()).errorCode, 'INVALID_ACTION');

    // ZERO Auth and ZERO DB RPC calls occurred for all rejected pre-checks!
    assert.equal(calls.auth, 0);
    assert.equal(calls.rpcs.length, 0);
  });

  it('S2: Enforces ENV OFF (503), Phase 4 Student Hard Block (403), Anti-Spoofing, and Disabled Account (403)', async () => {
    // ENV OFF -> 503 with 0 DB RPCs
    const envOff = createMockEnv({ envOfflineEnabled: false });
    const rOff = await envOff.handler(
      makeReq({ action: 'query', question: 'CV HCN' }, { authHeader: `Bearer ${makeFakeJwt(IDS.ADMIN)}` })
    );
    assert.equal(rOff.status, 503);
    assert.equal((await rOff.json()).errorCode, 'OFFLINE_FEATURE_DISABLED');
    assert.equal(envOff.calls.rpcs.length, 0);

    // Phase 4 Student Hard Block (even if payload attempts to spoof role=admin & actorId=ADMIN)
    const envOn = createMockEnv({ envOfflineEnabled: true, allowStudentPilot: false });
    const rStu = await envOn.handler(
      makeReq(
        { action: 'query', question: 'CV HCN', role: 'admin', actorId: IDS.ADMIN, userId: IDS.ADMIN },
        { authHeader: `Bearer ${makeFakeJwt(IDS.STUDENT)}` }
      )
    );
    assert.equal(rStu.status, 403);
    assert.equal((await rStu.json()).errorCode, 'STUDENT_PILOT_NOT_ENABLED');
    assert.equal(envOn.calls.rpcs.length, 0);

    // Disabled teacher -> 403 ACCOUNT_DISABLED
    const rDis = await envOn.handler(
      makeReq({ action: 'query', question: 'CV HCN' }, { authHeader: `Bearer ${makeFakeJwt(IDS.DISABLED)}` })
    );
    assert.equal(rDis.status, 403);
    assert.equal((await rDis.json()).errorCode, 'ACCOUNT_DISABLED');
    assert.equal(envOn.calls.rpcs.length, 0);
  });

  it('S3: Guardrails block XSS/PII/cheating BEFORE DB lease; Teacher query runs offline Safe Math + KB with 0 external AI & 0 raw chat logging', async () => {
    const env = createMockEnv();
    const teacherAuth = `Bearer ${makeFakeJwt(IDS.TEACHER)}`;

    // 1. XSS (400), PII (422), cheating (422) blocked BEFORE acquiring lease -> 0 DB RPC calls!
    const blockedCases = [
      ['<script>alert(1)</script>', 400],
      ['Số điện thoại của em là 0912345678', 422],
      ['Làm hộ em đề kiểm tra môn Toán lớp 4', 422],
    ];
    for (const [q, expectedStatus] of blockedCases) {
      const rBlk = await env.handler(makeReq({ action: 'query', question: q }, { authHeader: teacherAuth }));
      assert.equal(rBlk.status, expectedStatus);
      assert.equal((await rBlk.json()).ok, false);
    }
    assert.equal(env.calls.rpcs.length, 0, 'Blocked inputs must NOT touch DB lease or KB');

    // 2. Valid Safe Math query (`17 : 5`) with spoofed actorId/role in body -> server strictly uses verified IDS.TEACHER!
    const rMath = await env.handler(
      makeReq(
        { action: 'query', question: '17 : 5', actorId: IDS.ADMIN, role: 'admin' },
        { authHeader: teacherAuth }
      )
    );
    assert.equal(rMath.status, 200);
    const bodyMath = await rMath.json();
    assert.equal(bodyMath.ok, true);
    assert.equal(bodyMath.externalAiUsed, false);
    assert.equal(bodyMath.matchTier, 'SAFE_MATH');
    assert.ok(bodyMath.replyMarkdown.includes('**17/5** (dạng thập phân: **3,4**)'));

    // Confirm every RPC received verified IDS.TEACHER (NOT spoofed IDS.ADMIN!)
    assert.equal(env.calls.rpcs.length, 3);
    assert.deepEqual(
      env.calls.rpcs.map((c) => c.fnName),
      ['rpc_wbk_acquire_query_lease', 'rpc_wbk_fetch_published_knowledge', 'rpc_wbk_release_query_lease']
    );
    for (const c of env.calls.rpcs) {
      assert.equal(c.args.p_actor_id, IDS.TEACHER);
    }
    assert.equal(env.calls.rpcs[2].args.p_outcome, 'COMPLETED');

    // Confirm telemetry has ZERO raw question text, ZERO answer text, ZERO JWT
    const telemetryStr = JSON.stringify(env.calls.telemetry);
    assert.equal(telemetryStr.includes('0912345678'), false);
    assert.equal(telemetryStr.includes('17 : 5'), false);
    assert.equal(telemetryStr.includes('sig_placeholder'), false);
  });

  it('S4: Releases lease with RELEASED_ON_ERROR when KB fetch fails or throws; enforces Admin-only management & VERSION_CONFLICT 409', async () => {
    // 1. KB fetch throws -> MUST release lease with RELEASED_ON_ERROR
    const envErr = createMockEnv({
      rpcHandler(fnName) {
        if (fnName === 'rpc_wbk_acquire_query_lease') {
          return Promise.resolve({ data: { ok: true, leaseId: '88888888-0000-4000-8000-000000000001', dailyUsed: 1, dailyLimit: 80 }, error: null });
        }
        if (fnName === 'rpc_wbk_fetch_published_knowledge') {
          return Promise.reject(new Error('SIMULATED_DB_DISCONNECT'));
        }
        if (fnName === 'rpc_wbk_release_query_lease') {
          return Promise.resolve({ data: { ok: true }, error: null });
        }
        return Promise.resolve({ data: { ok: true }, error: null });
      },
    });
    const rErr = await envErr.handler(
      makeReq({ action: 'query', question: 'CV HCN' }, { authHeader: `Bearer ${makeFakeJwt(IDS.TEACHER)}` })
    );
    assert.equal(rErr.status, 500);
    const relCall = envErr.calls.rpcs.find((c) => c.fnName === 'rpc_wbk_release_query_lease');
    assert.ok(relCall, 'Lease MUST be released on unexpected error');
    assert.equal(relCall.args.p_outcome, 'RELEASED_ON_ERROR');

    // 2. Teacher cannot call admin_set_config -> 403 ADMIN_REQUIRED
    const envAdmin = createMockEnv({
      rpcHandler(fnName) {
        if (fnName === 'rpc_wbk_transition_status') {
          return Promise.resolve({ data: { ok: false, errorCode: 'VERSION_CONFLICT', currentVersion: 4 }, error: null });
        }
        return Promise.resolve({ data: { ok: true }, error: null });
      },
    });
    const rNonAdmin = await envAdmin.handler(
      makeReq({ action: 'admin_set_config', allowStudent: true }, { authHeader: `Bearer ${makeFakeJwt(IDS.TEACHER)}` })
    );
    assert.equal(rNonAdmin.status, 403);
    assert.equal((await rNonAdmin.json()).errorCode, 'ADMIN_REQUIRED');

    // 3. VERSION_CONFLICT maps to HTTP 409 with currentVersion
    const rConf = await envAdmin.handler(
      makeReq(
        { action: 'transition_status', entryId: IDS.ADMIN, expectedVersion: 2, targetStatus: 'review' },
        { authHeader: `Bearer ${makeFakeJwt(IDS.ADMIN)}` }
      )
    );
    assert.equal(rConf.status, 409);
    const bodyConf = await rConf.json();
    assert.equal(bodyConf.errorCode, 'VERSION_CONFLICT');
    assert.equal(bodyConf.currentVersion, 4);
  });
});

describe('Phase 4 — Frontend Client, XSS Safety, Ephemeral Session & Static Security Audits', () => {
  it('F1: Offline feature gate defaults OFF; client calls ONLY /functions/v1/wise-bee-knowledge without role/actorId spoofing', async () => {
    assert.equal(isWiseBeeOfflineFeatureEnabled({}), false);
    assert.equal(isWiseBeeOfflineFeatureEnabled({ VITE_ENABLE_WISE_BEE_OFFLINE: 'false' }), false);
    assert.equal(isWiseBeeOfflineFeatureEnabled({ VITE_ENABLE_WISE_BEE_OFFLINE: 'true' }), true);

    const disabledRes = await queryWiseBeeOfflineKnowledge({ question: 'CV HCN' }, { featureEnabled: false });
    assert.equal(disabledRes.ok, false);
    assert.equal(disabledRes.error.code, 'OFFLINE_FEATURE_DISABLED');

    let capturedUrl = '';
    let capturedBody = null;
    const okRes = await queryWiseBeeOfflineKnowledge(
      { question: 'CV HCN' },
      {
        featureEnabled: true,
        supabaseUrl: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
        supabaseAnonKey: 'anon-test-key',
        accessToken: 'jwt-test-token',
        async fetchImpl(url, opts) {
          capturedUrl = url;
          capturedBody = JSON.parse(opts.body);
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                ok: true,
                mode: 'offline_knowledge_v1',
                matchTier: 'EXACT_ACCENTED',
                matchedKnowledgeCode: 'MATH-06',
                replyMarkdown: 'Chu vi = (dài + rộng) × 2',
                studyHint: 'Cùng đơn vị đo',
                sourceCitation: 'SGK Toán 3',
                clarificationSuggestions: [],
              };
            },
          };
        },
      }
    );
    assert.equal(okRes.ok, true);
    assert.equal(capturedUrl, 'https://rcqgxmcqolxbrahhyxji.supabase.co/functions/v1/wise-bee-knowledge');
    assert.equal(capturedBody.action, 'query');
    assert.equal('role' in capturedBody, false);
    assert.equal('actorId' in capturedBody, false);
    assert.equal('userId' in capturedBody, false);

    // Network error handled gracefully with retryable=true
    const netRes = await invokeWiseBeeKnowledgeService(
      { action: 'list_manageable' },
      {
        featureEnabled: true,
        supabaseUrl: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
        supabaseAnonKey: 'anon-test-key',
        accessToken: 'jwt-test-token',
        async fetchImpl() {
          throw new Error('ECONNRESET');
        },
      }
    );
    assert.equal(netRes.ok, false);
    assert.equal(netRes.error.code, 'NETWORK_ERROR');
    assert.equal(netRes.error.retryable, true);
  });

  it('F2: Markdown tokenizer preserves XSS payloads as harmless plain text; Exam/Competition routes remain suppressed', () => {
    const xss = '<img src=x onerror=alert(1)> **an toàn** `<script>bad()</script>`';
    const blocks = tokenizeWiseBeeFormattedText(xss);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].segments[0].type, 'text');
    assert.equal(blocks[0].segments[0].value.includes('<img'), true);

    for (const route of ['/exam', '/exam/123', '/competition', '/competition/join', '/play/abc', '/auth']) {
      assert.equal(isWiseBeeSuppressedRoute(route), true, `Route ${route} must suppress Wise Bee`);
    }
  });

  it('F3: Static security audit — ZERO service_role/direct RPC in frontend, ZERO Gemini/OpenAI in wise-bee-knowledge, Student hard-locked in index.ts & Drawer clears RAM on account switch', () => {
    const knowledgeIdxSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase/functions/wise-bee-knowledge/index.ts'),
      'utf8'
    );
    assert.ok(knowledgeIdxSrc.includes('allowStudentPilot: false'), 'index.ts MUST keep allowStudentPilot: false');
    assert.ok(knowledgeIdxSrc.includes('.auth.getUser(jwt)'), 'index.ts MUST call getUser(jwt) explicitly');
    assert.equal(/GEMINI_API_KEY|OPENAI_API_KEY|generativelanguage\.googleapis\.com|api\.openai\.com/i.test(knowledgeIdxSrc), false);

    const handlerSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase/functions/wise-bee-knowledge/handler.ts'),
      'utf8'
    );
    assert.equal(/GEMINI_API_KEY|OPENAI_API_KEY|generativelanguage\.googleapis\.com|api\.openai\.com/i.test(handlerSrc), false);

    const frontendFiles = [
      'src/services/wiseBeeKnowledgeClient.js',
      'src/components/wise-bee/WiseBeeKnowledgeManager.jsx',
      'src/components/wise-bee/WiseBeeDrawer.jsx',
      'src/components/wise-bee/WiseBeeMessageList.jsx',
      'src/components/wise-bee/WiseBeeLauncher.jsx',
    ];
    for (const rel of frontendFiles) {
      const rawSrc = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const codeOnly = rawSrc.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
      assert.equal(/SUPABASE_SERVICE_ROLE_KEY|service_role|rpc_wbk_|dangerouslySetInnerHTML/i.test(codeOnly), false, `Forbidden pattern in ${rel}`);
    }

    const drawerSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/components/wise-bee/WiseBeeDrawer.jsx'), 'utf8');
    assert.ok(drawerSrc.includes('currentUserIdRef.current !== activeUserId'), 'Drawer MUST wipe RAM session on account switch');
    assert.ok(drawerSrc.includes('clearEphemeralSession'), 'Drawer MUST wipe RAM on close / reset');
  });

  it('F4: Phase 4B UI Polish — 3D mascot consistent across UI, reduced-motion respected, student hides technical codes & Vietnamized status labels', () => {
    // 1. Mascot asset exists and is non-empty
    const mascotPath = path.join(REPO_ROOT, 'public/images/wise-bee-mascot.png');
    assert.ok(fs.existsSync(mascotPath), '3D bee mascot asset must exist');
    assert.ok(fs.statSync(mascotPath).size > 5000, '3D bee mascot asset must be valid PNG');

    // 2. Consistent mascot component imported across launcher, drawer, message list, manager
    for (const rel of [
      'src/components/wise-bee/WiseBeeLauncher.jsx',
      'src/components/wise-bee/WiseBeeDrawer.jsx',
      'src/components/wise-bee/WiseBeeMessageList.jsx',
      'src/components/wise-bee/WiseBeeKnowledgeManager.jsx',
    ]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      assert.ok(src.includes('WiseBeeMascot'), `${rel} must use WiseBeeMascot consistently`);
    }

    // 3. Motion respects prefers-reduced-motion
    const cssSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/components/wise-bee/wiseBeeMascot.css'), 'utf8');
    assert.ok(cssSrc.includes('prefers-reduced-motion: no-preference'));
    assert.ok(cssSrc.includes('prefers-reduced-motion: reduce'));

    // 4. Student friendly source citation hides technical tags; teacher/admin keeps full detail
    const stuCite = formatFriendlySourceCitation('DRAFT_SEED • CT GDPT 2018 Toán 3 (Fixture kiểm thử cục bộ)', 'student');
    assert.equal(stuCite.includes('DRAFT_SEED'), false);
    assert.equal(stuCite.includes('Fixture'), false);
    assert.ok(stuCite.includes('Toán 3'));

    const mathCite = formatFriendlySourceCitation('Safe Math Engine V1 • Phép chia có dư Tiểu học (Fixture cục bộ)', 'student');
    assert.equal(mathCite.includes('Safe Math Engine'), false);
    assert.ok(mathCite.includes('Bảng tính Toán Tiểu học'));

    const adminCite = formatFriendlySourceCitation('DRAFT_SEED • CT GDPT 2018 Toán 3 (Chưa duyệt)', 'admin');
    assert.ok(adminCite.includes('DRAFT_SEED'));

    // 5. MessageList hides MATH-06 code pill from student; PromptChips auto-collapses when conversation starts
    const msgSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/components/wise-bee/WiseBeeMessageList.jsx'), 'utf8');
    assert.ok(msgSrc.includes('!isStudent && msg.matchedKnowledgeCode'));

    const chipSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/components/wise-bee/WiseBeePromptChips.jsx'), 'utf8');
    assert.ok(chipSrc.includes('hasConversation') && chipSrc.includes('Thu gọn') && chipSrc.includes('Mở gợi ý'));

    // 6. Status labels are 100% Vietnamized (no raw English DRAFT/REVIEW/PUBLISHED/ARCHIVED in labels)
    for (const key of ['draft', 'review', 'published', 'archived']) {
      const lbl = WISE_BEE_OFFLINE_STATUS_META[key].label;
      assert.equal(/DRAFT|REVIEW|PUBLISHED|ARCHIVED/.test(lbl), false, `Status label must be pure Vietnamese: ${lbl}`);
    }
  });
});
