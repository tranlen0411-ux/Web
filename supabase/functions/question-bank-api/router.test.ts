// supabase/functions/question-bank-api/router.test.ts
// Question Bank User-Facing BFF REST Router In-Memory Unit Tests V1 (56 Tests Suite)

import {
  assertEquals,
  assertStrictEquals,
} from 'https://deno.land/std@0.168.0/testing/asserts.ts';
import {
  handleQuestionBankRequest,
  RouterDependencies,
} from './router.ts';
import { validateCreateVersionPayload } from './validation.ts';
import {
  CallerAuthClient,
  CoreRpcClient,
  ProfileQueryClient,
  InjectedAuthDependencies,
  RpcClient,
  UserFacingQuestionBankRpc,
} from './authMiddleware.ts';

// Choice-reference regression: no network or database writes.
Deno.test('QB-V2-VAL - rejects stale, malformed, empty, and conflicting choice answers', () => {
  const options = [
    { id: 'opt_1', text: '4' },
    { id: 'opt_2', text: '5' },
    { id: 'opt_3', text: '6' },
  ];
  const check = (answer_key: Record<string, unknown>, choices: unknown = options) =>
    validateCreateVersionPayload({ prompt: '2 + 3 = ?', options: choices, answer_key });

  // Valid single_choice & multiple_choice (flat and nested)
  assertStrictEquals(check({ correct_option_id: 'opt_2' }).valid, true);
  assertStrictEquals(check({ correct_answers: { correct_option_id: 'opt_2' } }).valid, true);
  assertStrictEquals(check({ correct_option_ids: ['opt_1', 'opt_2'] }).valid, true);
  assertStrictEquals(check({ correct_answers: { correct_option_ids: ['opt_1', 'opt_3'] } }).valid, true);

  // Stale / deleted option reference (e.g. opt_4 after removing an option)
  assertStrictEquals(check({ correct_option_id: 'opt_4' }).valid, false);
  assertStrictEquals(check({ correct_option_id: 'opt_99' }).valid, false);
  assertStrictEquals(check({ correct_answers: { correct_option_id: 'opt_99' } }).valid, false);
  assertStrictEquals(check({ correct_option_ids: ['opt_2', 'opt_99'] }).valid, false);

  // Empty, non-string, or duplicate correct_option_ids
  assertStrictEquals(check({ correct_option_id: '' }).valid, false);
  assertStrictEquals(check({ correct_option_ids: [] }).valid, false);
  assertStrictEquals(check({ correct_option_ids: ['opt_1', 'opt_1'] }).valid, false);

  // Conflicting answer key styles
  assertStrictEquals(check({ correct_option_id: 'opt_1', correct_option_ids: ['opt_2'] }).valid, false);
  assertStrictEquals(check({ correct_answers: { correct_option_id: 'opt_1', correct_option_ids: ['opt_2'] } }).valid, false);
  assertStrictEquals(check({ correct_option_id: 'opt_1', correct_answers: { correct_option_id: 'opt_99' } }).valid, false);
  assertStrictEquals(check({ correct_option_id: 'opt_1', correct_answers: ['4'] }).valid, false);
  assertStrictEquals(check({ correct_option_id: 'opt_1', correct_answer: 'opt_2' }).valid, false);

  // Duplicate, empty, or malformed options
  assertStrictEquals(check({ correct_option_id: 'opt_1' }, [{ id: 'opt_1', text: '4' }, { id: 'opt_1', text: '5' }]).valid, false);
  assertStrictEquals(check({ correct_option_id: 'opt_1' }, [{ id: 'opt_1', text: '4' }, { id: ' opt_1 ', text: '5' }]).valid, false);
  assertStrictEquals(check({ correct_option_id: 'opt_1' }, [{ id: '', text: '4' }, { id: 'opt_2', text: '5' }]).valid, false);
  assertStrictEquals(check({ correct_option_id: 'opt_1' }, [{ id: 'opt_1', text: '   ' }, { id: 'opt_2', text: '5' }]).valid, false);
  assertStrictEquals(check({ correct_option_id: 'opt_1' }, [{ id: 'opt_1', text: '4' }]).valid, false);
  assertStrictEquals(check({ correct_option_id: 'opt_1' }, null).valid, false);

  // Existing V1 non-choice (fill_blank, short_answer, essay) and simplified test contracts must remain supported
  assertStrictEquals(check({ correct_answers: ['5'] }, []).valid, true);
  assertStrictEquals(check({}, []).valid, true);
  assertStrictEquals(check({ a: 1 }, undefined).valid, true);
});

Deno.test('QB-V2-VAL-ROUTE - POST /qb/questions/:id/versions blocks stale choice answer before RPC', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'POST',
    body: {
      prompt: '2 + 3 = ?',
      options: [
        { id: 'opt_1', text: '5' },
        { id: 'opt_2', text: '6' },
        { id: 'opt_3', text: '7' },
      ],
      answer_key: { correct_option_id: 'opt_4' },
    },
  });
  const res = await handleQuestionBankRequest(req, deps);

  assertStrictEquals(res.status, 400);
  const body = await res.json();
  assertStrictEquals(body.success, false);
  assertStrictEquals(body.error_code, 'INVALID_INPUT');
  assertStrictEquals(mockRpc.calls.length, 0);
});

// ----------------------------------------------------------------------------
// Test Fixtures & Constants
// ----------------------------------------------------------------------------

const VALID_ITEM_ID = '00000000-0000-0000-0000-000000000001';
const VALID_VERSION_ID = '00000000-0000-0000-0000-000000000002';
const VALID_USER_ID = '11111111-1111-1111-1111-111111111111';
const VALID_STUDENT_ID = '22222222-2222-2222-2222-222222222222';

// ----------------------------------------------------------------------------
// Local Type Guards & Helpers
// ----------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  );
}

// Narrowly scoped helper để ép kiểu fixture dị tật cho Dependency Fail-Closed Tests (RT-53, RT-54)
function asMalformedRouterDependencies(value: unknown): RouterDependencies {
  return value as unknown as RouterDependencies;
}

function createTestRequest(
  url: string,
  options: {
    method?: string;
    authHeader?: string;
    body?: string | Record<string, unknown>;
  } = {}
): Request {
  const headers = new Headers();
  if (options.authHeader !== undefined) {
    headers.set('Authorization', options.authHeader);
  } else {
    // Mặc định gắn header auth hợp lệ cho test
    headers.set('Authorization', 'Bearer valid-token-test');
  }

  const method = options.method || 'GET';
  let bodyContent: string | undefined;

  if (options.body !== undefined) {
    if (typeof options.body === 'string') {
      bodyContent = options.body;
    } else {
      bodyContent = JSON.stringify(options.body);
      headers.set('Content-Type', 'application/json');
    }
  }

  return new Request(url, {
    method,
    headers,
    body: bodyContent,
  });
}

// ----------------------------------------------------------------------------
// Typed Mock Factories
// ----------------------------------------------------------------------------

interface MockRpcCall {
  name: UserFacingQuestionBankRpc;
  args: Record<string, unknown>;
}

type MockRpcResult = {
  data: unknown;
  error: unknown;
};

function createMockRpcClient(config: {
  data?: unknown;
  error?: unknown;
  handler?: (name: UserFacingQuestionBankRpc, args: Record<string, unknown>) => MockRpcResult;
} = {}) {
  const calls: MockRpcCall[] = [];

  const client: RpcClient = {
    async rpc(name: UserFacingQuestionBankRpc, args: Record<string, unknown>): Promise<MockRpcResult> {
      calls.push({ name, args });
      if (config.handler) {
        return config.handler(name, args);
      }
      return {
        data: config.data !== undefined ? config.data : null,
        error: config.error !== undefined ? config.error : null,
      };
    },
  };

  return { client, calls };
}

function createMockAuthDeps(config: {
  userId?: string;
  role?: 'admin' | 'teacher' | 'student';
  isDisabled?: boolean;
  getUserError?: unknown;
  profileError?: unknown;
  nullProfile?: boolean;
} = {}) {
  const userId = config.userId || VALID_USER_ID;
  const role = config.role || 'teacher';
  const isDisabled = config.isDisabled || false;

  let getUserCalls = 0;
  let maybeSingleCalls = 0;

  const callerAuthClient: CallerAuthClient = {
    auth: {
      async getUser() {
        getUserCalls++;
        if (config.getUserError) {
          return { data: { user: null }, error: config.getUserError };
        }
        return {
          data: { user: { id: userId } },
          error: null,
        };
      },
    },
  };

  const profileQueryClient: ProfileQueryClient = {
    from(_table: 'profiles') {
      return {
        select(_cols: string) {
          return {
            eq(_col: string, _val: string) {
              return {
                async maybeSingle() {
                  maybeSingleCalls++;
                  if (config.profileError) {
                    return { data: null, error: config.profileError };
                  }
                  if (config.nullProfile) {
                    return { data: null, error: null };
                  }
                  return {
                    data: {
                      id: userId,
                      role,
                      is_disabled: isDisabled,
                    },
                    error: null,
                  };
                },
              };
            },
          };
        },
      };
    },
  };

  const authDeps: InjectedAuthDependencies = {
    mode: 'injected',
    callerAuthClient,
    profileQueryClient,
  };

  return {
    authDeps,
    spies: {
      get getUserCalls() {
        return getUserCalls;
      },
      get maybeSingleCalls() {
        return maybeSingleCalls;
      },
    },
  };
}

function createRouterDeps(
  authDeps: InjectedAuthDependencies,
  rpcClient: RpcClient
): RouterDependencies {
  return {
    mode: 'injected',
    authDeps,
    rpcClient,
  };
}

// ----------------------------------------------------------------------------
// Assertion Helpers
// ----------------------------------------------------------------------------

