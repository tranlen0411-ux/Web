// src/utils/questionBankAdapters.js
// Adapter chuẩn hóa dữ liệu từ các nguồn (Form, Excel/Word, Bài tập học thuật) sang Question Bank Contract V2A

/**
 * Chuẩn hóa chuỗi prompt để phục vụ kiểm tra trùng lặp
 * @param {string} prompt
 * @returns {string}
 */
export const normalizePromptForDuplicateCheck = (prompt) => {
  if (!prompt || typeof prompt !== 'string') return '';
  return prompt
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
};

/**
 * Tạo khóa định danh duy nhất phục vụ so khớp trùng lặp chính xác (Exact Normalized Duplicate Key)
 * Bao gồm: normalized prompt, question_type, subject, grade_level, visibility
 * Tuyệt đối KHÔNG dùng: difficulty, metadata, imported_at, title, answer_key
 * Nếu thiếu bất kỳ trường bắt buộc nào -> trả về null (fail-closed)
 *
 * @param {Object} question
 * @returns {string|null}
 */
export const buildQuestionDuplicateKey = (question) => {
  if (!question || typeof question !== 'object') return null;

  const rawPrompt = question.prompt || (typeof question.version?.prompt === 'string' ? question.version.prompt : '');
  const normalizedPrompt = normalizePromptForDuplicateCheck(rawPrompt);
  if (!normalizedPrompt) return null;

  if (!question.question_type || typeof question.question_type !== 'string') return null;
  const normalizedType = question.question_type.trim().toLowerCase();
  if (!normalizedType) return null;

  if (!question.subject || typeof question.subject !== 'string') return null;
  const normalizedSubject = question.subject.trim().toLowerCase();
  if (!normalizedSubject) return null;

  const rawGrade = question.grade_level;
  if (rawGrade === undefined || rawGrade === null || String(rawGrade).trim() === '') return null;
  const normalizedGrade = Number(rawGrade);
  if (isNaN(normalizedGrade)) return null;

  if (!question.visibility || typeof question.visibility !== 'string') return null;
  const normalizedVisibility = question.visibility.trim().toLowerCase();
  if (!normalizedVisibility) return null;

  return [
    normalizedPrompt,
    normalizedType,
    normalizedSubject,
    normalizedGrade,
    normalizedVisibility
  ].join('||');
};

/**
 * Tạo khóa định danh cho câu hỏi đã lưu lấy từ danh sách (List questions API / rpc_qb_list_questions)
 * API trả về prompt_snippet = left(prompt, 150) thay vì prompt đầy đủ.
 * Yêu cầu bắt buộc: question_type, subject, grade_level, visibility, prompt_snippet
 * Nếu thiếu bất kỳ trường nào -> trả về null (fail-closed)
 *
 * @param {Object} item
 * @returns {string|null}
 */
export const buildExistingListDuplicateKey = (item) => {
  if (!item || typeof item !== 'object') return null;

  const rawSnippet = item.prompt_snippet !== undefined && item.prompt_snippet !== null
    ? String(item.prompt_snippet)
    : (typeof item.version?.prompt_snippet === 'string' ? item.version.prompt_snippet : '');
  const normalizedSnippet = normalizePromptForDuplicateCheck(rawSnippet);
  if (!normalizedSnippet) return null;

  if (!item.question_type || typeof item.question_type !== 'string') return null;
  const normalizedType = item.question_type.trim().toLowerCase();
  if (!normalizedType) return null;

  if (!item.subject || typeof item.subject !== 'string') return null;
  const normalizedSubject = item.subject.trim().toLowerCase();
  if (!normalizedSubject) return null;

  const rawGrade = item.grade_level;
  if (rawGrade === undefined || rawGrade === null || String(rawGrade).trim() === '') return null;
  const normalizedGrade = Number(rawGrade);
  if (isNaN(normalizedGrade)) return null;

  if (!item.visibility || typeof item.visibility !== 'string') return null;
  const normalizedVisibility = item.visibility.trim().toLowerCase();
  if (!normalizedVisibility) return null;

  return [
    normalizedSnippet,
    normalizedType,
    normalizedSubject,
    normalizedGrade,
    normalizedVisibility
  ].join('||');
};

/**
 * Tạo khóa định danh tương thích danh sách cho câu hỏi ứng viên (candidate imported question).
 * Chỉ tạo khóa khi prompt gốc có độ dài <= 150 ký tự (do list API chỉ trả về tối đa 150 ký tự).
 * Nếu raw prompt > 150 ký tự -> trả về null (fail-safe để tránh so khớp sai do cắt chuỗi).
 *
 * @param {Object} question
 * @param {Object} effectiveOverrides
 * @returns {string|null}
 */
