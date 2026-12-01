// supabase/functions/exam-management-api/handler.test.ts
// Unit & Regression tests for handleExamManagementRequest (specifically list-exam-attempts and import-question-bank-items)

import { assertEquals, assert } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { handleExamManagementRequest } from './handler.ts';

const DUMMY_TEACHER_ID = '11111111-1111-4111-8111-111111111111';
const DUMMY_STUDENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DUMMY_CLASS_ID = '22222222-2222-4222-8222-222222222222';
const DUMMY_TEST_ID = '33333333-3333-4333-8333-333333333333';
const DUMMY_VERSION_ID = '44444444-4444-4444-8444-444444444444';
const DUMMY_ITEM_ID = '55555555-5555-4555-8555-555555555555';
const DUMMY_ASSIGNMENT_ID = '66666666-6666-4666-8666-666666666666';
const DUMMY_ATTEMPT_ID = '99999999-9999-4999-8999-999999999999';

function createMockDeps(options: {
  actorRole?: 'teacher' | 'admin';
  callerId?: string;
  qbItems?: any[];
  qbVersions?: any[];
  rpcAnswerKey?: any;
  assignments?: any[];
  attempts?: any[];
  classes?: any[];
}) {
  const callerId = options.callerId || DUMMY_TEACHER_ID;
  const actorRole = options.actorRole || 'teacher';

  const coreClient: any = {
    from(table: string) {
      return {
        select(_cols: string) {
          return {
            eq(col: string, val: any) {
              return {
                maybeSingle() {
                  if (table === 'profiles') {
                    return Promise.resolve({
                      data: { id: val, role: actorRole, full_name: 'Giáo viên Test' },
                      error: null,
                    });
                  }
                  if (table === 'classes') {
                    const found = (options.classes || []).find((c: any) => c[col] === val);
                    return Promise.resolve({ data: found || null, error: null });
                  }
                  return Promise.resolve({ data: null, error: null });
                },
              };
            },
            in(_col: string, _vals: any[]) {
              if (table === 'profiles') {
                return Promise.resolve({
                  data: [{ id: DUMMY_STUDENT_ID, full_name: 'Học sinh A', role: 'student' }],
                  error: null,
                });
              }
              return Promise.resolve({ data: [], error: null });
            },
          };
        },
      };
    },
  };

  const examClient: any = {
    from(table: string) {
      return {
        select(_cols: string) {
          return {
            eq(col: string, val: any) {
              return {
                maybeSingle() {
                  if (table === 'exam_tests') {
                    return Promise.resolve({
                      data: { id: val, author_id: callerId, status: 'draft' },
                      error: null,
                    });
                  }
                  if (table === 'exam_versions') {
                    return Promise.resolve({
                      data: { id: val, exam_id: DUMMY_TEST_ID, version_number: 1, status: 'draft' },
                      error: null,
                    });
                  }
                  return Promise.resolve({ data: null, error: null });
                },
                then(resolve: any) {
                  // For queries that don't call .maybeSingle() but await directly
                  if (table === 'exam_versions') {
                    return resolve({ data: [{ id: DUMMY_VERSION_ID }], error: null });
                  }
                  return resolve({ data: [], error: null });
                },
              };
            },
            in(col: string, _vals: any[]) {
              if (table === 'exam_assignments') {
                return {
                  eq(_eqCol: string, _eqVal: any) {
                    return Promise.resolve({ data: options.assignments || [], error: null });
                  },
                  then(resolve: any) {
                    return resolve({ data: options.assignments || [], error: null });
                  },
                };
              }
              if (table === 'exam_attempts') {
                return {
                  order() {
                    return Promise.resolve({ data: options.attempts || [], error: null });
                  },
                };
              }
              if (table === 'question_bank_items') {
                return Promise.resolve({ data: options.qbItems || [], error: null });
              }
              if (table === 'question_bank_versions') {
                return Promise.resolve({ data: options.qbVersions || [], error: null });
              }
              return Promise.resolve({ data: [], error: null });
            },
          };
        },
      };
    },
    rpc(fnName: string, _args: any) {
      if (fnName === 'rpc_qb_get_answer_key_server_only') {
        return Promise.resolve({
          data: options.rpcAnswerKey || {
            success: true,
            has_answer_key: true,
            answer_key: { correct_answers: ['A'] },
          },
          error: null,
        });
      }
      if (fnName === 'rpc_exam_get_draft_questions_with_answers') {
        return Promise.resolve({
          data: { success: true, questions: [] },
          error: null,
        });
      }
      if (fnName === 'rpc_exam_save_draft_full') {
        return Promise.resolve({
          data: { success: true, version_id: DUMMY_VERSION_ID },
          error: null,
        });
      }
      return Promise.resolve({ data: { success: true }, error: null });
    },
  };

  return {
    mode: 'production' as const,
    authDeps: {
      mode: 'injected' as const,
      callerAuthClient: {
        auth: {
          getUser: () => Promise.resolve({
            data: {
              user: {
                id: callerId,
                email: 'teacher@test.invalid',
              },
            },
            error: null,
          }),
        },
      } as any,
      coreQueryClient: coreClient,
      examQueryClient: examClient,
      mockContext: {
        callerId,
        actorRole,
        email: 'teacher@test.invalid',
      },
    },
    coreClient,
    examClient,
  };
}