async function assertErrorResponse(
  res: Response,
  expectedStatus: number,
  expectedErrorCode: string,
  expectedErrorMessage: string,
  forbiddenSubstrings?: string[]
): Promise<void> {
  assertStrictEquals(res.status, expectedStatus);
  assertStrictEquals(res.headers.get('Access-Control-Allow-Origin'), '*');
  assertStrictEquals(res.headers.get('Content-Type'), 'application/json');

  const json: unknown = await res.json();
  if (!isRecord(json)) {
    throw new Error('Expected response body to be a plain object');
  }
  assertStrictEquals(json.success, false);
  assertStrictEquals(json.error_code, expectedErrorCode);
  assertStrictEquals(json.message, expectedErrorMessage);

  if (forbiddenSubstrings && forbiddenSubstrings.length > 0) {
    const rawText = JSON.stringify(json);
    for (const forbidden of forbiddenSubstrings) {
      if (rawText.toLowerCase().includes(forbidden.toLowerCase())) {
        throw new Error(`Public response leaked raw sensitive substring: "${forbidden}"`);
      }
    }
  }
}

async function assertSuccessResponse<T = Record<string, unknown>>(
  res: Response,
  expectedStatus: number,
  validator?: (data: T) => void
): Promise<T> {
  assertStrictEquals(res.status, expectedStatus);
  assertStrictEquals(res.headers.get('Access-Control-Allow-Origin'), '*');
  assertStrictEquals(res.headers.get('Content-Type'), 'application/json');

  const json: unknown = await res.json();
  if (!isRecord(json)) {
    throw new Error('Expected response body to be a plain object');
  }
  assertStrictEquals(json.success, true);
  if (!('data' in json)) {
    throw new Error('Expected success envelope to contain data field');
  }
  const data = json.data as T;
  if (validator) {
    validator(data);
  }
  return data;
}

// ============================================================================
// Group A: Routing, HTTP Methods, Preflight & 404 Boundaries (7 Tests: RT-01 — RT-07)
// ============================================================================

Deno.test('RT-01 - OPTIONS Preflight Request -> 200 OK with CORS', async () => {
  const req = new Request('https://example.test/qb/questions', { method: 'OPTIONS' });
  const res = await handleQuestionBankRequest(req);

  assertStrictEquals(res.status, 200);
  assertStrictEquals(res.headers.get('Access-Control-Allow-Origin'), '*');
  const bodyText = await res.text();
  assertStrictEquals(bodyText, 'ok');
});

Deno.test('RT-02 - Route không tồn tại -> 404 NOT_FOUND', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/unknown_endpoint');
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 404, 'NOT_FOUND', 'Đường dẫn API không tồn tại.');
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-03 - Method không được hỗ trợ (DELETE /qb/questions) -> 404 NOT_FOUND', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', { method: 'DELETE' });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 404, 'NOT_FOUND', 'Đường dẫn API không tồn tại.');
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-04 - Trailing slash URL (/qb/questions/) normalizes to list route -> 200 OK', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: { success: true, total_count: 0, page: 1, page_size: 20, items: [] },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions/');
  const res = await handleQuestionBankRequest(req, deps);

  await assertSuccessResponse(res, 200);
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_list_questions');
});

Deno.test('RT-05 - ID câu hỏi không phải UUID (/qb/questions/bad-id/versions) -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions/not-a-valid-uuid/versions', {
    method: 'POST',
    body: { prompt: 'Valid Prompt', answer_key: { correct: 'A' } },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 400, 'INVALID_INPUT', 'ID câu hỏi không đúng định dạng UUID.');
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-06 - Giáo viên gọi ID không phải UUID (/qb/student/questions/bad-id) -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/student/questions/123-bad-uuid');
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 400, 'INVALID_INPUT', 'ID câu hỏi không đúng định dạng UUID.');
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-06B - Học sinh gọi ID bất kỳ (/qb/student/questions/:id) -> 403 FORBIDDEN trước RPC', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_STUDENT_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/student/questions/123-bad-uuid');
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Học sinh không có quyền truy cập trực tiếp vào Ngân hàng câu hỏi. Vui lòng truy cập thông qua bài tập hoặc đề kiểm tra được giao.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-07 - VersionId nguồn không phải UUID (/qb/versions/bad-id/fork) -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/versions/invalid-uuid-format/fork', {
    method: 'POST',
    body: {},
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_INPUT',
    'ID phiên bản nguồn (versionId) không đúng định dạng UUID.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

// ============================================================================
// Group B: Auth Context, Role Enforcement & Identity Propagation (8 Tests: RT-08 — RT-15)
// ============================================================================

Deno.test('RT-08 - Thiếu Header Authorization -> 401 UNAUTHORIZED', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = new Request('https://example.test/qb/questions', { method: 'GET' });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    401,
    'UNAUTHORIZED',
    'Yêu cầu xác thực Bearer token trong header Authorization.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-09 - Tài khoản bị vô hiệu hóa (is_disabled: true) -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', isDisabled: true });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions');
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 403, 'FORBIDDEN', 'Tài khoản của bạn đã bị vô hiệu hóa.');
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-10 - Học sinh cố tạo câu hỏi (POST /qb/questions) -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_STUDENT_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: {
      title: 'Math Question',
      subject: 'Math',
      grade_level: 10,
      prompt: 'Calculate 1+1',
      answer_key: { value: 2 },
    },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Chỉ giáo viên hoặc quản trị viên mới có quyền tạo câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-11 - Học sinh cố xem authoring detail (GET /qb/authoring/questions/:id) -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_STUDENT_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/authoring/questions/${VALID_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Học sinh không có quyền xem chi tiết soạn thảo câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-12 - Học sinh cố xem danh sách câu hỏi (GET /qb/questions) -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_STUDENT_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions');
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Chỉ giáo viên và quản trị viên mới có quyền duyệt danh sách ngân hàng câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-13 - Học sinh cố fork câu hỏi (POST /qb/versions/:id/fork) -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_STUDENT_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/versions/${VALID_VERSION_ID}/fork`, {
    method: 'POST',
    body: {},
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Chỉ giáo viên và quản trị viên mới có quyền sao chép câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-14 - Học sinh cố sửa metadata (PATCH /qb/questions/:id/metadata) -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_STUDENT_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/metadata`, {
    method: 'PATCH',
    body: { title: 'Updated Title' },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Chỉ giáo viên và quản trị viên mới có quyền cập nhật metadata.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-15 - Lan truyền Trusted Identity: p_caller_id & p_actor_role chỉ lấy từ Auth Context', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      version_id: VALID_VERSION_ID,
      code: 'Q-001',
      version_number: 1,
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: {
      title: 'Valid Question Title',
      subject: 'Physics',
      grade_level: 11,
      prompt: 'State Newton First Law',
      answer_key: { correct_option: 'Inertia' },
    },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertSuccessResponse(res, 201);
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_create_question');
  assertStrictEquals(mockRpc.calls[0].args.p_caller_id, VALID_USER_ID);
  assertStrictEquals(mockRpc.calls[0].args.p_actor_role, 'teacher');
});

// ============================================================================
// Group C: Validation, Body Payloads & Query Sanitization (9 Tests: RT-16 — RT-24)
// ============================================================================

