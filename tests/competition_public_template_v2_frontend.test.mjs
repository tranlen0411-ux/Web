// tests/competition_public_template_v2_frontend.test.mjs
// Frontend unit & regression tests for Server-Side Public Template Import for Competition

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  normalizePublicTemplateItemToCompetitionRef,
  hasLockedPublicTemplateQuestions,
  buildCompetitionCreateSessionPayload,
  sanitizeQuestionsForCreation,
} from '../src/utils/competitionQuestionAdapters.js';
import {
  createCompetitionSessionWithBankTemplates,
  setAuthTokenProviderForTesting,
} from '../src/services/questionBankService.js';

const modalSource = fs.readFileSync('src/components/competition/CompetitionQuestionBankModal.jsx', 'utf8');
const hostSource = fs.readFileSync('src/pages/CompetitionHostPage.jsx', 'utf8');
const cloneListSource = fs.readFileSync('src/components/dashboard/question-bank/QuestionBankListTab.jsx', 'utf8');

test('QB-COMP-FE-01: normalizePublicTemplateItemToCompetitionRef uses published_version_id only and strips answer_key', () => {
  const publicItem = {
    id: '11111111-1111-4111-8111-111111111111',
    author_id: 'ff453349-2315-4440-bd6a-87a17c734bfe',
    status: 'published',
    visibility: 'public_template',
    current_version_id: '99999999-9999-4999-8999-999999999999', // Draft V2 must NEVER be used!
    published_version_id: '22222222-2222-4222-8222-222222222222',
    question_type: 'single_choice',
    prompt: '2 + 3 = ?',
    options: [{ id: 'opt_1', text: '4' }, { id: 'opt_2', text: '5' }],
  };

  const refQ = normalizePublicTemplateItemToCompetitionRef(publicItem, 1);
  assert.strictEqual(refQ._isLockedPublicTemplate, true);
  assert.strictEqual(refQ.correct_answer, null);
  assert.deepStrictEqual(refQ._bankRef, {
    source_type: 'public_template',
    item_id: '11111111-1111-4111-8111-111111111111',
    version_id: '22222222-2222-4222-8222-222222222222',
  });

  // Rejects unpublished draft / private / missing published_version_id
  assert.throws(
    () => normalizePublicTemplateItemToCompetitionRef({ ...publicItem, status: 'draft' }, 1),
    /không ở trạng thái đã xuất bản/
  );
  assert.throws(
    () => normalizePublicTemplateItemToCompetitionRef({ ...publicItem, visibility: 'private' }, 1),
    /mẫu công khai/
  );
  assert.throws(
    () => normalizePublicTemplateItemToCompetitionRef({ ...publicItem, published_version_id: null }, 1),
    /published_version_id/
  );
});

test('QB-COMP-FE-02: Mixed payload builder isolates _bankRef without leaking prompt/options/correct_answer and preserves legacy path', () => {
  const inlineQ = {
    question_order: 1,
    question_text: 'Câu tự nhập',
    question_type: 'single_choice',
    points: 10,
    time_limit_seconds: 25,
    options: [{ id: 'opt_1', text: 'A' }, { id: 'opt_2', text: 'B' }],
    correct_answer: { option_id: 'opt_1' },
  };
  const lockedRef = normalizePublicTemplateItemToCompetitionRef({
    id: '11111111-1111-4111-8111-111111111111',
    status: 'published',
    visibility: 'public_template',
    published_version_id: '22222222-2222-4222-8222-222222222222',
    question_type: 'single_choice',
    prompt: '2 + 3 = ?',
    options: [{ id: 'opt_1', text: '4' }, { id: 'opt_2', text: '5' }],
    points: 15,
    time_limit_seconds: 40,
  }, 2);

  assert.strictEqual(hasLockedPublicTemplateQuestions([inlineQ]), false);
  assert.strictEqual(hasLockedPublicTemplateQuestions([inlineQ, lockedRef]), true);

  // Legacy path remains intact for non-locked questions
  const legacySanitized = sanitizeQuestionsForCreation([inlineQ]);
  assert.strictEqual(legacySanitized.length, 1);
  assert.deepStrictEqual(legacySanitized[0].correct_answer, { option_id: 'opt_1' });

  // Passing locked ref into legacy sanitizeQuestionsForCreation fails closed
  assert.throws(() => sanitizeQuestionsForCreation([lockedRef]), /máy chủ BFF/);

  // Mixed BFF payload sends ONLY safe template ref fields for locked templates
  const bffQuestions = buildCompetitionCreateSessionPayload([inlineQ, lockedRef]);
  assert.strictEqual(bffQuestions.length, 2);
  assert.strictEqual(bffQuestions[0].source_type, 'inline');
  assert.deepStrictEqual(bffQuestions[1], {
    source_type: 'public_template',
    question_order: 2,
    item_id: '11111111-1111-4111-8111-111111111111',
    version_id: '22222222-2222-4222-8222-222222222222',
    points: 15,
    time_limit_seconds: 40,
  });
});

test('QB-COMP-FE-03: createCompetitionSessionWithBankTemplates sends single POST with finite timeout and ZERO auto-retry', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;

  setAuthTokenProviderForTesting(async () => 'mock-host-jwt');
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  };

  try {
    const res = await createCompetitionSessionWithBankTemplates({
      title: 'Timeout Test',
      questions: [],
    }, { timeoutMs: 100 });

    assert.strictEqual(fetchCount, 1); // ZERO retry!
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.isTimeoutOrNetworkDrop, true);
    assert.strictEqual(res.error_code, 'REQUEST_TIMEOUT');
    assert.match(res.message, /tránh tạo trùng/);
  } finally {
    globalThis.fetch = originalFetch;
    setAuthTokenProviderForTesting(null);
  }
});

test('QB-COMP-FE-04: UI modal and HostPage lock public_template editing and keep QuestionBankListTab untouched', () => {
  // Modal must check isAdmin || isOwnItem before calling getQuestionAuthoringDetail
  assert.match(modalSource, /normalizePublicTemplateItemToCompetitionRef/);
  assert.match(modalSource, /published_version_id \|\| item\.display_version_id \|\| item\.current_version_id/);
  assert.ok(!modalSource.includes('getQuestionAuthoringDetail(item.id, item.current_version_id)'));

  // HostPage locks _isLockedPublicTemplate editing and routes mixed rooms to BFF
  assert.match(hostSource, /_isLockedPublicTemplate/);
  assert.match(hostSource, /createCompetitionSessionWithBankTemplates/);
  assert.match(hostSource, /Mẫu công khai \(Đã khóa đáp án\)/);

  // Scope boundary: QuestionBankListTab Clone was NOT modified in this phase
  assert.match(cloneListSource, /cloneModalItem\.current_version_id/);
});