export const buildCandidateListDuplicateKey = (question, effectiveOverrides = {}) => {
  if (!question || typeof question !== 'object') return null;

  const rawPrompt = effectiveOverrides.prompt !== undefined
    ? effectiveOverrides.prompt
    : (question.prompt || (typeof question.version?.prompt === 'string' ? question.version.prompt : ''));

  if (!rawPrompt || typeof rawPrompt !== 'string') return null;
  if (rawPrompt.length > 150) return null;

  const normalizedPrompt = normalizePromptForDuplicateCheck(rawPrompt);
  if (!normalizedPrompt) return null;

  const rawType = effectiveOverrides.question_type !== undefined
    ? effectiveOverrides.question_type
    : question.question_type;
  if (!rawType || typeof rawType !== 'string') return null;
  const normalizedType = rawType.trim().toLowerCase();
  if (!normalizedType) return null;

  const rawSubject = effectiveOverrides.subject !== undefined
    ? effectiveOverrides.subject
    : question.subject;
  if (!rawSubject || typeof rawSubject !== 'string') return null;
  const normalizedSubject = rawSubject.trim().toLowerCase();
  if (!normalizedSubject) return null;

  const rawGrade = effectiveOverrides.grade_level !== undefined
    ? effectiveOverrides.grade_level
    : question.grade_level;
  if (rawGrade === undefined || rawGrade === null || String(rawGrade).trim() === '') return null;
  const normalizedGrade = Number(rawGrade);
  if (isNaN(normalizedGrade)) return null;

  const rawVisibility = effectiveOverrides.visibility !== undefined
    ? effectiveOverrides.visibility
    : question.visibility;
  if (!rawVisibility || typeof rawVisibility !== 'string') return null;
  const normalizedVisibility = rawVisibility.trim().toLowerCase();
  if (!normalizedVisibility) return null;

  return [
    normalizedPrompt,
    normalizedType,
    normalizedSubject,
    normalizedGrade,
    normalizedVisibility
  ].join('||');
};

/**
 * Kiểm tra các câu hỏi bị trùng lặp trong cùng một danh sách file tải lên
 * @param {Array} questions
 * @returns {Set<number>} Tập hợp các index bị trùng lặp trong file
 */
export const findDuplicatesInQuestionList = (questions) => {
  const seen = new Map();
  const duplicateIndexes = new Set();

  (questions || []).forEach((q, idx) => {
    const rawPrompt = q?.prompt || (typeof q?.version?.prompt === 'string' ? q.version.prompt : '');
    const norm = normalizePromptForDuplicateCheck(rawPrompt);
    if (!norm) return;
    if (seen.has(norm)) {
      duplicateIndexes.add(idx);
    } else {
      seen.set(norm, idx);
    }
  });

  return duplicateIndexes;
};

/**
 * Tìm tập hợp index của các candidate questions đã tồn tại trong Question Bank
 * So khớp dựa trên list contract (prompt_snippet <= 150 ký tự)
 *
 * @param {Array<Object>} candidateQuestions Danh sách câu hỏi ứng viên từ file import
 * @param {Array<Object>} existingQuestions Danh sách câu hỏi đã lưu lấy từ BFF listQuestions
 * @param {Object} batchDefaults { subject, grade_level, visibility }
 * @param {string} role 'teacher' | 'admin'
 * @returns {Set<number>} Set các index của candidateQuestions bị trùng với existing bank
 */
export const findExistingQuestionDuplicateIndices = (
  candidateQuestions = [],
  existingQuestions = [],
  batchDefaults = {},
  role = 'teacher'
) => {
  const existingKeySet = new Set();

  (existingQuestions || []).forEach((eq) => {
    const key = buildExistingListDuplicateKey(eq);
    if (key) {
      existingKeySet.add(key);
    }
  });

  const duplicateIndices = new Set();

  (candidateQuestions || []).forEach((q, idx) => {
    const effectiveSubject = q?.subject || batchDefaults?.subject || '';
    const effectiveGrade = q?.grade_level !== undefined && q?.grade_level !== null && String(q?.grade_level).trim() !== ''
      ? q.grade_level
      : (batchDefaults?.grade_level !== undefined && batchDefaults?.grade_level !== null ? batchDefaults.grade_level : batchDefaults?.grade);
    const effectiveVisibility = role === 'admin'
      ? (batchDefaults?.visibility || 'private')
      : 'private';
    const effectiveType = q?.question_type;
    const effectivePrompt = q?.prompt || (typeof q?.version?.prompt === 'string' ? q.version.prompt : '');

    const effectiveQ = {
      ...q,
      prompt: effectivePrompt,
      question_type: effectiveType,
      subject: effectiveSubject,
      grade_level: effectiveGrade,
      visibility: effectiveVisibility
    };

    const candidateKey = buildCandidateListDuplicateKey(effectiveQ);
    if (candidateKey && existingKeySet.has(candidateKey)) {
      duplicateIndices.add(idx);
    }
  });

  return duplicateIndices;
};

/**
 * Chuyển đổi danh sách options dạng chuỗi hoặc object sang cấu trúc stable IDs
 * @param {Array<string|Object>} rawOptions
 * @returns {Array<{ id: string, text: string }>}
 */
export const normalizeOptionsToStableIds = (rawOptions) => {
  if (!Array.isArray(rawOptions)) return [];

  return rawOptions.map((opt, idx) => {
    const stableId = `opt_${idx + 1}`;
    if (typeof opt === 'string') {
      return { id: stableId, text: opt.trim() };
    }
    if (opt && typeof opt === 'object') {
      return {
        id: opt.id && typeof opt.id === 'string' && opt.id.trim() !== '' ? opt.id.trim() : stableId,
        text: typeof opt.text === 'string' ? opt.text.trim() : String(opt.text || '').trim()
      };
    }
    return { id: stableId, text: String(opt || '').trim() };
  });
};

/**
 * Tạo answer_key chuẩn cho dạng single_choice
 * @param {Array<{ id: string, text: string }>} options
 * @param {string|number} rawCorrectAnswer
 * @returns {{ correct_option_id: string }}
 */