Deno.test('RT-16 - Body JSON cú pháp hỏng (POST /qb/questions) -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: '{ invalid_json_syntax: true, ',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 400, 'INVALID_INPUT', 'JSON body không hợp lệ.');
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-17 - Payload thiếu trường prompt bắt buộc -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: {
      title: 'Incomplete Question',
      subject: 'Math',
      grade_level: 10,
      answer_key: { val: 1 },
    },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_INPUT',
    'Nội dung đề bài (prompt) không được để trống.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-18A - Injection trường cấm server_grading trong payload -> 400 INVALID_REQUEST_FIELD', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: {
      title: 'Valid Title',
      subject: 'Math',
      grade_level: 10,
      prompt: 'Prompt text',
      answer_key: { val: 1 },
      server_grading: { secret: 'bypass' },
    },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_REQUEST_FIELD',
    'Trường dữ liệu bị cấm: server_grading'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-18B - Gửi trường không nằm trong allowlist (id) -> 400 INVALID_REQUEST_FIELD', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: {
      title: 'Valid Title',
      subject: 'Math',
      grade_level: 10,
      prompt: 'Prompt text',
      answer_key: { val: 1 },
      id: VALID_ITEM_ID,
    },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_REQUEST_FIELD',
    'Trường không nằm trong danh sách cho phép: id'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-19 - Query param lạ ngoài allowlist (GET /qb/student/questions/:id) -> 400 INVALID_REQUEST_FIELD', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(
    `https://example.test/qb/student/questions/${VALID_ITEM_ID}?unknown_filter=true`
  );
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_REQUEST_FIELD',
    'Tham số query không hợp lệ: unknown_filter'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-20 - version_id trong query không phải UUID -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(
    `https://example.test/qb/student/questions/${VALID_ITEM_ID}?version_id=not-a-uuid`
  );
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_INPUT',
    'Tham số version_id không đúng định dạng UUID.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-21 - page_size > 100 trong danh sách câu hỏi -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions?page_size=150');
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_INPUT',
    'Tham số page_size phải nằm trong khoảng từ 1 đến 100.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-22 - Query param lạ ngoài allowlist trong danh sách -> 400 INVALID_REQUEST_FIELD', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions?malicious_filter=true');
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_REQUEST_FIELD',
    'Tham số query không hợp lệ: malicious_filter'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-23 - Body update metadata rỗng (PATCH /qb/questions/:id/metadata) -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/metadata`, {
    method: 'PATCH',
    body: {},
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_INPUT',
    'Phải cập nhật ít nhất một trường thông tin metadata.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-24 - Injection trường cấm p_caller_id trong tạo version -> 400 INVALID_REQUEST_FIELD', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'POST',
    body: {
      prompt: 'New Version Prompt',
      answer_key: { answer: 'B' },
      p_caller_id: 'injected-user',
    },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_REQUEST_FIELD',
    'Trường dữ liệu bị cấm: p_caller_id'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

// ============================================================================
// Group D: RPC Success End-to-End Contracts (7 Tests: RT-25 — RT-31)
// ============================================================================

Deno.test('RT-25 - RPC1 rpc_qb_create_question thành công -> 201 CREATED', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      version_id: VALID_VERSION_ID,
      code: 'Q-TEST-001',
      version_number: 1,
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: {
      title: 'Algebra 1',
      subject: 'Math',
      grade_level: 9,
      prompt: 'Solve 2x = 4',
      answer_key: { x: 2 },
    },
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; version_id: string; code: string; version_number: number }>(
    res,
    201
  );
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.version_id, VALID_VERSION_ID);
  assertStrictEquals(data.code, 'Q-TEST-001');
  assertStrictEquals(data.version_number, 1);

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_create_question');
  assertStrictEquals(mockRpc.calls[0].args.p_caller_id, VALID_USER_ID);
  assertStrictEquals(mockRpc.calls[0].args.p_actor_role, 'teacher');
});

Deno.test('RT-26 - RPC2 rpc_qb_create_version thành công -> 201 CREATED', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      version_id: VALID_VERSION_ID,
      version_number: 2,
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'POST',
    body: {
      prompt: 'Solve 3x = 9',
      answer_key: { x: 3 },
    },
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; version_id: string; version_number: number }>(
    res,
    201
  );
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.version_id, VALID_VERSION_ID);
  assertStrictEquals(data.version_number, 2);

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_create_version');
  assertStrictEquals(mockRpc.calls[0].args.p_item_id, VALID_ITEM_ID);
});

Deno.test('RT-27 - Giáo viên xem trước định dạng học sinh (Projection STUDENT_SAFE) -> 200 OK', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      projection: 'STUDENT_SAFE',
      item: { id: VALID_ITEM_ID, title: 'Student Safe Question', subject: 'History' },
      version: { id: VALID_VERSION_ID, prompt: 'When was 1945?' },
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/student/questions/${VALID_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ projection: string; item: Record<string, unknown>; version: Record<string, unknown> }>(
    res,
    200
  );
  assertStrictEquals(data.projection, 'STUDENT_SAFE');
  assertEquals(data.item.id, VALID_ITEM_ID);
  assertEquals(data.version.id, VALID_VERSION_ID);

  // Security Check: Khẳng định đáp án và server_grading tuyệt đối không có trong response
  assertStrictEquals('answer_key' in data, false);
  assertStrictEquals('correct_answer' in data, false);
  assertStrictEquals('server_grading' in data, false);

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_get_student_question');
});

Deno.test('RT-27B - Học sinh gọi GET /qb/student/questions/:id -> 403 FORBIDDEN, RPC không bao giờ được gọi', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_STUDENT_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/student/questions/${VALID_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Học sinh không có quyền truy cập trực tiếp vào Ngân hàng câu hỏi. Vui lòng truy cập thông qua bài tập hoặc đề kiểm tra được giao.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-28 - RPC4 rpc_qb_get_authoring_detail thành công (Projection AUTHORING_SAFE) -> 200 OK', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      projection: 'AUTHORING_SAFE',
      item: { id: VALID_ITEM_ID, author_id: VALID_USER_ID, title: 'Teacher Detail' },
      version: { id: VALID_VERSION_ID, prompt: 'Teacher Prompt' },
      answer_key: { correct_answer: 'Detailed Key' },
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/authoring/questions/${VALID_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ projection: string; answer_key: Record<string, unknown> }>(
    res,
    200
  );
  assertStrictEquals(data.projection, 'AUTHORING_SAFE');
  assertEquals(data.answer_key.correct_answer, 'Detailed Key');

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_get_authoring_detail');
});

Deno.test('RT-29 - RPC5 rpc_qb_list_questions thành công -> 200 OK', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      total_count: 1,
      page: 1,
      page_size: 20,
      items: [{ id: VALID_ITEM_ID, title: 'Item 1' }],
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions?page=1&page_size=20');
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ total_count: number; items: unknown[] }>(
    res,
    200
  );
  assertStrictEquals(data.total_count, 1);
  assertStrictEquals(data.items.length, 1);

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_list_questions');
});

Deno.test('RT-30 - RPC6 rpc_qb_fork_question thành công -> 201 CREATED', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      version_id: VALID_VERSION_ID,
      code: 'Q-FORKED-001',
      forked_from_version_id: VALID_VERSION_ID,
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/versions/${VALID_VERSION_ID}/fork`, {
    method: 'POST',
    body: { title: 'Forked Question Title' },
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; forked_from_version_id: string }>(
    res,
    201
  );
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.forked_from_version_id, VALID_VERSION_ID);

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_fork_question');
});

Deno.test('RT-31 - RPC7 rpc_qb_update_item_metadata thành công -> 200 OK', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/metadata`, {
    method: 'PATCH',
    body: { title: 'New Valid Title' },
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; message: string }>(
    res,
    200
  );
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.message, 'Item metadata updated successfully');

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
  assertEquals(mockRpc.calls[0].args.p_payload, { title: 'New Valid Title' });
  assertStrictEquals('p_updates' in mockRpc.calls[0].args, false);
});

// ============================================================================
// Group E: Business Errors, Status Mapping & Leakage Assertions (7 Tests: RT-32 — RT-38)
// ============================================================================

Deno.test('RT-32 - RPC1 trả FORBIDDEN_VISIBILITY -> 403 FORBIDDEN_VISIBILITY', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: { success: false, error_code: 'FORBIDDEN_VISIBILITY' },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: { title: 'T', subject: 'S', grade_level: 10, prompt: 'P', answer_key: { a: 1 } },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN_VISIBILITY',
    'Chỉ quản trị viên mới có quyền thiết lập trạng thái chia sẻ mẫu công khai.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_create_question');
});

Deno.test('RT-33 - RPC2 trả ITEM_NOT_FOUND -> 404 NOT_FOUND', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: { success: false, error_code: 'ITEM_NOT_FOUND' },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'POST',
    body: { prompt: 'P', answer_key: { a: 1 } },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    404,
    'NOT_FOUND',
    'Không tìm thấy câu hỏi yêu cầu.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_create_version');
});

Deno.test('RT-34 - RPC3 trả ITEM_NOT_FOUND -> 404 NOT_FOUND', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: { success: false, error_code: 'ITEM_NOT_FOUND' },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/student/questions/${VALID_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    404,
    'NOT_FOUND',
    'Không tìm thấy câu hỏi yêu cầu.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_get_student_question');
});

Deno.test('RT-35 - RPC4 trả FORBIDDEN -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: { success: false, error_code: 'FORBIDDEN' },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/authoring/questions/${VALID_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Bạn không có quyền thực hiện thao tác này trên câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_get_authoring_detail');
});

Deno.test('RT-36 - RPC6 trả SOURCE_VERSION_NOT_FOUND -> 404 NOT_FOUND', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: { success: false, error_code: 'SOURCE_VERSION_NOT_FOUND' },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/versions/${VALID_VERSION_ID}/fork`, {
    method: 'POST',
    body: {},
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    404,
    'NOT_FOUND',
    'Không tìm thấy phiên bản câu hỏi nguồn để sao chép.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_fork_question');
});

Deno.test('RT-37 - RPC7 trả UNAUTHORIZED_ROLE -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: { success: false, error_code: 'UNAUTHORIZED_ROLE' },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/metadata`, {
    method: 'PATCH',
    body: { title: 'New Title' },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Bạn không có quyền thực hiện thao tác này trên câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
});

Deno.test('RT-38 - RPC1 trả DATABASE_ERROR -> 500 INTERNAL_ERROR (Khẳng định không rò rỉ SQL thô)', async () => {
  const rawSqlLeak = 'pg_catalog.query error: relation question_bank_items corrupted in postgres';
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'DATABASE_ERROR',
      message: rawSqlLeak,
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: { title: 'T', subject: 'S', grade_level: 10, prompt: 'P', answer_key: { a: 1 } },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    500,
    'INTERNAL_ERROR',
    'Đã xảy ra lỗi máy chủ nội bộ.',
    ['pg_catalog', 'relation question_bank_items corrupted', 'postgres']
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_create_question');
});

// ============================================================================
// Group F: Malformed RPC Responses for ALL 7 Mappers + Transport Error (8 Tests: RT-39 — RT-46)
// ============================================================================

Deno.test('RT-39 - RPC1 trả response dị tật (thiếu item_id) -> Fail-closed 500 INTERNAL_ERROR', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      version_id: VALID_VERSION_ID,
      code: 'Q-001',
      version_number: 1,
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: { title: 'T', subject: 'S', grade_level: 10, prompt: 'P', answer_key: { a: 1 } },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 500, 'INTERNAL_ERROR', 'Phản hồi máy chủ không hợp lệ.');
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_create_question');
});

Deno.test('RT-40 - RPC2 trả version_number âm -> Fail-closed 500 INTERNAL_ERROR', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      version_id: VALID_VERSION_ID,
      version_number: -5,
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'POST',
    body: { prompt: 'P', answer_key: { a: 1 } },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 500, 'INTERNAL_ERROR', 'Phản hồi máy chủ không hợp lệ.');
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_create_version');
});

Deno.test('RT-41 - RPC3 trả sai projection (AUTHORING_SAFE thay vì STUDENT_SAFE) -> Fail-closed 500', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      projection: 'AUTHORING_SAFE',
      item: { id: VALID_ITEM_ID },
      version: { id: VALID_VERSION_ID },
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/student/questions/${VALID_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 500, 'INTERNAL_ERROR', 'Phản hồi máy chủ không hợp lệ.');
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_get_student_question');
});

Deno.test('RT-42 - RPC4 trả answer_key dạng string thay vì object -> Fail-closed 500 INTERNAL_ERROR', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      projection: 'AUTHORING_SAFE',
      item: { id: VALID_ITEM_ID },
      version: { id: VALID_VERSION_ID },
      answer_key: 'malformed string instead of record',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/authoring/questions/${VALID_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 500, 'INTERNAL_ERROR', 'Phản hồi máy chủ không hợp lệ.');
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_get_authoring_detail');
});

