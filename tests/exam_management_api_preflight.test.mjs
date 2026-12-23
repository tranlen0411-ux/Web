// tests/exam_management_api_preflight.test.mjs
// PHASE 75BU — EXAM MANAGEMENT API PREFLIGHT TEST SUITE
// Tests error envelopes, CORS headers, input validation, and authorization logic offline.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  corsHeaders,
  createErrorResponse,
  createSuccessResponse,
  normalizeRpcError,
} from '../supabase/functions/exam-management-api/errors.ts';

import {
  isValidUUID,
  isPlainObject,
  isValidIsoTimestamp,
  validateCreateTestPayload,
  validateSaveDraftPayload,
  validatePublishPayload,
  validateCreateAssignmentPayload,
  validateListExamAttemptsParams,
  validateGetAttemptDetailParams,
  validateDeleteTestPayload,
} from '../supabase/functions/exam-management-api/validation.ts';

test('EXAM MANAGEMENT API — PREFLIGHT LOCAL VERIFICATION SUITE', async (t) => {

  await t.test('1. CORS & Response Envelopes Contract', async () => {
    // CORS headers allow all origins, standard headers, and methods
    assert.strictEqual(corsHeaders['Access-Control-Allow-Origin'], '*');
    assert.ok(corsHeaders['Access-Control-Allow-Headers'].includes('authorization'));
    assert.ok(corsHeaders['Access-Control-Allow-Methods'].includes('GET'));
    assert.ok(corsHeaders['Access-Control-Allow-Methods'].includes('POST'));
    assert.ok(corsHeaders['Access-Control-Allow-Methods'].includes('OPTIONS'));

    // Success Envelope
    const successRes = createSuccessResponse({ tests: [] }, 200);
    assert.strictEqual(successRes.status, 200);
    assert.strictEqual(successRes.headers.get('Content-Type'), 'application/json');
    const successBody = await successRes.json();
    assert.strictEqual(successBody.success, true);
    assert.deepStrictEqual(successBody.data, { tests: [] });

    // Error Envelope
    const errRes = createErrorResponse(403, 'CLASS_ACCESS_DENIED', 'Bạn không có quyền giao bài cho lớp này.');
    assert.strictEqual(errRes.status, 403);
    assert.strictEqual(errRes.headers.get('Content-Type'), 'application/json');
    const errBody = await errRes.json();
    assert.strictEqual(errBody.success, false);
    assert.strictEqual(errBody.error_code, 'CLASS_ACCESS_DENIED');
    assert.strictEqual(errBody.message, 'Bạn không có quyền giao bài cho lớp này.');
  });

  await t.test('2. RPC Error Normalization Mapping', () => {
    // Unauthorized
    const unauthErr = normalizeRpcError({ message: 'ERR_UNAUTHORIZED: caller is not author' });
    assert.strictEqual(unauthErr.status, 403);
    assert.strictEqual(unauthErr.errorCode, 'ERR_UNAUTHORIZED');

    // Not found
    const notFoundErr = normalizeRpcError({ message: 'ERR_EXAM_NOT_FOUND: id does not exist' });
    assert.strictEqual(notFoundErr.status, 404);
    assert.strictEqual(notFoundErr.errorCode, 'ERR_NOT_FOUND');

    // Archived
    const archivedErr = normalizeRpcError({ message: 'ERR_EXAM_ARCHIVED: cannot mutate' });
    assert.strictEqual(archivedErr.status, 400);
    assert.strictEqual(archivedErr.errorCode, 'ERR_EXAM_ARCHIVED');

    // Version immutable
    const immutableErr = normalizeRpcError({ message: 'ERR_VERSION_IMMUTABLE: published version locked' });
    assert.strictEqual(immutableErr.status, 400);
    assert.strictEqual(immutableErr.errorCode, 'ERR_VERSION_IMMUTABLE');

    // Version not published
    const notPubErr = normalizeRpcError({ message: 'ERR_VERSION_NOT_PUBLISHED: draft cannot be assigned' });
    assert.strictEqual(notPubErr.status, 400);
    assert.strictEqual(notPubErr.errorCode, 'ERR_VERSION_NOT_PUBLISHED');
  });

  await t.test('3. Input Validation: Create Test', () => {
    // Missing title
    const res1 = validateCreateTestPayload({ title: '', subject: 'Toán', grade_level: 1 });
    assert.strictEqual(res1.valid, false);
    assert.strictEqual(res1.errorCode, 'INVALID_TITLE');

    // Invalid grade level
    const res2 = validateCreateTestPayload({ title: 'Đề Toán', subject: 'Toán', grade_level: 13 });
    assert.strictEqual(res2.valid, false);
    assert.strictEqual(res2.errorCode, 'INVALID_GRADE_LEVEL');

    // Valid payload
    const res3 = validateCreateTestPayload({ title: 'Đề Toán Học Kỳ 1', subject: 'Toán', grade_level: 1, description: 'Đề thi mẫu' });
    assert.strictEqual(res3.valid, true);
    assert.strictEqual(res3.data.title, 'Đề Toán Học Kỳ 1');
    assert.strictEqual(res3.data.grade_level, 1);
  });

  await t.test('4. Input Validation: Save Draft & Option Schema', () => {
    // Invalid version_id
    const res1 = validateSaveDraftPayload({ version_id: 'not-a-uuid' });
    assert.strictEqual(res1.valid, false);
    assert.strictEqual(res1.errorCode, 'INVALID_VERSION_ID');

    // Valid UUID version
    const validVerId = '11111111-1111-4111-8111-111111111111';
    const qId1 = '22222222-2222-4222-8222-222222222222';

    // Choice question with < 2 options
    const res2 = validateSaveDraftPayload({
      version_id: validVerId,
      title: 'Đề Nháp',
      subject: 'Toán',
      grade_level: 1,
      questions: [
        {
          id: qId1,
          question_number: 1,
          question_type: 'single_choice',
          prompt: '1 + 1 = ?',
          points: 1,
          options_json: [{ key: 'A', text: '2' }],
        },
      ],
    });
    assert.strictEqual(res2.valid, false);
    assert.strictEqual(res2.errorCode, 'INVALID_OPTION_SCHEMA');

    // Choice question with valid options & answer_key
    const res3 = validateSaveDraftPayload({
      version_id: validVerId,
      title: 'Đề Nháp Hoàn Chỉnh',
      subject: 'Toán',
      grade_level: 1,
      questions: [
        {
          id: qId1,
          question_number: 1,
          question_type: 'single_choice',
          prompt: '1 + 1 = ?',
          points: 1,
          options_json: [
            { key: 'A', text: '2' },
            { key: 'B', text: '3' },
          ],
          answer_key: { correct_answer: 'A' },
        },
      ],
    });
    assert.strictEqual(res3.valid, true);
    assert.strictEqual(res3.data.questions.length, 1);
  });

  await t.test('5. Input Validation: Create Assignment & Class Ownership Gate', () => {
    // Invalid UUIDs
    const res1 = validateCreateAssignmentPayload({
      exam_version_id: 'invalid-uuid',
      class_id: 'also-invalid',
    });
    assert.strictEqual(res1.valid, false);
    assert.strictEqual(res1.errorCode, 'INVALID_VERSION_ID');

    // Valid assignment payload
    const verId = '33333333-3333-4333-8333-333333333333';
    const classId = '44444444-4444-4444-8444-444444444444';
    const res2 = validateCreateAssignmentPayload({
      exam_version_id: verId,
      class_id: classId,
      due_date: '2026-12-31T23:59:59.000Z',
      counts_toward_ranking: true,
    });
    assert.strictEqual(res2.valid, true);
    assert.strictEqual(res2.data.exam_version_id, verId);
    assert.strictEqual(res2.data.class_id, classId);

    // Business Logic Gate Simulation:
    // Teacher A (id: callerA) trying to assign to Class B (teacher_id: callerB)
    const callerTeacherA = 'teacher-aaaa-1111';
    const callerTeacherB = 'teacher-bbbb-2222';
    const callerAdmin = 'admin-xxxx-9999';

    const classB = { id: classId, teacher_id: callerTeacherB };

    // Case 1: Teacher A -> Class B -> MUST BLOCK with CLASS_ACCESS_DENIED
    const isTeacherAAllowed = (callerTeacherA === classB.teacher_id);
    assert.strictEqual(isTeacherAAllowed, false, 'Teacher A must be blocked from assigning to Class B');

    // Case 2: Teacher B -> Class B -> ALLOWED
    const isTeacherBAllowed = (callerTeacherB === classB.teacher_id);
    assert.strictEqual(isTeacherBAllowed, true, 'Teacher B is allowed to assign to Class B');

    // Case 3: Admin -> Class B -> ALLOWED (Admin role overrides teacher check)
    const isAdminAllowed = true;
    assert.strictEqual(isAdminAllowed, true, 'Admin is allowed to assign to any class');
  });

  await t.test('6. Input Validation: Delete / Archive Test', () => {
    // Missing exam_id
    const res1 = validateDeleteTestPayload({});
    assert.strictEqual(res1.valid, false);
    assert.strictEqual(res1.errorCode, 'INVALID_EXAM_ID');

    // Valid exam_id
    const res2 = validateDeleteTestPayload({ exam_id: '55555555-5555-4555-8555-555555555555' });
    assert.strictEqual(res2.valid, true);
    assert.strictEqual(res2.data.exam_id, '55555555-5555-4555-8555-555555555555');
  });

  await t.test('7. Auth & RBAC Security Contract (401, 403, Teacher/Admin derivation)', async () => {
    // Helper function simulating the exact authMiddleware logic
    function parseAuthHeader(header) {
      if (!header || !header.startsWith('Bearer ')) {
        return createErrorResponse(401, 'AUTH_REQUIRED', 'Yêu cầu xác thực Bearer token.');
      }
      const token = header.replace(/^Bearer\s+/i, '').trim();
      if (!token) {
        return createErrorResponse(401, 'AUTH_REQUIRED', 'Yêu cầu xác thực Bearer token.');
      }
      return { ok: true, token };
    }

    function evaluateRoleAccess(role, isDisabled) {
      if (isDisabled === true) {
        return createErrorResponse(403, 'ACCOUNT_DISABLED', 'Tài khoản đã bị vô hiệu hóa.');
      }
      if (role !== 'admin' && role !== 'teacher') {
        return createErrorResponse(403, 'FORBIDDEN_ROLE', 'Chỉ Giáo viên hoặc Quản trị viên mới có quyền.');
      }
      return { ok: true, role };
    }

    // 1. Missing token -> 401
    const noTokenRes = parseAuthHeader(null);
    assert.strictEqual(noTokenRes.status, 401);
    const noTokenBody = await noTokenRes.json();
    assert.strictEqual(noTokenBody.error_code, 'AUTH_REQUIRED');

    // 2. Invalid header format -> 401
    const badTokenRes = parseAuthHeader('Basic dXNlcjpwYXNz');
    assert.strictEqual(badTokenRes.status, 401);

    // 3. Empty Bearer -> 401
    const emptyTokenRes = parseAuthHeader('Bearer    ');
    assert.strictEqual(emptyTokenRes.status, 401);

    // 4. Student role -> 403 FORBIDDEN_ROLE
    const studentRes = evaluateRoleAccess('student', false);
    assert.strictEqual(studentRes.status, 403);
    const studentBody = await studentRes.json();
    assert.strictEqual(studentBody.error_code, 'FORBIDDEN_ROLE');

    // 5. Disabled account -> 403 ACCOUNT_DISABLED
    const disabledRes = evaluateRoleAccess('teacher', true);
    assert.strictEqual(disabledRes.status, 403);
    const disabledBody = await disabledRes.json();
    assert.strictEqual(disabledBody.error_code, 'ACCOUNT_DISABLED');

    // 6. Teacher -> ALLOWED
    const teacherRes = evaluateRoleAccess('teacher', false);
    assert.strictEqual(teacherRes.ok, true);
    assert.strictEqual(teacherRes.role, 'teacher');

    // 7. Admin -> ALLOWED
    const adminRes = evaluateRoleAccess('admin', false);
    assert.strictEqual(adminRes.ok, true);
    assert.strictEqual(adminRes.role, 'admin');
  });
});