export const buildSingleChoiceAnswerKey = (options, rawCorrectAnswer) => {
  if (!Array.isArray(options) || options.length === 0) {
    throw new Error('Dạng trắc nghiệm một đáp án yêu cầu danh sách các lựa chọn.');
  }

  if (rawCorrectAnswer === undefined || rawCorrectAnswer === null || String(rawCorrectAnswer).trim() === '') {
    throw new Error('Chưa chọn đáp án đúng cho câu hỏi trắc nghiệm một đáp án.');
  }

  const rawStr = String(rawCorrectAnswer).trim();

  // 1. Kiểm tra nếu rawStr khớp trực tiếp với option ID
  const directMatch = options.find((o) => o.id === rawStr);
  if (directMatch) {
    return { correct_option_id: directMatch.id };
  }

  // 2. Kiểm tra nếu rawStr khớp với text của option
  const textMatch = options.find(
    (o) => o.text.toLowerCase() === rawStr.toLowerCase()
  );
  if (textMatch) {
    return { correct_option_id: textMatch.id };
  }

  // 3. Kiểm tra nếu rawStr là chữ cái A, B, C, D... hoặc chỉ số 1, 2, 3, 4
  const letterMatch = rawStr.toUpperCase().match(/^([A-Z])$/);
  if (letterMatch) {
    const letterIdx = letterMatch[1].charCodeAt(0) - 65; // A -> 0, B -> 1
    if (letterIdx >= 0 && letterIdx < options.length) {
      return { correct_option_id: options[letterIdx].id };
    }
  }

  const numIdx = parseInt(rawStr, 10);
  if (!isNaN(numIdx) && numIdx >= 1 && numIdx <= options.length) {
    return { correct_option_id: options[numIdx - 1].id };
  }

  throw new Error(`Không thể xác định đáp án đúng "${rawStr}" trong các lựa chọn có sẵn.`);
};

/**
 * Trích xuất và đối chiếu đáp án đúng từ answerKey của Question Bank (Authoring & Detail)
 * Hỗ trợ cả canonical schema và các định dạng legacy/tương thích.
 * Tuân thủ nguyên tắc FAIL-CLOSED: nếu không xác định được đáp án hoặc không khớp options,
 * trả về isValid: false và correctOptionId: null (tuyệt đối không tự động fallback về opt_1).
 *
 * @param {Object|null|undefined} answerKey Đối tượng answer_key từ API getQuestionAuthoringDetail
 * @param {Array<{ id: string, text: string }>} options Danh sách lựa chọn
 * @param {string} questionType Dạng câu hỏi ('single_choice', 'multiple_choice', 'fill_blank', 'short_answer', 'essay')
 * @returns {{
 *   isValid: boolean,
 *   correctOptionId: string | null,
 *   correctOptionIds: string[],
 *   fillBlankAnswer: string,
 *   shortAnswer: string,
 *   warningMessage: string | null
 * }}
 */