Deno.test('RT-43 - RPC5 trả total_count âm -> Fail-closed 500 INTERNAL_ERROR', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      total_count: -1,
      page: 1,
      page_size: 20,
      items: [],
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions');
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 500, 'INTERNAL_ERROR', 'Phản hồi máy chủ không hợp lệ.');
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_list_questions');
});

Deno.test('RT-44 - RPC6 thiếu forked_from_version_id -> Fail-closed 500 INTERNAL_ERROR', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      version_id: VALID_VERSION_ID,
      code: 'Q-FORK-001',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/versions/${VALID_VERSION_ID}/fork`, {
    method: 'POST',
    body: {},
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 500, 'INTERNAL_ERROR', 'Phản hồi máy chủ không hợp lệ.');
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_fork_question');
});

Deno.test('RT-45 - RPC7 trả item_id không phải UUID -> Fail-closed 500 INTERNAL_ERROR', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: 'bad-uuid',
      message: 'Updated',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/metadata`, {
    method: 'PATCH',
    body: { title: 'Updated' },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 500, 'INTERNAL_ERROR', 'Phản hồi máy chủ không hợp lệ.');
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
});

Deno.test('RT-46 - RPC Transport Error (Network Timeout) -> 500 INTERNAL_ERROR (Khẳng định không lộ stack)', async () => {
  const rawTransportDetail = 'TCP timeout connection dropped at 10.0.0.1:5432 internal socket stack';
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    error: new Error(rawTransportDetail),
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: { title: 'T', subject: 'S', grade_level: 10, prompt: 'P', answer_key: { a: 1 } },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    500,
    'INTERNAL_ERROR',
    'Đã xảy ra lỗi máy chủ nội bộ khi thực thi thao tác.',
    ['TCP timeout', '10.0.0.1:5432', 'socket stack']
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_create_question');
});

// ============================================================================
// Group G: Security Invariants, School Isolation, Fork Paths & DI Guards (9 Tests: RT-47 — RT-54)
// ============================================================================

Deno.test('RT-47 - Tạo câu hỏi với visibility: school_shared -> 409 SCHOOL_CONTEXT_NOT_AVAILABLE', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: {
      title: 'T',
      subject: 'S',
      grade_level: 10,
      prompt: 'P',
      answer_key: { a: 1 },
      visibility: 'school_shared',
    },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    409,
    'SCHOOL_CONTEXT_NOT_AVAILABLE',
    'Tính năng chia sẻ cấp trường (school_shared) chưa được hỗ trợ trong phiên bản này.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-48 - Gửi caller_id=hacker trong body -> 400 INVALID_REQUEST_FIELD (Chặn giả mạo danh tính)', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions', {
    method: 'POST',
    body: {
      title: 'T',
      subject: 'S',
      grade_level: 10,
      prompt: 'P',
      answer_key: { a: 1 },
      caller_id: 'attacker-injected-id',
    },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_REQUEST_FIELD',
    'Trường dữ liệu bị cấm: caller_id'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-49 - Lọc danh sách với visibility=school_shared -> 409 SCHOOL_CONTEXT_NOT_AVAILABLE', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions?visibility=school_shared');
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    409,
    'SCHOOL_CONTEXT_NOT_AVAILABLE',
    'Lọc danh sách school_shared chưa được hỗ trợ ở phiên bản này.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-50 - Fork câu hỏi với visibility: school_shared -> 409 SCHOOL_CONTEXT_NOT_AVAILABLE', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/versions/${VALID_VERSION_ID}/fork`, {
    method: 'POST',
    body: { visibility: 'school_shared' },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    409,
    'SCHOOL_CONTEXT_NOT_AVAILABLE',
    'Tính năng chia sẻ cấp trường (school_shared) chưa được hỗ trợ.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-51 - Sửa metadata với visibility: school_shared -> 409 SCHOOL_CONTEXT_NOT_AVAILABLE', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/metadata`, {
    method: 'PATCH',
    body: { visibility: 'school_shared' },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    409,
    'SCHOOL_CONTEXT_NOT_AVAILABLE',
    'Không thể chuyển sang trạng thái chia sẻ trường học (school_shared) ở phiên bản V1.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-52A - Fork câu hỏi với empty text body ("") -> 201 CREATED với overrides rỗng', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      version_id: VALID_VERSION_ID,
      code: 'Q-FORK-52A',
      forked_from_version_id: VALID_VERSION_ID,
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/versions/${VALID_VERSION_ID}/fork`, {
    method: 'POST',
    body: '',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertSuccessResponse(res, 201);
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_fork_question');
  assertEquals(mockRpc.calls[0].args.p_overrides, {});
});

Deno.test('RT-52B - Fork câu hỏi với explicit JSON rỗng ("{}") -> 201 CREATED với overrides rỗng', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      version_id: VALID_VERSION_ID,
      code: 'Q-FORK-52B',
      forked_from_version_id: VALID_VERSION_ID,
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/versions/${VALID_VERSION_ID}/fork`, {
    method: 'POST',
    body: {},
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertSuccessResponse(res, 201);
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_fork_question');
  assertEquals(mockRpc.calls[0].args.p_overrides, {});
});

Deno.test('RT-53 - Injected RouterDependencies thiếu rpcClient -> 500 INTERNAL_ERROR (Fail-closed)', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const malformedDeps = asMalformedRouterDependencies({
    mode: 'injected',
    authDeps: mockAuth.authDeps,
  });

  const req = createTestRequest('https://example.test/qb/questions');
  const res = await handleQuestionBankRequest(req, malformedDeps);

  await assertErrorResponse(
    res,
    500,
    'INTERNAL_ERROR',
    'Cấu hình router mock dependencies không đầy đủ.'
  );
});

Deno.test('RT-54 - Injected RouterDependencies thiếu authDeps -> 500 INTERNAL_ERROR (Không fallback production)', async () => {
  const mockRpc = createMockRpcClient();
  const malformedDeps = asMalformedRouterDependencies({
    mode: 'injected',
    rpcClient: mockRpc.client,
  });

  const req = createTestRequest('https://example.test/qb/questions');
  const res = await handleQuestionBankRequest(req, malformedDeps);

  await assertErrorResponse(
    res,
    500,
    'INTERNAL_ERROR',
    'Cấu hình router mock dependencies không đầy đủ.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

// ============================================================================
// Group H: Soft Delete / Archive Question Tests (8 Tests: RT-ARCHIVE-01 — RT-ARCHIVE-08)
// ============================================================================

Deno.test('RT-ARCHIVE-01 - Admin archive câu hỏi bất kỳ thành công -> 200 OK', async () => {
  const mockAuth = createMockAuthDeps({ role: 'admin', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/archive`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; status: string; message: string }>(
    res,
    200
  );
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.status, 'archived');
  assertStrictEquals(data.message, 'Item metadata updated successfully');

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
  assertStrictEquals(mockRpc.calls[0].args.p_actor_role, 'admin');
  assertStrictEquals(mockRpc.calls[0].args.p_item_id, VALID_ITEM_ID);
  assertEquals(mockRpc.calls[0].args.p_payload, { status: 'archived' });
});

Deno.test('RT-ARCHIVE-02 - Teacher archive câu hỏi của chính mình thành công -> 200 OK', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/archive`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; status: string; message: string }>(
    res,
    200
  );
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.status, 'archived');

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
  assertStrictEquals(mockRpc.calls[0].args.p_caller_id, VALID_USER_ID);
  assertStrictEquals(mockRpc.calls[0].args.p_actor_role, 'teacher');
  assertEquals(mockRpc.calls[0].args.p_payload, { status: 'archived' });
});

Deno.test('RT-ARCHIVE-03 - Teacher cố archive câu hỏi của giáo viên khác -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'FORBIDDEN',
      message: 'You can only update your own questions',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/archive`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Bạn không có quyền thực hiện thao tác này trên câu hỏi.'
  );

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
});

Deno.test('RT-ARCHIVE-04 - Student cố archive câu hỏi -> 403 FORBIDDEN (Chặn ngay tại BFF Gateway)', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_STUDENT_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/archive`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Chỉ giáo viên và quản trị viên mới có quyền ẩn câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-ARCHIVE-05 - ID câu hỏi không phải UUID (/qb/questions/invalid-id/archive) -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions/invalid-uuid-format/archive', {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_INPUT',
    'ID câu hỏi không đúng định dạng UUID.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-ARCHIVE-06 - Item không tồn tại (ITEM_NOT_FOUND) -> 404 NOT_FOUND', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'ITEM_NOT_FOUND',
      message: 'Question item not found',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/archive`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    404,
    'NOT_FOUND',
    'Không tìm thấy câu hỏi yêu cầu.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
});

Deno.test('RT-ARCHIVE-07 - Câu hỏi đã được archive trước đó (Idempotent Archive) -> 200 OK', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/archive`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; status: string }>(res, 200);
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.status, 'archived');
  assertStrictEquals(mockRpc.calls.length, 1);
});

