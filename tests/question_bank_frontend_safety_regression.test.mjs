// tests/question_bank_frontend_safety_regression.test.mjs
// Regression tests cho Phase FRONTEND-SAFETY-MINIMAL-FIX:
// 1. Unified answer_key (flat correct_option_id & nested correct_answers.correct_option_id)
// 2. Option removal & answer ID remapping (single_choice & multiple_choice, fail-closed)
// 3. React Rules of Hooks safety & modal invariants (CreateQuestionBankModal & QuestionVersionDetailModal)

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';

import {
  resolveQuestionBankAnswerKey,
  removeOptionAndRemapAnswers,
  toQuestionBankPayload,
  transformQuestionBankToAcademicExercise
} from '../src/utils/questionBankAdapters.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const OPTIONS_4_TO_7 = [
  { id: 'opt_1', text: '4' },
  { id: 'opt_2', text: '5' },
  { id: 'opt_3', text: '6' },
  { id: 'opt_4', text: '7' }
];

test('1. SINGLE_CHOICE (A=4, B=5, C=6, D=7; opt_2): Đồng nhất cả 2 cấu trúc answer_key trên toàn bộ adapter', () => {
  const flatKey = { correct_option_id: 'opt_2' };
  const nestedKey = { correct_answers: { correct_option_id: 'opt_2' } };

  // 1A. resolveQuestionBankAnswerKey
  for (const key of [flatKey, nestedKey]) {
    const res = resolveQuestionBankAnswerKey(key, OPTIONS_4_TO_7, 'single_choice');
    assert.equal(res.isValid, true);
    assert.equal(res.correctOptionId, 'opt_2');
    assert.deepEqual(res.correctOptionIds, ['opt_2']);
    assert.equal(res.warningMessage, null);
  }

  // 1B. toQuestionBankPayload khi truyền trực tiếp answer_key (cả phẳng & lồng)
  for (const key of [flatKey, nestedKey]) {
    const payload = toQuestionBankPayload(
      {
        prompt: '2 + 3 = ?',
        question_type: 'single_choice',
        subject: 'Toán',
        grade_level: 1,
        options: OPTIONS_4_TO_7,
        answer_key: key
      },
      { role: 'teacher' }
    );
    assert.deepEqual(payload.answer_key, { correct_option_id: 'opt_2' });
    assert.deepEqual(payload.options, OPTIONS_4_TO_7);
  }

  // 1C. transformQuestionBankToAcademicExercise (cả phẳng & lồng)
  const item = { id: 'qb-item-1', question_type: 'single_choice', subject: 'Toán', grade_level: 1 };
  const version = { id: 'qb-ver-1', version_number: 1, prompt: '2 + 3 = ?', options: OPTIONS_4_TO_7 };

  for (const key of [flatKey, nestedKey]) {
    const { questions } = transformQuestionBankToAcademicExercise(item, version, key);
    assert.equal(questions.length, 1);
    assert.deepEqual(questions[0].correct_answer_key, {
      correct_answer: '5',
      accepted_answers: ['5'],
      case_sensitive: false
    });
  }
});

test('2. MULTIPLE_CHOICE: Đồng nhất cả 2 cấu trúc answer_key và giữ Fail-Closed', () => {
  const flatMulti = { correct_option_ids: ['opt_2', 'opt_4'] };
  const nestedMulti = { correct_answers: { correct_option_ids: ['opt_2', 'opt_4'] } };

  for (const key of [flatMulti, nestedMulti]) {
    const resolved = resolveQuestionBankAnswerKey(key, OPTIONS_4_TO_7, 'multiple_choice');
    assert.equal(resolved.isValid, true);
    assert.deepEqual(resolved.correctOptionIds, ['opt_2', 'opt_4']);

    const payload = toQuestionBankPayload(
      {
        prompt: 'Chọn các số lẻ:',
        question_type: 'multiple_choice',
        subject: 'Toán',
        grade_level: 1,
        options: OPTIONS_4_TO_7,
        answer_key: key
      },
      { role: 'teacher' }
    );
    assert.deepEqual(payload.answer_key, { correct_option_ids: ['opt_2', 'opt_4'] });

    const { questions } = transformQuestionBankToAcademicExercise(
      { id: 'qb-mc-1', question_type: 'multiple_choice', subject: 'Toán', grade_level: 1 },
      { id: 'qb-ver-mc-1', version_number: 1, prompt: 'Chọn các số lẻ:', options: OPTIONS_4_TO_7 },
      key
    );
    assert.deepEqual(questions[0].correct_answer_key, {
      correct_answer: ['5', '7'],
      accepted_answers: ['5', '7'],
      case_sensitive: false
    });
  }

  // Fail-Closed khi có ID rác (partial invalid)
  const invalidFlat = { correct_option_ids: ['opt_2', 'opt_99'] };
  const invalidNested = { correct_answers: { correct_option_ids: ['opt_2', 'opt_99'] } };
  for (const badKey of [invalidFlat, invalidNested]) {
    const res = resolveQuestionBankAnswerKey(badKey, OPTIONS_4_TO_7, 'multiple_choice');
    assert.equal(res.isValid, false);
    assert.throws(() => {
      transformQuestionBankToAcademicExercise(
        { id: 'qb-mc-bad', question_type: 'multiple_choice' },
        { id: 'qb-ver-bad', prompt: 'Test', options: OPTIONS_4_TO_7 },
        badKey
      );
    }, /Không thể ánh xạ đầy đủ tất cả đáp án đúng/);
  }
});