Deno.test('1. Regression Test: list-exam-attempts with valid and invalid class_id filtering', async () => {
  const deps = createMockDeps({
    assignments: [
      { id: DUMMY_ASSIGNMENT_ID, class_id: DUMMY_CLASS_ID, exam_version_id: DUMMY_VERSION_ID },
      { id: '77777777-7777-4777-8777-777777777777', class_id: null, exam_version_id: DUMMY_VERSION_ID }, // null class_id
      { id: '88888888-8888-4888-8888-888888888888', class_id: 'invalid-not-uuid', exam_version_id: DUMMY_VERSION_ID }, // non-UUID class_id
    ],
    attempts: [
      {
        id: DUMMY_ATTEMPT_ID,
        assignment_id: DUMMY_ASSIGNMENT_ID,
        exam_version_id: DUMMY_VERSION_ID,
        student_id: DUMMY_STUDENT_ID,
        attempt_number: 1,
        attempt_started_at: '2026-11-30T10:00:00Z',
        submitted_at: '2026-11-30T10:45:00Z',
        status: 'submitted',
        objective_score: 8.0,
        manual_score: null,
        total_score: 8.0,
      },
    ],
    classes: [
      { id: DUMMY_CLASS_ID, name: 'Lớp 10A1', grade_level: 10, teacher_id: DUMMY_TEACHER_ID },
    ],
  });

  const req = new Request(`https://test.supabase.co/exam-management-api/list-exam-attempts?exam_id=${DUMMY_TEST_ID}`, {
    method: 'GET',
    headers: { Authorization: 'Bearer test-token' },
  });

  const res = await handleExamManagementRequest(req, deps);
  const body = await res.json();
  assertEquals(res.status, 200);
  assertEquals(body.success, true);
  assert(Array.isArray(body.data.attempts));
  assertEquals(body.data.attempts.length, 1);
  assertEquals(body.data.attempts[0].class_name, 'Lớp 10A1');
  assertEquals(body.data.attempts[0].student_name, 'Học sinh A');
});

Deno.test('2. Regression Test: import-question-bank-items cleanly maps QuestionBankItemRow & QuestionBankVersionRow', async () => {
  const qbItem = {
    id: DUMMY_ITEM_ID,
    title: 'Câu hỏi toán học 1',
    subject: 'toan',
    grade_level: 10,
    question_type: 'single_choice',
    difficulty: 'medium',
    status: 'published',
    visibility: 'public_template',
    author_id: DUMMY_TEACHER_ID,
    current_version_id: DUMMY_VERSION_ID,
    version_count: 1,
  };

  const qbVersion = {
    id: DUMMY_VERSION_ID,
    question_bank_item_id: DUMMY_ITEM_ID,
    version_number: 1,
    prompt: '2 + 2 bằng mấy?',
    options: [
      { key: 'A', text: '4', id: 'opt_1' },
      { key: 'B', text: '5', id: 'opt_2' },
    ],
  };

  const deps = createMockDeps({
    qbItems: [qbItem],
    qbVersions: [qbVersion],
    rpcAnswerKey: {
      success: true,
      has_answer_key: true,
      answer_key: { correct_answers: ['A'] },
    },
  });

  const req = new Request('https://test.supabase.co/exam-management-api/import-question-bank-items', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer test-token',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      test_id: DUMMY_TEST_ID,
      version_id: DUMMY_VERSION_ID,
      question_bank_item_ids: [DUMMY_ITEM_ID],
    }),
  });

  const res = await handleExamManagementRequest(req, deps);
  const body = await res.json();
  assertEquals(res.status, 200);
  assertEquals(body.success, true);
  assertEquals(body.data.total_imported, 1);
  assertEquals(body.data.imported_questions[0].prompt, '2 + 2 bằng mấy?');
  assertEquals(body.data.imported_questions[0].source_question_bank_item_id, DUMMY_ITEM_ID);
});

Deno.test('3. Regression Test: import-question-bank-items rejects missing item (404 ERR_QB_ITEM_NOT_FOUND)', async () => {
  const deps = createMockDeps({
    qbItems: [], // No items in DB
    qbVersions: [],
  });

  const req = new Request('https://test.supabase.co/exam-management-api/import-question-bank-items', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer test-token',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      test_id: DUMMY_TEST_ID,
      version_id: DUMMY_VERSION_ID,
      question_bank_item_ids: [DUMMY_ITEM_ID],
    }),
  });

  const res = await handleExamManagementRequest(req, deps);
  const body = await res.json();
  assertEquals(res.status, 404);
  assertEquals(body.success, false);
  assertEquals(body.error_code, 'ERR_QB_ITEM_NOT_FOUND');
});