Deno.test('RT-ARCHIVE-08 - Không dùng hard DELETE (Khẳng định dùng rpc_qb_update_item_metadata PATCH)', async () => {
  const mockAuth = createMockAuthDeps({ role: 'admin', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/archive`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertSuccessResponse(res, 200);
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
  assertEquals(mockRpc.calls[0].args.p_payload, { status: 'archived' });
});

Deno.test('RT-ARCHIVE-09 - Default list query (GET /qb/questions) không truyền status -> DB RPC nhận filter mặc định để tự loại archived', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      total_count: 1,
      page: 1,
      page_size: 20,
      items: [{ id: VALID_ITEM_ID, status: 'published', title: 'Active item' }],
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions?page=1&page_size=20');
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ total_count: number; items: unknown[] }>(res, 200);
  assertStrictEquals(data.total_count, 1);
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_list_questions');
  assertEquals(mockRpc.calls[0].args.p_filters, { page: 1, page_size: 20 });
});

Deno.test('RT-ARCHIVE-10 - Explicit status=archived query supported in listQuestions -> 200 OK', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      total_count: 1,
      page: 1,
      page_size: 20,
      items: [{ id: VALID_ITEM_ID, status: 'archived', title: 'Archived item' }],
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions?status=archived&page=1&page_size=20');
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ total_count: number; items: unknown[] }>(res, 200);
  assertStrictEquals(data.total_count, 1);
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_list_questions');
  assertEquals(mockRpc.calls[0].args.p_filters, {
    status: 'archived',
    page: 1,
    page_size: 20,
  });
});

// ----------------------------------------------------------------------------
// RESTORE TESTS: PATCH /qb/questions/:id/restore -> rpc_qb_update_item_metadata ({ status: 'draft' })
// ----------------------------------------------------------------------------

Deno.test('RT-RESTORE-01 - Admin được phép khôi phục mọi câu hỏi -> 200 OK & status: draft', async () => {
  const mockAuth = createMockAuthDeps({ role: 'admin', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/restore`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; status: string }>(res, 200);
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.status, 'draft');
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
  assertEquals(mockRpc.calls[0].args.p_payload, { status: 'draft' });
});

Deno.test('RT-RESTORE-02 - Giáo viên được phép khôi phục câu hỏi của chính mình -> 200 OK & status: draft', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/restore`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; status: string }>(res, 200);
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.status, 'draft');
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
  assertEquals(mockRpc.calls[0].args.p_payload, { status: 'draft' });
});

Deno.test('RT-RESTORE-03 - Giáo viên khôi phục câu hỏi của người khác -> DB RPC trả FORBIDDEN -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'FORBIDDEN',
      message: 'You are not allowed to modify this item',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/restore`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Bạn không có quyền thực hiện thao tác này trên câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
});

Deno.test('RT-RESTORE-04 - Học sinh (Student) gọi restore -> 403 FORBIDDEN ngay tại BFF', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_STUDENT_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/restore`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Chỉ giáo viên và quản trị viên mới có quyền khôi phục câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-RESTORE-05 - ID câu hỏi không đúng định dạng UUID -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions/invalid-uuid-format/restore', {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_INPUT',
    'ID câu hỏi không đúng định dạng UUID.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-RESTORE-06 - Không tìm thấy câu hỏi (ITEM_NOT_FOUND) -> 404 NOT_FOUND', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'ITEM_NOT_FOUND',
      message: 'Question item not found',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/restore`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    404,
    'NOT_FOUND',
    'Không tìm thấy câu hỏi yêu cầu.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
});

Deno.test('RT-RESTORE-07 - Payload RPC truyền đúng { status: \'draft\' } và không đổi visibility/author', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/restore`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertSuccessResponse(res, 200);
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
  assertEquals(mockRpc.calls[0].args.p_payload, { status: 'draft' });
  assertStrictEquals(mockRpc.calls[0].args.p_item_id, VALID_ITEM_ID);
});

Deno.test('RT-RESTORE-08 - Method không phải PATCH (POST / GET) -> 404 NOT_FOUND', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/restore`, {
    method: 'POST',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 404, 'NOT_FOUND', 'Đường dẫn API không tồn tại.');
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-RESTORE-09 - Idempotent restore (câu hỏi đã draft) -> 200 OK', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/restore`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; status: string }>(res, 200);
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.status, 'draft');
  assertStrictEquals(mockRpc.calls.length, 1);
});

// ============================================================================
// Group I: Publish Question Tests (10 Tests: RT-PUBLISH-01 — RT-PUBLISH-10)
// ============================================================================

Deno.test('RT-PUBLISH-01 - Admin publish câu draft bất kỳ thành công -> 200 OK & status: published', async () => {
  const mockAuth = createMockAuthDeps({ role: 'admin', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/publish`, {
    method: 'PATCH',
    body: { expected_version_id: VALID_VERSION_ID },
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; status: string; message: string }>(
    res,
    200
  );
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.status, 'published');
  assertStrictEquals(data.message, 'Item metadata updated successfully');

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
  assertStrictEquals(mockRpc.calls[0].args.p_actor_role, 'admin');
  assertStrictEquals(mockRpc.calls[0].args.p_item_id, VALID_ITEM_ID);
  assertEquals(mockRpc.calls[0].args.p_payload, { status: 'published', expected_version_id: VALID_VERSION_ID });
});

Deno.test('RT-PUBLISH-02 - Giáo viên publish câu draft của chính mình thành công -> 200 OK & status: published', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/publish`, {
    method: 'PATCH',
    body: { expected_version_id: VALID_VERSION_ID },
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; status: string; message: string }>(
    res,
    200
  );
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.status, 'published');

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
  assertStrictEquals(mockRpc.calls[0].args.p_caller_id, VALID_USER_ID);
  assertStrictEquals(mockRpc.calls[0].args.p_actor_role, 'teacher');
  assertEquals(mockRpc.calls[0].args.p_payload, { status: 'published', expected_version_id: VALID_VERSION_ID });
});

Deno.test('RT-PUBLISH-03 - Giáo viên cố publish câu hỏi của giáo viên khác -> DB RPC trả FORBIDDEN -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'FORBIDDEN',
      message: 'You can only update your own questions',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/publish`, {
    method: 'PATCH',
    body: { expected_version_id: VALID_VERSION_ID },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Bạn không có quyền thực hiện thao tác này trên câu hỏi.'
  );

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
});

Deno.test('RT-PUBLISH-04 - Học sinh (Student) gọi publish -> 403 FORBIDDEN ngay tại BFF Gateway', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_STUDENT_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/publish`, {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Chỉ giáo viên và quản trị viên mới có quyền xuất bản câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-PUBLISH-05 - ID câu hỏi không phải UUID (/qb/questions/bad-id/publish) -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions/invalid-uuid-format/publish', {
    method: 'PATCH',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_INPUT',
    'ID câu hỏi không đúng định dạng UUID.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-PUBLISH-06 - Item không tồn tại (ITEM_NOT_FOUND) -> 404 NOT_FOUND', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher' });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'ITEM_NOT_FOUND',
      message: 'Question item not found',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/publish`, {
    method: 'PATCH',
    body: { expected_version_id: VALID_VERSION_ID },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    404,
    'NOT_FOUND',
    'Không tìm thấy câu hỏi yêu cầu.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
});

Deno.test('RT-PUBLISH-07 - Chuyển đổi từ archived -> published bị chặn (INVALID_STATUS_TRANSITION) -> 409 Conflict', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'INVALID_STATUS_TRANSITION',
      message: 'Invalid status transition',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/publish`, {
    method: 'PATCH',
    body: { expected_version_id: VALID_VERSION_ID },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    409,
    'INVALID_STATUS_TRANSITION',
    'Chuyển đổi trạng thái câu hỏi không hợp lệ.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
});

Deno.test('RT-PUBLISH-08 - Idempotent publish (câu hỏi đã published) -> 200 OK', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/publish`, {
    method: 'PATCH',
    body: { expected_version_id: VALID_VERSION_ID },
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ item_id: string; status: string }>(res, 200);
  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.status, 'published');
  assertStrictEquals(mockRpc.calls.length, 1);
});

Deno.test('RT-PUBLISH-09 - Payload RPC truyền đúng { status: \'published\' } và không đổi visibility/author', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      message: 'Item metadata updated successfully',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/publish`, {
    method: 'PATCH',
    body: { expected_version_id: VALID_VERSION_ID },
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertSuccessResponse(res, 200);
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_update_item_metadata');
  assertEquals(mockRpc.calls[0].args.p_payload, { status: 'published', expected_version_id: VALID_VERSION_ID });
  assertStrictEquals(mockRpc.calls[0].args.p_item_id, VALID_ITEM_ID);
});

Deno.test('RT-PUBLISH-10 - Method không phải PATCH (POST / GET) -> 404 NOT_FOUND', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/publish`, {
    method: 'POST',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(res, 404, 'NOT_FOUND', 'Đường dẫn API không tồn tại.');
  assertStrictEquals(mockRpc.calls.length, 0);
});

// ============================================================================
// Group: Version History V2.1 Tests (10 Tests: RT-VH-01 — RT-VH-10)
// ============================================================================

Deno.test('RT-VH-01 - Author teacher requests version history -> 200 OK & summary fields', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      current_version_id: VALID_VERSION_ID,
      total_versions: 2,
      versions: [
        {
          id: VALID_VERSION_ID,
          version_number: 2,
          created_by: VALID_USER_ID,
          created_at: '2026-09-04T12:00:00Z',
          change_log: 'Cập nhật lựa chọn đáp án',
          forked_from_version_id: null,
          is_current: true,
        },
        {
          id: '00000000-0000-0000-0000-000000000003',
          version_number: 1,
          created_by: VALID_USER_ID,
          created_at: '2026-09-01T10:00:00Z',
          change_log: 'Khởi tạo phiên bản đầu tiên',
          forked_from_version_id: null,
          is_current: false,
        },
      ],
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'GET',
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{
    item_id: string;
    current_version_id: string;
    total_versions: number;
    versions: Array<{
      id: string;
      version_number: number;
      created_by: string;
      created_at: string;
      change_log: string;
      forked_from_version_id: string | null;
      is_current: boolean;
    }>;
  }>(res, 200);

  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.current_version_id, VALID_VERSION_ID);
  assertStrictEquals(data.total_versions, 2);
  assertStrictEquals(data.versions.length, 2);
  assertStrictEquals(data.versions[0].version_number, 2);
  assertStrictEquals(data.versions[0].is_current, true);
  assertStrictEquals(data.versions[1].version_number, 1);
  assertStrictEquals(data.versions[1].is_current, false);

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_list_versions');
  assertStrictEquals(mockRpc.calls[0].args.p_caller_id, VALID_USER_ID);
  assertStrictEquals(mockRpc.calls[0].args.p_actor_role, 'teacher');
  assertStrictEquals(mockRpc.calls[0].args.p_item_id, VALID_ITEM_ID);
});

Deno.test('RT-VH-02 - Admin requests version history -> 200 OK', async () => {
  const mockAuth = createMockAuthDeps({ role: 'admin', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      current_version_id: VALID_VERSION_ID,
      total_versions: 1,
      versions: [
        {
          id: VALID_VERSION_ID,
          version_number: 1,
          created_by: '33333333-3333-3333-3333-333333333333',
          created_at: '2026-09-04T12:00:00Z',
          change_log: 'Admin review version',
          forked_from_version_id: null,
          is_current: true,
        },
      ],
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'GET',
  });
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{
    item_id: string;
    current_version_id: string;
    total_versions: number;
    versions: unknown[];
  }>(res, 200);

  assertStrictEquals(data.item_id, VALID_ITEM_ID);
  assertStrictEquals(data.total_versions, 1);
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_list_versions');
  assertStrictEquals(mockRpc.calls[0].args.p_actor_role, 'admin');
});

Deno.test('RT-VH-03 - Other teacher on public_template item -> DB RPC trả FORBIDDEN -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: '44444444-4444-4444-4444-444444444444' });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'FORBIDDEN',
      message: 'You can only view version history of your own questions',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'GET',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Bạn không có quyền thực hiện thao tác này trên câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_list_versions');
});

Deno.test('RT-VH-04 - Student requests version history -> 403 FORBIDDEN at BFF Gateway', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_STUDENT_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'GET',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Chỉ giáo viên và quản trị viên mới có quyền xem lịch sử phiên bản.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-VH-05 - Invalid item UUID (/qb/questions/bad-uuid/versions) -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient();
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/questions/not-a-valid-uuid/versions', {
    method: 'GET',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_INPUT',
    'ID câu hỏi không đúng định dạng UUID.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('RT-VH-06 - Missing item (ITEM_NOT_FOUND) -> 404 NOT_FOUND', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'ITEM_NOT_FOUND',
      message: 'Question item not found',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'GET',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    404,
    'NOT_FOUND',
    'Không tìm thấy câu hỏi yêu cầu.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_list_versions');
});

Deno.test('RT-VH-07 - Response leak test: response MUST NOT contain answer_key, prompt, options, hints, explanation, metadata', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item_id: VALID_ITEM_ID,
      current_version_id: VALID_VERSION_ID,
      total_versions: 1,
      // RPC mock trả kèm các trường nhạy cảm nhằm test bộ lọc sanitize whitelist
      answer_key: { correct_option_id: 'opt_leak' },
      prompt: 'LEAKED PROMPT CONTENT',
      options: ['Option A', 'Option B'],
      hints: ['Hint 1'],
      explanation: 'Secret explanation',
      metadata: { secret: 'meta' },
      versions: [
        {
          id: VALID_VERSION_ID,
          version_number: 1,
          created_by: VALID_USER_ID,
          created_at: '2026-09-04T12:00:00Z',
          change_log: 'Initial',
          forked_from_version_id: null,
          is_current: true,
          // Trong từng version cũng cố tình nhồi trường nhạy cảm
          answer_key: { correct_option_id: 'opt_leak_2' },
          prompt: 'LEAKED PROMPT IN VERSION',
          options: ['Option C'],
          hints: ['Hint 2'],
          explanation: 'Secret explanation in version',
          metadata: { subsecret: 'data' },
        },
      ],
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'GET',
  });
  const res = await handleQuestionBankRequest(req, deps);

  assertStrictEquals(res.status, 200);
  const json = await res.json();
  const rawString = JSON.stringify(json);

  const forbiddenKeys = [
    'answer_key',
    'prompt',
    'options',
    'hints',
    'explanation',
    'metadata',
    'LEAKED PROMPT CONTENT',
    'opt_leak',
    'Secret explanation',
  ];

  for (const forbidden of forbiddenKeys) {
    if (rawString.includes(forbidden)) {
      throw new Error(`Public response leaked forbidden field or value: "${forbidden}"`);
    }
  }

  // Khẳng định response chỉ có đúng top level whitelist: item_id, current_version_id, total_versions, versions
  const topKeys = Object.keys(json.data).sort();
  assertEquals(topKeys, ['current_version_id', 'item_id', 'total_versions', 'versions'].sort());

  // Khẳng định mỗi version chỉ có đúng 7 trường whitelist
  const versionKeys = Object.keys(json.data.versions[0]).sort();
  assertEquals(
    versionKeys,
    ['id', 'version_number', 'created_by', 'created_at', 'change_log', 'forked_from_version_id', 'is_current'].sort()
  );
});

Deno.test('RT-VH-08 - Author requests old version through existing authoring route -> 200 OK', async () => {
  const OLD_VERSION_ID = '00000000-0000-0000-0000-000000000009';
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      projection: 'AUTHORING_SAFE',
      item: { id: VALID_ITEM_ID, author_id: VALID_USER_ID },
      version: {
        id: OLD_VERSION_ID,
        version_number: 1,
        prompt: 'Nội dung câu hỏi cũ',
        options: [{ id: 'opt_1', text: 'Đáp án 1' }],
      },
      answer_key: { correct_option_id: 'opt_1' },
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(
    `https://example.test/qb/authoring/questions/${VALID_ITEM_ID}?version_id=${OLD_VERSION_ID}`,
    { method: 'GET' }
  );
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{
    projection: string;
    item: Record<string, unknown>;
    version: Record<string, unknown>;
    answer_key: Record<string, unknown>;
  }>(res, 200);

  assertStrictEquals(data.projection, 'AUTHORING_SAFE');
  assertStrictEquals(data.version.id, OLD_VERSION_ID);
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_get_authoring_detail');
  assertStrictEquals(mockRpc.calls[0].args.p_item_id, VALID_ITEM_ID);
  assertStrictEquals(mockRpc.calls[0].args.p_version_id, OLD_VERSION_ID);
});