test('3. REMOVE OPTION (single_choice): Xóa A=4 phải giữ đáp án đúng là 5 (ánh xạ opt_2 -> opt_1)', () => {
  const originalSnapshot = structuredClone(OPTIONS_4_TO_7);

  // Xóa A (index 0) khi B=5 (opt_2) đang là đáp án đúng
  const res = removeOptionAndRemapAnswers(OPTIONS_4_TO_7, 0, 'opt_2', []);

  // Không đột biến mảng gốc
  assert.deepEqual(OPTIONS_4_TO_7, originalSnapshot);

  assert.deepEqual(res.options, [
    { id: 'opt_1', text: '5' },
    { id: 'opt_2', text: '6' },
    { id: 'opt_3', text: '7' }
  ]);
  assert.equal(res.correctOptionId, 'opt_1', 'ID đáp án đúng phải ánh xạ lại thành opt_1');
  assert.equal(res.removedCorrectSingle, false);

  const selectedOption = res.options.find((o) => o.id === res.correctOptionId);
  assert.equal(selectedOption?.text, '5', 'Nội dung đáp án đúng bắt buộc phải giữ nguyên là 5');

  // Lưu phiên bản mới qua toQuestionBankPayload phải ghi đúng đáp án 5
  const compiled = toQuestionBankPayload(
    {
      prompt: '2 + 3 = ?',
      question_type: 'single_choice',
      subject: 'Toán',
      grade_level: 1,
      options: res.options,
      correct_answer: res.correctOptionId
    },
    { role: 'teacher' }
  );
  assert.deepEqual(compiled.answer_key, { correct_option_id: 'opt_1' });
  const savedCorrectOpt = compiled.options.find((o) => o.id === compiled.answer_key.correct_option_id);
  assert.equal(savedCorrectOpt?.text, '5');
});

test('4. REMOVE OPTION (single_choice): Xóa chính đáp án đúng B=5 phải xóa chọn và chặn lưu (Fail-Closed)', () => {
  // Xóa B (index 1, opt_2) đang là đáp án đúng
  const res = removeOptionAndRemapAnswers(OPTIONS_4_TO_7, 1, 'opt_2', []);

  assert.deepEqual(res.options, [
    { id: 'opt_1', text: '4' },
    { id: 'opt_2', text: '6' },
    { id: 'opt_3', text: '7' }
  ]);
  assert.equal(res.correctOptionId, '', 'Tuyệt đối không tự fallback về opt_1');
  assert.equal(res.removedCorrectSingle, true);

  // Chặn lưu khi chưa chọn lại đáp án đúng
  assert.throws(() => {
    toQuestionBankPayload(
      {
        prompt: '2 + 3 = ?',
        question_type: 'single_choice',
        subject: 'Toán',
        grade_level: 1,
        options: res.options,
        correct_answer: res.correctOptionId
      },
      { role: 'teacher' }
    );
  }, /Chưa chọn đáp án đúng/);

  // Kiểm tra thêm trường hợp xóa đáp án cuối (opt_4 = 7) khi đang được chọn
  const resLast = removeOptionAndRemapAnswers(OPTIONS_4_TO_7, 3, 'opt_4', []);
  assert.equal(resLast.correctOptionId, '', 'Xóa đáp án cuối cũng không được fallback về opt_1');
  assert.equal(resLast.removedCorrectSingle, true);
});