export const resolveQuestionBankAnswerKey = (answerKey, options = [], questionType = 'single_choice') => {
  const normOptions = Array.isArray(options)
    ? options.map((opt, idx) => ({
        id: (opt && typeof opt === 'object' && opt.id) ? String(opt.id) : `opt_${idx + 1}`,
        text: (opt && typeof opt === 'object' && typeof opt.text === 'string') ? opt.text.trim() : (typeof opt === 'string' ? opt.trim() : '')
      }))
    : [];

  const qType = questionType || 'single_choice';

  if (qType === 'essay') {
    return {
      isValid: true,
      correctOptionId: null,
      correctOptionIds: [],
      fillBlankAnswer: '',
      shortAnswer: '',
      warningMessage: null
    };
  }

  const ca = answerKey?.correct_answers;

  if (qType === 'single_choice') {
    let candidate = null;

    if (ca && typeof ca === 'object' && !Array.isArray(ca)) {
      candidate = ca.correct_option_id ?? ca.correct_answer ?? ca.option_id ?? (Array.isArray(ca.accepted_answers) ? ca.accepted_answers[0] : null);
    } else if (Array.isArray(ca) && ca.length > 0) {
      candidate = ca[0];
    } else if (typeof ca === 'string') {
      candidate = ca;
    }

    if (candidate === null || candidate === undefined || candidate === '') {
      if (answerKey && typeof answerKey === 'object') {
        candidate = answerKey.correct_option_id ?? answerKey.correct_answer ?? answerKey.option_id ?? null;
      }
    }

    if (candidate === null || candidate === undefined || String(candidate).trim() === '') {
      return {
        isValid: false,
        correctOptionId: null,
        correctOptionIds: [],
        fillBlankAnswer: '',
        shortAnswer: '',
        warningMessage: 'Không tìm thấy thông tin đáp án đúng từ phiên bản trước. Vui lòng chọn đáp án đúng.'
      };
    }

    const rawStr = String(candidate).trim();

    // 1. Khớp theo option ID
    const directMatch = normOptions.find((o) => o.id === rawStr);
    if (directMatch) {
      return {
        isValid: true,
        correctOptionId: directMatch.id,
        correctOptionIds: [directMatch.id],
        fillBlankAnswer: '',
        shortAnswer: '',
        warningMessage: null
      };
    }

    // 2. Khớp theo text của option (nếu có nội dung)
    if (rawStr !== '') {
      const textMatch = normOptions.find(
        (o) => o.text && o.text.toLowerCase() === rawStr.toLowerCase()
      );
      if (textMatch) {
        return {
          isValid: true,
          correctOptionId: textMatch.id,
          correctOptionIds: [textMatch.id],
          fillBlankAnswer: '',
          shortAnswer: '',
          warningMessage: null
        };
      }
    }

    // 3. Khớp theo ký tự A, B, C, D...
    const letterMatch = rawStr.toUpperCase().match(/^([A-Z])$/);
    if (letterMatch) {
      const letterIdx = letterMatch[1].charCodeAt(0) - 65;
      if (letterIdx >= 0 && letterIdx < normOptions.length) {
        const matched = normOptions[letterIdx];
        return {
          isValid: true,
          correctOptionId: matched.id,
          correctOptionIds: [matched.id],
          fillBlankAnswer: '',
          shortAnswer: '',
          warningMessage: null
        };
      }
    }

    // 4. Khớp theo số thứ tự 1-based nếu đúng tầm
    const numIdx = parseInt(rawStr, 10);
    if (!isNaN(numIdx) && numIdx >= 1 && numIdx <= normOptions.length && String(numIdx) === rawStr) {
      const matched = normOptions[numIdx - 1];
      return {
        isValid: true,
        correctOptionId: matched.id,
        correctOptionIds: [matched.id],
        fillBlankAnswer: '',
        shortAnswer: '',
        warningMessage: null
      };
    }

    // Không khớp bất kỳ lựa chọn nào
    return {
      isValid: false,
      correctOptionId: null,
      correctOptionIds: [],
      fillBlankAnswer: '',
      shortAnswer: '',
      warningMessage: `Đáp án đúng đã lưu ("${rawStr}") không khớp với bất kỳ lựa chọn nào trong danh sách. Vui lòng chọn lại đáp án đúng.`
    };
  }

  if (qType === 'multiple_choice') {
    let candidates = [];

    if (ca && typeof ca === 'object' && !Array.isArray(ca)) {
      if (Array.isArray(ca.correct_option_ids)) {
        candidates = ca.correct_option_ids;
      } else if (Array.isArray(ca.option_ids)) {
        candidates = ca.option_ids;
      } else if (Array.isArray(ca.accepted_answers)) {
        candidates = ca.accepted_answers;
      } else if (ca.correct_option_id) {
        candidates = [ca.correct_option_id];
      } else if (ca.option_id) {
        candidates = [ca.option_id];
      }
    } else if (Array.isArray(ca)) {
      candidates = ca;
    } else if (typeof ca === 'string' && ca.trim() !== '') {
      candidates = ca.split(/[,;|]/).map((s) => s.trim()).filter(Boolean);
    }

    if (candidates.length === 0 && answerKey && typeof answerKey === 'object') {
      if (Array.isArray(answerKey.correct_option_ids)) {
        candidates = answerKey.correct_option_ids;
      } else if (answerKey.correct_option_id) {
        candidates = [answerKey.correct_option_id];
      }
    }

    if (candidates.length === 0) {
      return {
        isValid: false,
        correctOptionId: null,
        correctOptionIds: [],
        fillBlankAnswer: '',
        shortAnswer: '',
        warningMessage: 'Không tìm thấy danh sách đáp án đúng từ phiên bản trước. Vui lòng đánh dấu các đáp án đúng.'
      };
    }

    const matchedIds = [];
    let hasUnmatched = false;

    for (const cand of candidates) {
      const str = String(cand).trim();
      if (!str) continue;

      let found = normOptions.find((o) => o.id === str);
      if (!found && str !== '') {
        found = normOptions.find((o) => o.text && o.text.toLowerCase() === str.toLowerCase());
      }
      if (!found) {
        const lm = str.toUpperCase().match(/^([A-Z])$/);
        if (lm) {
          const lIdx = lm[1].charCodeAt(0) - 65;
          if (lIdx >= 0 && lIdx < normOptions.length) {
            found = normOptions[lIdx];
          }
        }
      }
      if (!found) {
        const nIdx = parseInt(str, 10);
        if (!isNaN(nIdx) && nIdx >= 1 && nIdx <= normOptions.length && String(nIdx) === str) {
          found = normOptions[nIdx - 1];
        }
      }

      if (found) {
        if (!matchedIds.includes(found.id)) {
          matchedIds.push(found.id);
        }
      } else {
        hasUnmatched = true;
      }
    }

    if (matchedIds.length === 0 || hasUnmatched) {
      return {
        isValid: false,
        correctOptionId: matchedIds[0] || null,
        correctOptionIds: matchedIds,
        fillBlankAnswer: '',
        shortAnswer: '',
        warningMessage: hasUnmatched
          ? 'Một số đáp án đúng đã lưu không còn tồn tại trong danh sách lựa chọn. Vui lòng kiểm tra lại.'
          : 'Không thể xác định đáp án đúng hợp lệ. Vui lòng đánh dấu lại đáp án đúng.'
      };
    }

    return {
      isValid: true,
      correctOptionId: matchedIds[0],
      correctOptionIds: matchedIds,
      fillBlankAnswer: '',
      shortAnswer: '',
      warningMessage: null
    };
  }

  if (qType === 'fill_blank') {
    let text = '';
    if (Array.isArray(ca)) {
      text = ca.map((s) => String(s).trim()).filter(Boolean).join('; ');
    } else if (ca && typeof ca === 'object') {
      if (Array.isArray(ca.accepted_answers)) {
        text = ca.accepted_answers.map((s) => String(s).trim()).filter(Boolean).join('; ');
      } else if (typeof ca.correct_answer === 'string') {
        text = ca.correct_answer.trim();
      }
    } else if (typeof ca === 'string') {
      text = ca.trim();
    }

    if (!text && answerKey && typeof answerKey === 'object') {
      if (typeof answerKey.correct_answer === 'string') {
        text = answerKey.correct_answer.trim();
      } else if (Array.isArray(answerKey.accepted_answers)) {
        text = answerKey.accepted_answers.map((s) => String(s).trim()).filter(Boolean).join('; ');
      }
    }

    return {
      isValid: Boolean(text),
      correctOptionId: null,
      correctOptionIds: [],
      fillBlankAnswer: text,
      shortAnswer: '',
      warningMessage: text ? null : 'Chưa có đáp án đúng cho câu điền khuyết. Vui lòng nhập đáp án.'
    };
  }

  if (qType === 'short_answer') {
    let text = '';
    if (Array.isArray(ca)) {
      text = ca.map((s) => String(s).trim()).filter(Boolean).join('; ');
    } else if (ca && typeof ca === 'object') {
      if (Array.isArray(ca.accepted_answers)) {
        text = ca.accepted_answers.map((s) => String(s).trim()).filter(Boolean).join('; ');
      } else if (typeof ca.correct_answer === 'string') {
        text = ca.correct_answer.trim();
      }
    } else if (typeof ca === 'string') {
      text = ca.trim();
    }

    if (!text && answerKey && typeof answerKey === 'object') {
      if (typeof answerKey.correct_answer === 'string') {
        text = answerKey.correct_answer.trim();
      } else if (Array.isArray(answerKey.accepted_answers)) {
        text = answerKey.accepted_answers.map((s) => String(s).trim()).filter(Boolean).join('; ');
      }
    }

    return {
      isValid: Boolean(text),
      correctOptionId: null,
      correctOptionIds: [],
      fillBlankAnswer: '',
      shortAnswer: text,
      warningMessage: text ? null : 'Chưa có đáp án đúng cho câu trả lời ngắn. Vui lòng nhập đáp án.'
    };
  }

  return {
    isValid: true,
    correctOptionId: null,
    correctOptionIds: [],
    fillBlankAnswer: '',
    shortAnswer: '',
    warningMessage: null
  };
};