Deno.test('RT-VH-09 - Other teacher requests authoring detail -> DB RPC returns FORBIDDEN -> 403 FORBIDDEN', async () => {
  const OLD_VERSION_ID = '00000000-0000-0000-0000-000000000009';
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: '55555555-5555-5555-5555-555555555555' });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'FORBIDDEN',
      message: 'You can only view authoring details of your own questions',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(
    `https://example.test/qb/authoring/questions/${VALID_ITEM_ID}?version_id=${OLD_VERSION_ID}`,
    { method: 'GET' }
  );
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Bạn không có quyền thực hiện thao tác này trên câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_get_authoring_detail');
});

Deno.test('RT-VH-10 - Cross-item version binding defense: requesting VERSION_B under ITEM_A -> 404 VERSION_NOT_FOUND with zero leaks', async () => {
  const ITEM_A_ID = '00000000-0000-0000-0000-000000000001';
  const VERSION_B_ID = '00000000-0000-0000-0000-000000000099';

  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'VERSION_NOT_FOUND',
      message: 'Version not found or does not belong to this item',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(
    `https://example.test/qb/authoring/questions/${ITEM_A_ID}?version_id=${VERSION_B_ID}`,
    { method: 'GET' }
  );
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    404,
    'NOT_FOUND',
    'Không tìm thấy phiên bản câu hỏi yêu cầu.',
    ['answer_key', 'prompt', 'options', 'hints', 'explanation', 'metadata']
  );

  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_get_authoring_detail');
  assertStrictEquals(mockRpc.calls[0].args.p_item_id, ITEM_A_ID);
  assertStrictEquals(mockRpc.calls[0].args.p_version_id, VERSION_B_ID);
});

Deno.test('RT-VH-11 - Null caller guard: DB RPC returns UNAUTHORIZED_CALLER -> 401 UNAUTHORIZED', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'UNAUTHORIZED_CALLER',
      message: 'Caller ID is required',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'GET',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    401,
    'UNAUTHORIZED',
    'Yêu cầu xác thực danh tính người gọi.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_list_versions');
});

Deno.test('RT-VH-12 - Null-safe author comparison: when item author_id is null, non-admin teacher -> 403 FORBIDDEN', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'FORBIDDEN',
      message: 'You can only view version history of your own questions',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'GET',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Bạn không có quyền thực hiện thao tác này trên câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_list_versions');
});