test('5. REMOVE OPTION (multiple_choice): Ánh xạ đúng nhiều đáp án và Fail-Closed khi xóa hết', () => {
  // Đáp án đúng là B=5 (opt_2) và D=7 (opt_4)
  // Case 5A: Xóa A=4 (index 0) -> đáp án đúng vẫn là 5 (opt_1) và 7 (opt_3)
  const resA = removeOptionAndRemapAnswers(OPTIONS_4_TO_7, 0, '', ['opt_2', 'opt_4']);
  assert.deepEqual(resA.correctOptionIds, ['opt_1', 'opt_3']);
  assert.equal(resA.removedCorrectMultiple, false);
  assert.deepEqual(
    resA.correctOptionIds.map((id) => resA.options.find((o) => o.id === id)?.text),
    ['5', '7']
  );

  // Case 5B: Xóa B=5 (index 1) khi chọn ['opt_2', 'opt_4'] -> còn lại ['opt_3'] (text '7') và bật cờ cảnh báo
  const resB = removeOptionAndRemapAnswers(OPTIONS_4_TO_7, 1, '', ['opt_2', 'opt_4']);
  assert.deepEqual(resB.correctOptionIds, ['opt_3']);
  assert.equal(resB.removedCorrectMultiple, true);
  assert.equal(resB.options.find((o) => o.id === 'opt_3')?.text, '7');

  // Case 5C: Chỉ chọn B=5 (['opt_2']) và xóa B -> rỗng [] và chặn lưu
  const resEmpty = removeOptionAndRemapAnswers(OPTIONS_4_TO_7, 1, '', ['opt_2']);
  assert.deepEqual(resEmpty.correctOptionIds, []);
  assert.equal(resEmpty.removedCorrectMultiple, true);
  assert.throws(() => {
    toQuestionBankPayload(
      {
        prompt: 'Chọn đáp án đúng:',
        question_type: 'multiple_choice',
        subject: 'Toán',
        grade_level: 1,
        options: resEmpty.options,
        correct_answers: resEmpty.correctOptionIds
      },
      { role: 'teacher' }
    );
  });
});

test('6. REACT RULES OF HOOKS: Không gọi Hook sau câu lệnh early return (mở/đóng modal an toàn)', () => {
  const modalPaths = [
    path.join(ROOT_DIR, 'src/components/dashboard/question-bank/QuestionVersionDetailModal.jsx'),
    path.join(ROOT_DIR, 'src/components/dashboard/question-bank/CreateQuestionBankModal.jsx')
  ];

  const hookCallPattern = /\b(useState|useEffect|useMemo|useCallback|useRef|useContext|useReducer|useLayoutEffect)\s*\(/g;

  for (const filePath of modalPaths) {
    const src = fs.readFileSync(filePath, 'utf8');
    const earlyReturnIdx = src.indexOf("if (!isOpen || typeof document === 'undefined') return null;");
    assert.ok(earlyReturnIdx > 0, `Phải có early return kiểm tra isOpen trong ${path.basename(filePath)}`);

    const afterEarlyReturn = src.slice(earlyReturnIdx);
    const hooksAfterReturn = [...afterEarlyReturn.matchAll(hookCallPattern)].map((m) => m[1]);
    assert.deepEqual(
      hooksAfterReturn,
      [],
      `Vi phạm React Rules of Hooks trong ${path.basename(filePath)}: phát hiện hook sau early return: ${hooksAfterReturn.join(', ')}`
    );
  }
});

test('7. MODAL SAFETY INVARIANTS: Kiểm tra khóa questionType, đồng bộ payload.options và hiển thị Detail Modal', () => {
  const createModalSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/dashboard/question-bank/CreateQuestionBankModal.jsx'),
    'utf8'
  );
  const detailModalSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/dashboard/question-bank/QuestionVersionDetailModal.jsx'),
    'utf8'
  );

  // CreateQuestionBankModal invariants
  assert.ok(createModalSrc.includes('removeOptionAndRemapAnswers('), 'CreateQuestionBankModal phải dùng removeOptionAndRemapAnswers');
  assert.ok(createModalSrc.includes("disabled={mode === 'new_version'}"), 'Phải khóa chọn questionType khi mode === new_version');
  assert.ok(createModalSrc.includes('options: payload.options,'), 'versionPayload phải dùng payload.options đã chuẩn hóa');
  assert.ok(!createModalSrc.includes('updated[index].text = val'), 'Không được mutate trực tiếp phần tử state options');
  assert.ok(!createModalSrc.includes("setCorrectOptionId(updated[0]?.id || 'opt_1')"), 'Không được tự fallback về opt_1 khi xóa lựa chọn');

  // QuestionVersionDetailModal invariants
  assert.ok(
    detailModalSrc.includes("const isTextAnswerType = qType === 'fill_blank' || qType === 'short_answer';"),
    'QuestionVersionDetailModal phải giới hạn khối đáp án text đúng loại câu hỏi'
  );
  assert.ok(
    detailModalSrc.includes('isTextAnswerType && (resolvedAnswer.fillBlankAnswer || resolvedAnswer.shortAnswer)'),
    'Khối Điền khuyết/Trả lời ngắn chỉ được hiển thị với fill_blank / short_answer'
  );
  assert.ok(
    detailModalSrc.includes('!resolvedAnswer.isValid && resolvedAnswer.warningMessage'),
    'QuestionVersionDetailModal phải hiển thị cảnh báo khi ánh xạ đáp án không hợp lệ'
  );
});