/**
 * Tạo answer_key chuẩn cho dạng multiple_choice (FAIL-CLOSED)
 * @param {Array<{ id: string, text: string }>} options
 * @param {Array<string>|string} rawCorrectAnswers
 * @returns {{ correct_option_ids: string[] }}
 */
export const buildMultipleChoiceAnswerKey = (options, rawCorrectAnswers) => {
  if (!Array.isArray(options) || options.length === 0) {
    throw new Error('Dạng trắc nghiệm nhiều đáp án yêu cầu danh sách các lựa chọn.');
  }

  let answersArr = [];
  if (Array.isArray(rawCorrectAnswers)) {
    answersArr = rawCorrectAnswers.map((s) => String(s).trim()).filter(Boolean);
  } else if (typeof rawCorrectAnswers === 'string') {
    answersArr = rawCorrectAnswers.split(/[,;|]/).map((s) => s.trim()).filter(Boolean);
  }

  if (answersArr.length === 0) {
    throw new Error('Dạng trắc nghiệm nhiều đáp án yêu cầu chọn ít nhất 1 đáp án đúng.');
  }

  const correctIds = [];
  for (const ans of answersArr) {
    const ansStr = String(ans).trim();
    let matchedId = null;

    // 1. Direct ID match
    const directMatch = options.find((o) => o.id === ansStr);
    if (directMatch) {
      matchedId = directMatch.id;
    } else {
      // 2. Text match
      const textMatch = options.find((o) => o.text.toLowerCase() === ansStr.toLowerCase());
      if (textMatch) {
        matchedId = textMatch.id;
      } else {
        // 3. Letter match A, B, C...
        const letterMatch = ansStr.toUpperCase().match(/^([A-Z])$/);
        if (letterMatch) {
          const idx = letterMatch[1].charCodeAt(0) - 65;
          if (idx >= 0 && idx < options.length) {
            matchedId = options[idx].id;
          }
        }
      }
    }

    if (!matchedId) {
      throw new Error(`Không thể ánh xạ đáp án đúng "${ansStr}" sang lựa chọn hợp lệ nào trong danh sách.`);
    }

    if (!correctIds.includes(matchedId)) {
      correctIds.push(matchedId);
    }
  }

  if (correctIds.length === 0) {
    throw new Error('Không thể ánh xạ danh sách đáp án đúng sang mã lựa chọn.');
  }

  return { correct_option_ids: correctIds };
};

/**
 * Xóa một lựa chọn theo chỉ mục, đánh lại ID tuần tự (opt_1..opt_n) và ánh xạ lại ID đáp án đúng.
 * Nguyên tắc Fail-Closed: nếu xóa chính đáp án đúng thì xóa chọn (rỗng), KHÔNG tự động rơi về opt_1.
 *
 * @param {Array<{ id?: string, text?: string }>} options
 * @param {number} indexToRemove
 * @param {string} [correctOptionId='']
 * @param {Array<string>} [correctOptionIds=[]]
 * @returns {{
 *   options: Array<{ id: string, text: string }>,
 *   correctOptionId: string,
 *   correctOptionIds: Array<string>,
 *   removedCorrectSingle: boolean,
 *   removedCorrectMultiple: boolean
 * }}
 */