Deno.test('RT-VH-13 - NULL p_item_id -> DB RPC returns INVALID_INPUT -> 400 INVALID_INPUT', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: false,
      error_code: 'INVALID_INPUT',
      message: 'Item ID is required',
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/questions/${VALID_ITEM_ID}/versions`, {
    method: 'GET',
  });
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    400,
    'INVALID_INPUT',
    'Dữ liệu đầu vào hoặc cấu trúc đáp án không hợp lệ theo quy chuẩn.'
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_list_versions');
});

// ============================================================================
// QB-RBAC — DEFENSE-IN-DEPTH AUTHORING BOLA / IDOR REGRESSION TESTS
// ============================================================================

Deno.test('QB-RBAC-01 - Teacher B requests Admin private item authoring -> BFF Defense-in-Depth blocks with 403 even if RPC returned 200', async () => {
  const TEACHER_B_ID = '0ad12fe7-5e26-42f3-a977-ea2cc76f0236';
  const ADMIN_ID = 'ff453349-2315-4440-bd6a-87a17c734bfe';
  const ADMIN_ITEM_ID = '2762d1a0-a1b4-461a-8f67-1b739e65f832';
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: TEACHER_B_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      projection: 'AUTHORING_SAFE',
      item: {
        id: ADMIN_ITEM_ID,
        author_id: ADMIN_ID,
        status: 'published',
        visibility: 'private',
      },
      version: {
        id: 'fb128236-7ea3-46e7-9d95-f3b3656c83b1',
        prompt: 'Secret Admin prompt',
        options: [{ id: 'opt_2', text: '5' }],
      },
      answer_key: {
        correct_answers: { correct_option_id: 'opt_2' },
      },
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/authoring/questions/${ADMIN_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Bạn không có quyền xem chi tiết soạn thảo câu hỏi của người khác.',
    ['answer_key', 'correct_option_id', 'Secret Admin prompt', 'opt_2']
  );
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_get_authoring_detail');
});

Deno.test('QB-RBAC-02 - Teacher requests item with missing/null author_id -> BFF fail-closed 403 FORBIDDEN', async () => {
  const TEACHER_B_ID = '0ad12fe7-5e26-42f3-a977-ea2cc76f0236';
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: TEACHER_B_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      projection: 'AUTHORING_SAFE',
      item: { id: VALID_ITEM_ID, author_id: null, visibility: 'private' },
      version: { id: VALID_VERSION_ID, prompt: 'Orphan secret' },
      answer_key: { correct_answers: { correct_option_id: 'opt_1' } },
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/authoring/questions/${VALID_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Bạn không có quyền xem chi tiết soạn thảo câu hỏi của người khác.',
    ['answer_key', 'Orphan secret']
  );
});

Deno.test('QB-RBAC-03 - Teacher B requests own item authoring detail -> 200 OK', async () => {
  const TEACHER_B_ID = '0ad12fe7-5e26-42f3-a977-ea2cc76f0236';
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: TEACHER_B_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      projection: 'AUTHORING_SAFE',
      item: {
        id: VALID_ITEM_ID,
        author_id: TEACHER_B_ID,
        status: 'draft',
        visibility: 'private',
      },
      version: { id: VALID_VERSION_ID, prompt: '2 + 3 = ?' },
      answer_key: { correct_answers: { correct_option_id: 'opt_2' } },
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/authoring/questions/${VALID_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{
    projection: string;
    item: { author_id: string };
    answer_key: { correct_answers: { correct_option_id: string } };
  }>(res, 200);
  assertStrictEquals(data.projection, 'AUTHORING_SAFE');
  assertStrictEquals(data.item.author_id, TEACHER_B_ID);
  assertStrictEquals(data.answer_key.correct_answers.correct_option_id, 'opt_2');
});

Deno.test('QB-RBAC-04 - Admin requests authoring detail of Admin/managed item -> 200 OK', async () => {
  const ADMIN_ID = 'ff453349-2315-4440-bd6a-87a17c734bfe';
  const OTHER_TEACHER_ID = '0ad12fe7-5e26-42f3-a977-ea2cc76f0236';
  const mockAuth = createMockAuthDeps({ role: 'admin', userId: ADMIN_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      projection: 'AUTHORING_SAFE',
      item: {
        id: VALID_ITEM_ID,
        author_id: OTHER_TEACHER_ID,
        status: 'published',
        visibility: 'private',
      },
      version: { id: VALID_VERSION_ID, prompt: 'Admin managed view' },
      answer_key: { correct_answers: { correct_option_id: 'opt_2' } },
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/authoring/questions/${VALID_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{ projection: string; version: { prompt: string } }>(res, 200);
  assertStrictEquals(data.projection, 'AUTHORING_SAFE');
  assertStrictEquals(data.version.prompt, 'Admin managed view');
});

Deno.test('QB-RBAC-05 - Student requests authoring detail -> 403 FORBIDDEN without RPC call', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({ data: { success: true } });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/authoring/questions/${VALID_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  await assertErrorResponse(
    res,
    403,
    'FORBIDDEN',
    'Học sinh không có quyền xem chi tiết soạn thảo câu hỏi.'
  );
  assertStrictEquals(mockRpc.calls.length, 0);
});

Deno.test('QB-RBAC-06 - Teacher B views public_template via safe preview endpoint without leaking answer_key or draft', async () => {
  const TEACHER_B_ID = '0ad12fe7-5e26-42f3-a977-ea2cc76f0236';
  const PUBLIC_ITEM_ID = '11111111-1111-4111-8111-111111111111';
  const PUBLISHED_VER_ID = '22222222-2222-4222-8222-222222222222';
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: TEACHER_B_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      id: PUBLIC_ITEM_ID,
      code: 'QB-111111111111',
      title: 'Public Math Template',
      question_type: 'single_choice',
      version_id: PUBLISHED_VER_ID,
      version_number: 1,
      prompt: '1 + 1 = ?',
      prompt_media: [],
      options: [
        { id: 'opt_1', text: '2' },
        { id: 'opt_2', text: '3' },
      ],
    },
  });
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest(`https://example.test/qb/student/questions/${PUBLIC_ITEM_ID}`);
  const res = await handleQuestionBankRequest(req, deps);

  const data = await assertSuccessResponse<{
    projection: string;
    item: { id: string };
    version: { id: string; prompt: string };
  }>(res, 200);
  assertStrictEquals(data.projection, 'STUDENT_SAFE');
  assertStrictEquals(data.item.id, PUBLIC_ITEM_ID);
  assertStrictEquals(data.version.id, PUBLISHED_VER_ID);
  assertEquals('answer_key' in data, false);
  assertStrictEquals(mockRpc.calls.length, 1);
  assertStrictEquals(mockRpc.calls[0].name, 'rpc_qb_get_student_question');
});

// ----------------------------------------------------------------------------
// Competition Public Template Server-Side Hydration & Create Session Tests
// ----------------------------------------------------------------------------

function createMockCoreRpcClient(config: {
  data?: unknown;
  error?: unknown;
  handler?: (name: 'competition_host_create_session', args: Record<string, unknown>) => MockRpcResult;
} = {}) {
  const calls: Array<{ name: 'competition_host_create_session'; args: Record<string, unknown> }> = [];
  const client: CoreRpcClient = {
    async rpc(name: 'competition_host_create_session', args: Record<string, unknown>): Promise<MockRpcResult> {
      calls.push({ name, args });
      if (config.handler) {
        return config.handler(name, args);
      }
      return {
        data: config.data !== undefined ? config.data : null,
        error: config.error !== undefined ? config.error : null,
      };
    },
  };
  return { client, calls };
}

Deno.test('COMP-SEC-01 - POST /qb/competition/create-session without JWT returns 401 UNAUTHORIZED', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient();
  const mockCore = createMockCoreRpcClient();
  mockAuth.authDeps.coreRpcClient = mockCore.client;
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/competition/create-session', {
    method: 'POST',
    authHeader: '',
    body: { title: 'Test Arena', questions: [] },
  });
  const res = await handleQuestionBankRequest(req, deps);
  assertStrictEquals(res.status, 401);
  assertStrictEquals(mockRpc.calls.length, 0);
  assertStrictEquals(mockCore.calls.length, 0);
});

Deno.test('COMP-SEC-02 - Student role blocked 403 FORBIDDEN on POST /qb/competition/create-session', async () => {
  const mockAuth = createMockAuthDeps({ role: 'student', userId: VALID_STUDENT_ID });
  const mockRpc = createMockRpcClient();
  const mockCore = createMockCoreRpcClient();
  mockAuth.authDeps.coreRpcClient = mockCore.client;
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const req = createTestRequest('https://example.test/qb/competition/create-session', {
    method: 'POST',
    body: {
      title: 'Student Attempt',
      questions: [{ source_type: 'public_template', question_order: 1, item_id: VALID_ITEM_ID, version_id: VALID_VERSION_ID }],
    },
  });
  const res = await handleQuestionBankRequest(req, deps);
  await assertErrorResponse(res, 403, 'FORBIDDEN', 'Chỉ giáo viên hoặc quản trị viên mới có quyền tạo phòng thi Đấu trường.');
  assertStrictEquals(mockRpc.calls.length, 0);
  assertStrictEquals(mockCore.calls.length, 0);
});

Deno.test('COMP-SEC-03 - Rejects private item, V2 draft version, or cross-item version without leaking answer_key', async () => {
  const TEACHER_B_ID = '0ad12fe7-5e26-42f3-a977-ea2cc76f0236';
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: TEACHER_B_ID });
  const mockCore = createMockCoreRpcClient();
  mockAuth.authDeps.coreRpcClient = mockCore.client;

  const mockRpcPrivate = createMockRpcClient({
    data: { success: false, error_code: 'FORBIDDEN', message: 'Only published public_template questions can be imported' },
  });
  const resPrivate = await handleQuestionBankRequest(
    createTestRequest('https://example.test/qb/competition/create-session', {
      method: 'POST',
      body: {
        title: 'Private Test',
        questions: [{ source_type: 'public_template', question_order: 1, item_id: VALID_ITEM_ID, version_id: VALID_VERSION_ID }],
      },
    }),
    createRouterDeps(mockAuth.authDeps, mockRpcPrivate.client)
  );
  await assertErrorResponse(resPrivate, 403, 'FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này trên câu hỏi.', ['answer_key', 'opt_2']);
  assertStrictEquals(mockCore.calls.length, 0);

  const DRAFT_V2_ID = '33333333-3333-4333-8333-333333333333';
  const mockRpcDraft = createMockRpcClient({
    data: {
      success: true,
      item: { id: VALID_ITEM_ID, status: 'published', visibility: 'public_template', published_version_id: VALID_VERSION_ID },
      version: { id: DRAFT_V2_ID, question_bank_item_id: VALID_ITEM_ID, question_type: 'single_choice', prompt: 'Draft secret', options: [{ id: 'opt_1', text: '1' }, { id: 'opt_2', text: '2' }] },
      answer_key: { correct_answers: { correct_option_id: 'opt_2' } },
    },
  });
  const resDraft = await handleQuestionBankRequest(
    createTestRequest('https://example.test/qb/competition/create-session', {
      method: 'POST',
      body: {
        title: 'Draft Injection Attempt',
        questions: [{ source_type: 'public_template', question_order: 1, item_id: VALID_ITEM_ID, version_id: DRAFT_V2_ID }],
      },
    }),
    createRouterDeps(mockAuth.authDeps, mockRpcDraft.client)
  );
  await assertErrorResponse(resDraft, 403, 'FORBIDDEN', 'Phiên bản yêu cầu không khớp phiên bản đã xuất bản chính thức.', ['Draft secret', 'opt_2', 'answer_key']);
  assertStrictEquals(mockCore.calls.length, 0);
});