test('8. RUNTIME HOOK SEQUENCE: Đóng/mở QuestionVersionDetailModal & CreateQuestionBankModal gọi cùng thứ tự Hook', async () => {
  const runComponentWithHookTracker = async (relPath, exportName, propSequence) => {
    const absPath = path.join(ROOT_DIR, relPath);
    const jsxSrc = fs.readFileSync(absPath, 'utf8');
    const transformed = await transform(jsxSrc, {
      loader: 'jsx',
      format: 'cjs',
      jsx: 'transform'
    });

    const hookSequences = [];
    let currentHooks = [];
    const iconProxy = new Proxy(
      {},
      {
        get: (_target, prop) => function MockIcon() {
          return { type: String(prop), props: {} };
        }
      }
    );

    const mockReact = {
      createElement: (type, props, ...children) => ({ type, props, children }),
      Fragment: Symbol.for('react.fragment'),
      useState: (initial) => {
        currentHooks.push('useState');
        const val = typeof initial === 'function' ? initial() : initial;
        return [val, () => {}];
      },
      useEffect: () => {
        currentHooks.push('useEffect');
      },
      useMemo: (factory) => {
        currentHooks.push('useMemo');
        return factory();
      },
      useRef: (initial) => {
        currentHooks.push('useRef');
        return { current: initial };
      },
      useCallback: (fn) => {
        currentHooks.push('useCallback');
        return fn;
      }
    };

    const mockRequire = (spec) => {
      if (spec === 'react') return { __esModule: true, default: mockReact, ...mockReact };
      if (spec === 'react-dom') return { createPortal: (node) => ({ portal: true, node }) };
      if (spec === 'lucide-react') return iconProxy;
      if (spec.endsWith('questionBankService')) {
        return {
          getQuestionAuthoringDetail: async () => null,
          createQuestion: async () => ({}),
          createQuestionVersion: async () => ({})
        };
      }
      if (spec.endsWith('questionBankAdapters')) {
        return {
          resolveQuestionBankAnswerKey,
          removeOptionAndRemapAnswers,
          toQuestionBankPayload,
          transformQuestionBankToAcademicExercise
        };
      }
      throw new Error(`Unexpected require in runtime hook test: ${spec}`);
    };

    const mod = { exports: {} };
    const prevDocument = globalThis.document;
    globalThis.document = { body: {} };
    try {
      const evaluator = new Function('require', 'module', 'exports', transformed.code);
      evaluator(mockRequire, mod, mod.exports);
      const Component = mod.exports[exportName] || mod.exports.default;
      assert.equal(typeof Component, 'function', `Phải tải được component ${exportName}`);

      for (const props of propSequence) {
        currentHooks = [];
        Component(props);
        hookSequences.push([...currentHooks]);
      }
    } finally {
      if (prevDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = prevDocument;
      }
    }

    return hookSequences;
  };

  // Kiểm chứng QuestionVersionDetailModal: đóng -> mở -> đóng
  const detailSeqs = await runComponentWithHookTracker(
    'src/components/dashboard/question-bank/QuestionVersionDetailModal.jsx',
    'QuestionVersionDetailModal',
    [
      { isOpen: false, onClose: () => {}, item: { id: 'i1', question_type: 'single_choice' }, version: { id: 'v1', options: OPTIONS_4_TO_7 } },
      { isOpen: true, onClose: () => {}, item: { id: 'i1', question_type: 'single_choice' }, version: { id: 'v1', options: OPTIONS_4_TO_7 } },
      { isOpen: false, onClose: () => {}, item: { id: 'i1', question_type: 'single_choice' }, version: { id: 'v1', options: OPTIONS_4_TO_7 } }
    ]
  );
  assert.deepEqual(detailSeqs[0], detailSeqs[1], 'QuestionVersionDetailModal: isOpen=false và isOpen=true phải gọi đúng cùng chuỗi Hook');
  assert.deepEqual(detailSeqs[1], detailSeqs[2], 'QuestionVersionDetailModal: isOpen=true và isOpen=false phải gọi đúng cùng chuỗi Hook');
  assert.ok(detailSeqs[0].includes('useMemo'), 'useMemo phải được gọi ngay cả khi isOpen=false');

  // Kiểm chứng CreateQuestionBankModal: đóng -> mở (new_version) -> đóng
  const createSeqs = await runComponentWithHookTracker(
    'src/components/dashboard/question-bank/CreateQuestionBankModal.jsx',
    'CreateQuestionBankModal',
    [
      { isOpen: false, onClose: () => {}, mode: 'new_version', initialQuestion: { id: 'i1' } },
      { isOpen: true, onClose: () => {}, mode: 'new_version', initialQuestion: { id: 'i1' } },
      { isOpen: false, onClose: () => {}, mode: 'new_version', initialQuestion: { id: 'i1' } }
    ]
  );
  assert.deepEqual(createSeqs[0], createSeqs[1], 'CreateQuestionBankModal: isOpen=false và isOpen=true phải gọi đúng cùng chuỗi Hook');
  assert.deepEqual(createSeqs[1], createSeqs[2], 'CreateQuestionBankModal: isOpen=true và isOpen=false phải gọi đúng cùng chuỗi Hook');
});