export const removeOptionAndRemapAnswers = (
  options = [],
  indexToRemove,
  correctOptionId = '',
  correctOptionIds = []
) => {
  const safeOptions = Array.isArray(options) ? options : [];
  const safeMultiple = Array.isArray(correctOptionIds) ? correctOptionIds : [];

  if (
    safeOptions.length <= 2 ||
    !Number.isInteger(indexToRemove) ||
    indexToRemove < 0 ||
    indexToRemove >= safeOptions.length
  ) {
    return {
      options: safeOptions.map((opt, idx) => ({
        id: opt?.id || `opt_${idx + 1}`,
        text: typeof opt?.text === 'string' ? opt.text : (typeof opt === 'string' ? opt : '')
      })),
      correctOptionId: correctOptionId || '',
      correctOptionIds: [...safeMultiple],
      removedCorrectSingle: false,
      removedCorrectMultiple: false
    };
  }

  const removedOldId = safeOptions[indexToRemove]?.id || `opt_${indexToRemove + 1}`;
  const idMap = new Map();
  const updatedOptions = [];

  for (let i = 0; i < safeOptions.length; i += 1) {
    if (i === indexToRemove) continue;
    const opt = safeOptions[i];
    const oldId = opt?.id || `opt_${i + 1}`;
    const newId = `opt_${updatedOptions.length + 1}`;
    idMap.set(String(oldId), newId);
    updatedOptions.push({
      id: newId,
      text: typeof opt?.text === 'string' ? opt.text : (typeof opt === 'string' ? opt : '')
    });
  }

  const removedCorrectSingle = Boolean(correctOptionId && String(correctOptionId) === String(removedOldId));
  const nextCorrectOptionId = correctOptionId ? (idMap.get(String(correctOptionId)) || '') : '';

  const removedCorrectMultiple = safeMultiple.some((id) => String(id) === String(removedOldId));
  const nextCorrectOptionIds = [];
  for (const id of safeMultiple) {
    const mapped = idMap.get(String(id));
    if (mapped && !nextCorrectOptionIds.includes(mapped)) {
      nextCorrectOptionIds.push(mapped);
    }
  }

  return {
    options: updatedOptions,
    correctOptionId: nextCorrectOptionId,
    correctOptionIds: nextCorrectOptionIds,
    removedCorrectSingle,
    removedCorrectMultiple
  };
};

/**
 * Chuyển đổi dữ liệu câu hỏi bất kỳ sang Question Bank Payload hợp lệ
 * @param {Object} input
 * @param {Object} contextOptions { role: 'teacher'|'admin', defaultSubject, defaultGrade, defaultDifficulty, defaultVisibility, metadata }
 * @returns {Object} Compliant Question Bank create payload
 */
export const toQuestionBankPayload = (input = {}, contextOptions = {}) => {
  if (!input || typeof input !== 'object') {
    throw new Error('Dữ liệu câu hỏi đầu vào không hợp lệ.');
  }

  const rawPrompt = String(input.prompt || input.content || input.title || '').trim();
  if (!rawPrompt) {
    throw new Error('Nội dung câu hỏi (prompt) không được để trống.');
  }

  // 1. Tiêu đề (Title)
  let title = String(input.title || '').trim();
  if (!title) {
    title = rawPrompt.length > 80 ? rawPrompt.slice(0, 77) + '...' : rawPrompt;
  }

  // 2. Dạng câu hỏi (Question Type)
  let qType = String(input.question_type || input.type || 'single_choice').toLowerCase().trim();
  if (qType === 'multiple_choice' && input.is_single_choice === true) {
    qType = 'single_choice';
  }
  // Map legacy type names
  if (qType === 'choice' || qType === 'trac_nghiem') qType = 'single_choice';
  if (qType === 'dien_khuyet') qType = 'fill_blank';
  if (qType === 'tu_luan') qType = 'essay';
  if (qType === 'tra_loi_ngan') qType = 'short_answer';

  const validTypes = [
    'single_choice',
    'multiple_choice',
    'fill_blank',
    'short_answer',
    'essay',
    'image_upload',
    'file_upload'
  ];

  if (!validTypes.includes(qType)) {
    throw new Error(`Dạng câu hỏi "${qType}" không được hỗ trợ trong Question Bank.`);
  }

  if (qType === 'image_upload' || qType === 'file_upload') {
    throw new Error('Dạng câu hỏi tải ảnh/tệp sẽ được hỗ trợ ở phiên bản tiếp theo.');
  }

  // 3. Môn học & Khối lớp & Độ khó
  const subject = String(input.subject || contextOptions.defaultSubject || 'Toán').trim();
  let gradeLevel = input.grade_level !== undefined && input.grade_level !== null ? Number(input.grade_level) : (contextOptions.defaultGrade ? Number(contextOptions.defaultGrade) : null);
  if (gradeLevel !== null && (isNaN(gradeLevel) || gradeLevel < 1 || gradeLevel > 12)) {
    gradeLevel = null;
  }

  let difficulty = String(input.difficulty || contextOptions.defaultDifficulty || 'medium').toLowerCase().trim();
  if (!['easy', 'medium', 'hard', 'expert'].includes(difficulty)) {
    difficulty = 'medium';
  }

  // 4. Quyền hiển thị (Visibility)
  let visibility = String(input.visibility || contextOptions.defaultVisibility || 'private').toLowerCase().trim();
  const userRole = contextOptions.role || 'teacher';

  if (userRole === 'teacher') {
    // Giáo viên BẮT BUỘC chỉ được tạo câu hỏi private trong V2A
    visibility = 'private';
  } else if (userRole === 'admin') {
    if (visibility !== 'public_template' && visibility !== 'private') {
      visibility = 'private';
    }
  } else {
    visibility = 'private';
  }

  // Tuyệt đối chặn school_shared ở V2A
  if (visibility === 'school_shared') {
    visibility = 'private';
  }

  // 5. Chuẩn hóa Options & Answer Key theo contract
  let options = null;
  let answerKey = {};

  if (qType === 'single_choice') {
    const rawOpts = input.options || input.options_json || [];
    options = normalizeOptionsToStableIds(rawOpts);
    const rawAnswer =
      input.correct_answer !== undefined
        ? input.correct_answer
        : (
            input.answer_key?.correct_option_id ??
            input.answer_key?.correct_answers?.correct_option_id ??
            input.correct_answer_key?.correct_answer
          );
    answerKey = buildSingleChoiceAnswerKey(options, rawAnswer);
  } else if (qType === 'multiple_choice') {
    const rawOpts = input.options || input.options_json || [];
    options = normalizeOptionsToStableIds(rawOpts);
    const rawAnswers =
      input.correct_answers ||
      input.correct_answers_json ||
      input.answer_key?.correct_option_ids ||
      input.answer_key?.correct_answers?.correct_option_ids ||
      (Array.isArray(input.answer_key?.correct_answers) ? input.answer_key.correct_answers : null) ||
      input.correct_answer_key?.accepted_answers ||
      input.correct_answer;
    answerKey = buildMultipleChoiceAnswerKey(options, rawAnswers);
  } else if (qType === 'fill_blank') {
    let answers = [];
    if (Array.isArray(input.correct_answers)) {
      answers = input.correct_answers.map((a) => String(a).trim()).filter(Boolean);
    } else if (input.correct_answer_key?.accepted_answers && Array.isArray(input.correct_answer_key.accepted_answers)) {
      answers = input.correct_answer_key.accepted_answers.map((a) => String(a).trim()).filter(Boolean);
    } else if (input.correct_answer !== undefined && String(input.correct_answer).trim() !== '') {
      answers = [String(input.correct_answer).trim()];
    } else if (input.answer_key?.correct_answers && Array.isArray(input.answer_key.correct_answers)) {
      answers = input.answer_key.correct_answers.map((a) => String(a).trim()).filter(Boolean);
    }

    if (answers.length === 0) {
      throw new Error('Dạng điền khuyết yêu cầu ít nhất 1 đáp án chuẩn.');
    }
    answerKey = { correct_answers: answers };
  } else if (qType === 'short_answer') {
    let answers = [];
    if (Array.isArray(input.correct_answers)) {
      answers = input.correct_answers.map((a) => String(a).trim()).filter(Boolean);
    } else if (input.correct_answer !== undefined && String(input.correct_answer).trim() !== '') {
      answers = [String(input.correct_answer).trim()];
    } else if (input.answer_key?.correct_answers && Array.isArray(input.answer_key.correct_answers)) {
      answers = input.answer_key.correct_answers.map((a) => String(a).trim()).filter(Boolean);
    }
    if (answers.length === 0) {
      throw new Error('Dạng trả lời ngắn yêu cầu ít nhất 1 đáp án chuẩn.');
    }
    answerKey = { correct_answers: answers };
  } else if (qType === 'essay') {
    // Essay: BFF yêu cầu answer_key là plain object {}, rubric đặt trong explanation/metadata
    answerKey = {};
  }

  // 6. Metadata nguồn truy vết
  const metadata = {
    ...(input.metadata || {}),
    ...(contextOptions.metadata || {}),
    adapted_at: new Date().toISOString()
  };

  // 7. Hoàn thiện Payload (TUYỆT ĐỐI KHÔNG CHỨA CÁC TRƯỜNG CẤM)
  const payload = {
    title,
    question_type: qType,
    subject,
    grade_level: gradeLevel,
    difficulty,
    visibility,
    prompt: rawPrompt,
    options: options && options.length > 0 ? options : [],
    answer_key: answerKey,
    hints: Array.isArray(input.hints) ? input.hints.map(String) : [],
    explanation: input.explanation ? String(input.explanation).trim() : null,
    tags: Array.isArray(input.tags)
      ? input.tags.map(String)
      : typeof input.tags === 'string'
        ? input.tags.split(',').map(s => s.trim()).filter(Boolean)
        : [],
    media_urls: Array.isArray(input.media_urls) ? input.media_urls.map(String) : [],
    metadata
  };

  // Xóa sạch các trường cấm nếu tình cờ lọt vào
  delete payload.caller_id;
  delete payload.actor_role;
  delete payload.school_id;
  delete payload.server_grading;
  delete payload['service_role'];

  return payload;
};