Deno.test('COMP-SEC-04 - Blocks client injection of host_id, coreUrl, actor_role, and locked prompt/correct_answer fields', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient();
  const mockCore = createMockCoreRpcClient();
  mockAuth.authDeps.coreRpcClient = mockCore.client;
  const deps = createRouterDeps(mockAuth.authDeps, mockRpc.client);

  const resSpoofTop = await handleQuestionBankRequest(
    createTestRequest('https://example.test/qb/competition/create-session', {
      method: 'POST',
      body: {
        title: 'Spoof Core',
        coreUrl: 'https://nddimmxpymipalpxlops.supabase.co',
        questions: [{ source_type: 'public_template', question_order: 1, item_id: VALID_ITEM_ID, version_id: VALID_VERSION_ID }],
      },
    }),
    deps
  );
  assertStrictEquals(resSpoofTop.status, 400);
  assertStrictEquals((await resSpoofTop.json()).error_code, 'INVALID_REQUEST_FIELD');

  const resSpoofQ = await handleQuestionBankRequest(
    createTestRequest('https://example.test/qb/competition/create-session', {
      method: 'POST',
      body: {
        title: 'Spoof Question',
        questions: [{
          source_type: 'public_template',
          question_order: 1,
          item_id: VALID_ITEM_ID,
          version_id: VALID_VERSION_ID,
          correct_answer: { option_id: 'opt_1' },
        }],
      },
    }),
    deps
  );
  assertStrictEquals(resSpoofQ.status, 400);
  assertStrictEquals((await resSpoofQ.json()).error_code, 'INVALID_REQUEST_FIELD');
  assertStrictEquals(mockRpc.calls.length, 0);
  assertStrictEquals(mockCore.calls.length, 0);
});

Deno.test('COMP-FUNC-01 - Two-Project mixed import (inline + public_template single/multi/fill_blank) hydrates on server without leaking answer_key', async () => {
  const TEACHER_B_ID = '0ad12fe7-5e26-42f3-a977-ea2cc76f0236';
  const ITEM_SINGLE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const VER_SINGLE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const ITEM_MULTI = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const VER_MULTI = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const ITEM_FILL = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const VER_FILL = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const SESSION_ID = '99999999-9999-4999-8999-999999999991';

  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: TEACHER_B_ID });
  mockAuth.authDeps.backendConfig = {
    mode: 'two-project',
    coreUrl: 'https://nddimmxpymipalpxlops.supabase.co',
    coreAnonKey: 'core-anon',
    coreServiceKey: 'core-svc-unused-by-competition-rpc',
    qbUrl: 'https://szptvqkoiphrhlionfoh.supabase.co',
    qbServiceKey: 'qb-svc',
  };

  const mockRpc = createMockRpcClient({
    handler: (name, args) => {
      assertStrictEquals(name, 'rpc_qb_get_public_template_for_competition_server');
      if (args.p_item_id === ITEM_SINGLE) {
        return {
          data: {
            success: true,
            item: { id: ITEM_SINGLE, status: 'published', visibility: 'public_template', published_version_id: VER_SINGLE, question_type: 'single_choice' },
            version: {
              id: VER_SINGLE,
              question_bank_item_id: ITEM_SINGLE,
              question_type: 'single_choice',
              prompt: '2 + 3 = ?',
              options: [
                { id: 'opt_1', text: '4' },
                { id: 'opt_2', text: '5' },
                { id: 'opt_3', text: '6' },
                { id: 'opt_4', text: '7' },
              ],
            },
            answer_key: { correct_answers: { correct_option_id: 'opt_2' } },
          },
          error: null,
        };
      }
      if (args.p_item_id === ITEM_MULTI) {
        return {
          data: {
            success: true,
            item: { id: ITEM_MULTI, status: 'published', visibility: 'public', published_version_id: VER_MULTI, question_type: 'multiple_choice' },
            version: {
              id: VER_MULTI,
              question_bank_item_id: ITEM_MULTI,
              question_type: 'multiple_choice',
              prompt: 'Chọn số chẵn?',
              options: [
                { id: 'custom_a', text: '2' },
                { id: 'custom_b', text: '3' },
                { id: 'custom_c', text: '4' },
              ],
            },
            answer_key: { correct_answers: { correct_option_ids: ['custom_a', 'custom_c'] } },
          },
          error: null,
        };
      }
      return {
        data: {
          success: true,
          item: { id: ITEM_FILL, status: 'published', visibility: 'public_template', published_version_id: VER_FILL, question_type: 'fill_blank' },
          version: {
            id: VER_FILL,
            question_bank_item_id: ITEM_FILL,
            question_type: 'fill_blank',
            prompt: 'Thủ đô Việt Nam?',
            options: [],
          },
          answer_key: { correct_answers: { accepted_answers: ['Hà Nội', 'hà nội', 'Hanoi'] } },
        },
        error: null,
      };
    },
  });

  const mockCore = createMockCoreRpcClient({
    data: {
      success: true,
      session_id: SESSION_ID,
      room_code: 'ABC234',
      title: 'Mixed Public Template Session',
      mode: 'individual',
      max_participants: 30,
      question_count: 4,
      reward_enabled: false,
      reward_status: 'not_applicable',
      review_enabled: true,
    },
  });
  mockAuth.authDeps.coreRpcClient = mockCore.client;

  const res = await handleQuestionBankRequest(
    createTestRequest('https://example.test/qb/competition/create-session', {
      method: 'POST',
      body: {
        title: 'Mixed Public Template Session',
        mode: 'individual',
        max_participants: 30,
        review_enabled: true,
        questions: [
          {
            source_type: 'inline',
            question_order: 1,
            question_text: 'Câu tự nhập 1 + 1 = ?',
            question_type: 'single_choice',
            points: 10,
            time_limit_seconds: 25,
            options: [{ id: 'opt_1', text: '2' }, { id: 'opt_2', text: '3' }],
            correct_answer: { option_id: 'opt_1' },
          },
          {
            source_type: 'public_template',
            question_order: 2,
            item_id: ITEM_SINGLE,
            version_id: VER_SINGLE,
            points: 15,
            time_limit_seconds: 40,
          },
          {
            source_type: 'public_template',
            question_order: 3,
            item_id: ITEM_MULTI,
            version_id: VER_MULTI,
            points: 20,
            time_limit_seconds: 45,
          },
          {
            source_type: 'public_template',
            question_order: 4,
            item_id: ITEM_FILL,
            version_id: VER_FILL,
            points: 10,
            time_limit_seconds: 30,
          },
        ],
      },
    }),
    createRouterDeps(mockAuth.authDeps, mockRpc.client)
  );

  const rawText = await res.clone().text();
  const data = await assertSuccessResponse<{ session_id: string; room_code: string; question_count: number }>(res, 201);
  assertStrictEquals(data.session_id, SESSION_ID);
  assertStrictEquals(data.room_code, 'ABC234');
  assertStrictEquals(data.question_count, 4);

  assertStrictEquals(rawText.includes('correct_answer'), false);
  assertStrictEquals(rawText.includes('answer_key'), false);
  assertStrictEquals(rawText.includes('p_questions'), false);
  assertStrictEquals(rawText.includes('opt_2'), false);
  assertStrictEquals(rawText.includes('Hanoi'), false);

  assertStrictEquals(mockRpc.calls.length, 3);
  assertStrictEquals(mockCore.calls.length, 1);

  const sentQuestions = mockCore.calls[0].args.p_questions as Array<Record<string, unknown>>;
  assertStrictEquals(sentQuestions.length, 4);
  assertEquals(sentQuestions[1].correct_answer, { option_id: 'opt_2' });
  assertStrictEquals(sentQuestions[1].points, 15);
  assertStrictEquals(sentQuestions[1].time_limit_seconds, 40);
  assertEquals(sentQuestions[2].correct_answer, { option_ids: ['opt_1', 'opt_3'] });
  assertStrictEquals(sentQuestions[3].question_type, 'short_answer');
  assertEquals(sentQuestions[3].correct_answer, { accepted_answers: ['Hà Nội', 'Hanoi'] });
});

Deno.test('COMP-ATOM-01 - Core failure stops fail-closed without retrying or writing QB clones', async () => {
  const mockAuth = createMockAuthDeps({ role: 'teacher', userId: VALID_USER_ID });
  const mockRpc = createMockRpcClient({
    data: {
      success: true,
      item: { id: VALID_ITEM_ID, status: 'published', visibility: 'public_template', published_version_id: VALID_VERSION_ID },
      version: {
        id: VALID_VERSION_ID,
        question_bank_item_id: VALID_ITEM_ID,
        question_type: 'single_choice',
        prompt: '2 + 3 = ?',
        options: [{ id: 'opt_1', text: '4' }, { id: 'opt_2', text: '5' }],
      },
      answer_key: { correct_answers: { correct_option_id: 'opt_2' } },
    },
  });
  const mockCore = createMockCoreRpcClient({
    error: { message: 'connection reset during response' },
  });
  mockAuth.authDeps.coreRpcClient = mockCore.client;

  const res = await handleQuestionBankRequest(
    createTestRequest('https://example.test/qb/competition/create-session', {
      method: 'POST',
      body: {
        title: 'Core Drop Test',
        questions: [{ source_type: 'public_template', question_order: 1, item_id: VALID_ITEM_ID, version_id: VALID_VERSION_ID }],
      },
    }),
    createRouterDeps(mockAuth.authDeps, mockRpc.client)
  );
  await assertErrorResponse(
    res,
    500,
    'INTERNAL_ERROR',
    'Lỗi kết nối máy chủ khi tạo phòng thi Đấu trường.',
    ['opt_2', 'answer_key']
  );
  assertStrictEquals(mockCore.calls.length, 1);
  assertStrictEquals(mockRpc.calls.every((c) => c.name !== 'rpc_qb_fork_question'), true);
});