test('9. REMOVE OPTION (sau đáp án đúng + chuẩn hóa String(oldId) + bất biến đầu vào)', () => {
  const inputOptions = [
    { id: 'opt_1', text: '4' },
    { id: 'opt_2', text: '5' },
    { id: 'opt_3', text: '6' },
    { id: 'opt_4', text: '7' }
  ];
  const inputMulti = ['opt_1', 'opt_2'];
  const optionsSnap = structuredClone(inputOptions);
  const multiSnap = structuredClone(inputMulti);

  // 9A. Xóa C=6 (index 2, đứng sau đáp án đúng B=5) -> vẫn giữ opt_2 = '5'
  const resAfterC = removeOptionAndRemapAnswers(inputOptions, 2, 'opt_2', inputMulti);
  assert.deepEqual(resAfterC.options, [
    { id: 'opt_1', text: '4' },
    { id: 'opt_2', text: '5' },
    { id: 'opt_3', text: '7' }
  ]);
  assert.equal(resAfterC.correctOptionId, 'opt_2');
  assert.equal(resAfterC.options.find((o) => o.id === resAfterC.correctOptionId)?.text, '5');
  assert.equal(resAfterC.removedCorrectSingle, false);
  assert.deepEqual(resAfterC.correctOptionIds, ['opt_1', 'opt_2']);
  assert.equal(resAfterC.removedCorrectMultiple, false);

  // 9B. Xóa D=7 (index 3, đứng sau đáp án đúng B=5) -> vẫn giữ opt_2 = '5'
  const resAfterD = removeOptionAndRemapAnswers(inputOptions, 3, 'opt_2', inputMulti);
  assert.deepEqual(resAfterD.options, [
    { id: 'opt_1', text: '4' },
    { id: 'opt_2', text: '5' },
    { id: 'opt_3', text: '6' }
  ]);
  assert.equal(resAfterD.correctOptionId, 'opt_2');
  assert.equal(resAfterD.options.find((o) => o.id === resAfterD.correctOptionId)?.text, '5');
  assert.equal(resAfterD.removedCorrectSingle, false);

  // 9C. Khóa ánh xạ chuẩn hóa String(oldId) khi option legacy có id dạng số
  const numericIdOptions = [
    { id: 1, text: '4' },
    { id: 2, text: '5' },
    { id: 3, text: '6' }
  ];
  const numericSnap = structuredClone(numericIdOptions);
  const resNumeric = removeOptionAndRemapAnswers(numericIdOptions, 0, '2', ['2', '3']);
  assert.equal(resNumeric.correctOptionId, 'opt_1');
  assert.equal(resNumeric.options.find((o) => o.id === resNumeric.correctOptionId)?.text, '5');
  assert.deepEqual(resNumeric.correctOptionIds, ['opt_1', 'opt_2']);
  assert.deepEqual(numericIdOptions, numericSnap, 'Không được đột biến danh sách option có ID số');

  // 9D. Không đột biến mảng đầu vào và mảng trả về phải là bản sao độc lập
  assert.deepEqual(inputOptions, optionsSnap, 'Không được đột biến inputOptions');
  assert.deepEqual(inputMulti, multiSnap, 'Không được đột biến inputMulti');
  assert.notEqual(resAfterC.options, inputOptions);
  assert.notEqual(resAfterC.options[0], inputOptions[0]);
  assert.notEqual(resAfterC.correctOptionIds, inputMulti);
});