/**
 * Chuyển đổi một câu hỏi từ Question Bank (với Snapshot Version & Answer Key) sang Academic Exercise Payload
 * @param {Object} item Thông tin item câu hỏi từ Question Bank
 * @param {Object} version Thông tin snapshot version hiện tại của câu hỏi
 * @param {Object} [answerKey] Thông tin đáp án từ authoring detail
 * @param {Object} [options] Các tùy chỉnh bài tập (title, due_date, reward_stars, counts_toward_ranking)
 * @returns {{ exercise: Object, questions: Array }}
 */
export const transformQuestionBankToAcademicExercise = (item, version, answerKey = null, options = {}) => {
  if (!item || typeof item !== 'object') {
    throw new Error('Thông tin câu hỏi Question Bank không hợp lệ.');
  }
  if (!version || typeof version !== 'object') {
    throw new Error('Thông tin phiên bản Question Bank không hợp lệ.');
  }

  const qType = item.question_type || version.question_type || 'single_choice';
  const prompt = version.prompt || item.title || '(Không có nội dung)';
  
  // Trích xuất options_json thành mảng chuỗi
  const rawOpts = Array.isArray(version.options) ? version.options : [];
  const options_json = rawOpts.map((opt) => {
    if (typeof opt === 'string') return opt.trim();
    if (opt && typeof opt === 'object' && typeof opt.text === 'string') return opt.text.trim();
    return String(opt).trim();
  });

  // Map answer key - Strict Fail-Closed (No dangerous fallback)
  let correct_answer_key = null;
  const ca = answerKey?.correct_answers;

  if (qType === 'single_choice') {
    const correctOptId =
      ca?.correct_option_id ||
      answerKey?.correct_option_id ||
      (typeof ca === 'string' ? ca : '');
    if (!correctOptId) {
      throw new Error('Không thể xác định đáp án đúng từ phiên bản Question Bank. Không được phép giao bài.');
    }

    const foundOpt = rawOpts.find((o) => (typeof o === 'object' && o?.id === correctOptId) || o === correctOptId);
    if (!foundOpt) {
      throw new Error('Không thể xác định đáp án đúng từ phiên bản Question Bank. Không được phép giao bài.');
    }

    const correctText = (typeof foundOpt === 'object' ? foundOpt.text : String(foundOpt)).trim();
    if (!correctText || !options_json.includes(correctText)) {
      throw new Error('Đáp án đúng không hợp lệ hoặc không nằm trong danh sách lựa chọn của câu hỏi.');
    }

    correct_answer_key = {
      correct_answer: correctText,
      accepted_answers: [correctText],
      case_sensitive: Boolean(answerKey?.case_sensitive)
    };
  } else if (qType === 'multiple_choice') {
    const correctOptIds = Array.isArray(ca?.correct_option_ids)
      ? ca.correct_option_ids
      : Array.isArray(answerKey?.correct_option_ids)
        ? answerKey.correct_option_ids
        : (Array.isArray(ca) ? ca : []);
    if (!correctOptIds || correctOptIds.length === 0) {
      throw new Error('Không thể xác định danh sách đáp án đúng từ phiên bản Question Bank. Không được phép giao bài.');
    }

    const resolvedAnswers = [];
    for (const optId of correctOptIds) {
      const found = rawOpts.find((o) => (typeof o === 'object' && o?.id === optId) || o === optId);
      if (!found) {
        throw new Error('Không thể ánh xạ đầy đủ tất cả đáp án đúng của câu hỏi nhiều lựa chọn từ Question Bank.');
      }
      const text = (typeof found === 'object' ? found.text : String(found)).trim();
      if (!text || !options_json.includes(text)) {
        throw new Error('Đáp án đúng không hợp lệ hoặc không nằm trong danh sách lựa chọn.');
      }
      resolvedAnswers.push(text);
    }

    if (resolvedAnswers.length === 0) {
      throw new Error('Không có đáp án đúng hợp lệ cho câu hỏi nhiều lựa chọn.');
    }

    correct_answer_key = {
      correct_answer: resolvedAnswers,
      accepted_answers: resolvedAnswers,
      case_sensitive: Boolean(answerKey?.case_sensitive)
    };
  } else if (qType === 'fill_blank' || qType === 'short_answer') {
    let candidateList = [];
    if (Array.isArray(ca)) {
      candidateList = ca
        .map((value) => String(value || '').trim())
        .filter(Boolean);
    }

    if (candidateList.length === 0) {
      throw new Error('Không thể xác định đáp án đúng cho câu hỏi điền từ / trả lời ngắn từ Question Bank.');
    }

    correct_answer_key = {
      correct_answer: candidateList[0],
      accepted_answers: candidateList,
      case_sensitive: Boolean(answerKey?.case_sensitive)
    };
  } else {
    // essay, image_upload, file_upload
    correct_answer_key = null;
  }

  const questionPayload = {
    question_number: 1,
    question_type: qType,
    prompt: prompt.trim(),
    options_json: options_json,
    options: options_json,
    points: 10,
    correct_answer_key
  };

  const exerciseTitle = options.title?.trim() || item.title?.trim() || prompt.trim().slice(0, 100) || 'Bài tập học thuật';
  const gradeLevel = parseInt(item.grade_level, 10) || 1;
  const subject = item.subject || 'Toán';

  // Safe nullish / finite handling for reward_stars (0 stays 0, missing/invalid -> 10)
  let validRewardStars = 10;
  if (options.reward_stars !== undefined && options.reward_stars !== null && options.reward_stars !== '') {
    const parsed = parseInt(options.reward_stars, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      validRewardStars = parsed;
    }
  }

  const sourceItemId = item.id;
  const sourceVerId = version.id || item.current_version_id;
  const defaultDesc = `Bài tập từ Question Bank: ${item.code || item.id} (Version ${version.version_number || 1}) [source_item_id:${sourceItemId}] [source_version_id:${sourceVerId}]`;
  const exerciseDesc = options.description?.trim()
    ? `${options.description.trim()} [source_item_id:${sourceItemId}] [source_version_id:${sourceVerId}]`
    : defaultDesc;

  // V1 lineage persistence is stored in description metadata tags.
  // source_question_bank_item_id and source_question_bank_version_id are NOT dedicated DB columns in V1.
  // They are included in the frontend exercise payload for compatibility/future use.
  const exercisePayload = {
    title: exerciseTitle,
    description: exerciseDesc,
    grade_level: gradeLevel,
    subject: subject,
    exercise_type: 'mixed',
    status: 'published',
    reward_stars: validRewardStars,
    due_date: options.due_date ? new Date(options.due_date).toISOString() : null,
    max_attempts: 1,
    show_score_after_submit: true,
    show_correct_answers: true,
    is_global: false,
    source_question_bank_item_id: sourceItemId,
    source_question_bank_version_id: sourceVerId
  };

  return {
    exercise: exercisePayload,
    questions: [questionPayload]
  };
};

export default {
  toQuestionBankPayload,
  normalizePromptForDuplicateCheck,
  buildQuestionDuplicateKey,
  buildExistingListDuplicateKey,
  buildCandidateListDuplicateKey,
  findDuplicatesInQuestionList,
  findExistingQuestionDuplicateIndices,
  normalizeOptionsToStableIds,
  buildSingleChoiceAnswerKey,
  buildMultipleChoiceAnswerKey,
  resolveQuestionBankAnswerKey,
  removeOptionAndRemapAnswers,
  transformQuestionBankToAcademicExercise
};