test('10. REMOVE OPTION (danh sách rỗng, null, undefined, len<=2 & index không hợp lệ — không đột biến đầu vào)', () => {
  const twoOptions = [
    { id: 'opt_1', text: '4' },
    { id: 'opt_2', text: '5' }
  ];
  const fourOptions = [
    { id: 'opt_1', text: '4' },
    { id: 'opt_2', text: '5' },
    { id: 'opt_3', text: '6' },
    { id: 'opt_4', text: '7' }
  ];
  const multiSelection = ['opt_2', 'opt_4'];
  const twoSnap = structuredClone(twoOptions);
  const fourSnap = structuredClone(fourOptions);
  const multiSnap = structuredClone(multiSelection);

  // 10A. Danh sách rỗng / null / undefined
  for (const invalidList of [[], null, undefined]) {
    const res = removeOptionAndRemapAnswers(invalidList, 0, 'opt_2', multiSelection);
    assert.deepEqual(res.options, []);
    assert.equal(res.correctOptionId, 'opt_2');
    assert.deepEqual(res.correctOptionIds, ['opt_2', 'opt_4']);
    assert.notEqual(res.correctOptionIds, multiSelection, 'correctOptionIds trả về phải là bản sao mới');
    assert.equal(res.removedCorrectSingle, false);
    assert.equal(res.removedCorrectMultiple, false);
  }

  // 10B. Danh sách chỉ còn 2 lựa chọn (ngưỡng tối thiểu không cho xóa)
  const resMin = removeOptionAndRemapAnswers(twoOptions, 0, 'opt_2', ['opt_2']);
  assert.deepEqual(resMin.options, twoSnap);
  assert.notEqual(resMin.options, twoOptions);
  assert.notEqual(resMin.options[0], twoOptions[0]);
  assert.equal(resMin.correctOptionId, 'opt_2');
  assert.equal(resMin.removedCorrectSingle, false);

  // 10C. Chỉ mục không hợp lệ (-1, vượt biên, số thực, chuỗi, NaN)
  for (const badIndex of [-1, 4, 99, 1.5, '0', NaN, null, undefined]) {
    const res = removeOptionAndRemapAnswers(fourOptions, badIndex, 'opt_2', multiSelection);
    assert.deepEqual(res.options, fourSnap, `Index không hợp lệ (${String(badIndex)}) phải giữ nguyên options`);
    assert.notEqual(res.options, fourOptions);
    assert.equal(res.correctOptionId, 'opt_2');
    assert.deepEqual(res.correctOptionIds, multiSnap);
    assert.notEqual(res.correctOptionIds, multiSelection);
    assert.equal(res.removedCorrectSingle, false);
    assert.equal(res.removedCorrectMultiple, false);
  }

  // Xác nhận đầu vào gốc hoàn toàn bất biến
  assert.deepEqual(twoOptions, twoSnap);
  assert.deepEqual(fourOptions, fourSnap);
  assert.deepEqual(multiSelection, multiSnap);
});
