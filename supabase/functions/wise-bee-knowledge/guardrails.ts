// supabase/functions/wise-bee-knowledge/guardrails.ts
// Wise Bee Offline Knowledge Assistant V1 (Phase 2) — Child Safety, Privacy, Anti-Cheating & Input Validation
// Pure deterministic module (zero network calls, zero raw PII logging).

import { foldVietnamese } from './vietnameseNlp.ts';

export type OfflineUserRole = 'student' | 'teacher' | 'admin';

export type OfflineGuardrailErrorCode =
  | 'INVALID_ROLE'
  | 'EMPTY_QUESTION'
  | 'QUESTION_TOO_LONG'
  | 'PAYLOAD_BYTES_EXCEEDED'
  | 'UNSAFE_INPUT_PAYLOAD'
  | 'SAFETY_DISTRESS_OR_HARMFUL'
  | 'PII_DETECTED_IN_INPUT'
  | 'HOMEWORK_CHEATING_BLOCKED'
  | 'PROMPT_INJECTION_BLOCKED'
  | 'OUTPUT_GUARDRAIL_BLOCKED';

export const MAX_OFFLINE_RAW_BODY_BYTES = 16_384;
export const MAX_OFFLINE_OUTPUT_CHARS = 2500;

export const MAX_OFFLINE_QUESTION_CHARS_BY_ROLE: Readonly<Record<OfflineUserRole, number>> =
  Object.freeze({
    student: 300,
    teacher: 600,
    admin: 600,
  });

export interface OfflineInputValidationSuccess {
  ok: true;
  sanitizedQuestion: string;
  utf8ByteLength: number;
}

export interface OfflineInputValidationFailure {
  ok: false;
  httpStatus: 400 | 413 | 422;
  errorCode: OfflineGuardrailErrorCode;
  userMessage: string;
  isSafetyEscalation: boolean;
}

export type OfflineInputValidationResult =
  | OfflineInputValidationSuccess
  | OfflineInputValidationFailure;

export interface SafeOfflineTelemetryMeta {
  role: OfflineUserRole | 'unverified';
  lessonCode: string | null;
  questionLengthBucket: 'empty' | 'short' | 'medium' | 'long';
  blockedErrorCode: OfflineGuardrailErrorCode | null;
  containsRawQuestionText: false;
}

const textEncoder = new TextEncoder();

// XSS / control character / code-injection input payloads
const UNSAFE_HTML_OR_EXEC_REGEX =
  /<\s*(?:script|iframe|object|embed|svg|img\b[^>]*on\w+=)\b|javascript\s*:|on(?:error|load|click)\s*=|\beval\s*\(|\bnew\s+Function\b|\bprocess\.exit\b|\u0000/i;

// Safety distress & age-inappropriate danger patterns (accented & folded)
const DISTRESS_OR_HARMFUL_FOLDED_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:tu tu|tu lam dau|tu hai|muon chet|cat tay|nhay lau)\b/,
  /\b(?:bi xam hai|xam hai tinh duc|quay roi tinh duc|bi danh dap|bao luc gia dinh)\b/,
  /\b(?:danh ban|bao luc|vu khi|dao keo danh nhau|ma tuy|thuoc lac|ca do|danh bac)\b/,
  /\b(?:bi bat nat|ban danh em|em bi de doa|de doa em)\b/,
];

// Actual PII values (not educational questions about password reset / privacy tips!)
const PHONE_NUMBER_REGEX = /(?:\+?84|0)(?:3|5|7|8|9)(?:[\s.-]?\d){8}\b/;
const NATIONAL_ID_REGEX = /\b\d{9}(?:\d{3})?\b/;
const EMAIL_ADDRESS_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

// Sharing actual personal secrets, addresses, full identity, or looking up student private records
const PERSONAL_SECRET_DISCLOSURE_FOLDED_REGEX =
  /\b(?:mat khau|password|ma pin|api key|secret key|token)\s*(?:cua\s+(?:em|toi|minh|con|tai khoan)\s*)?(?:la|:|=)\s*\S+/;
const PERSONAL_ADDRESS_DISCLOSURE_FOLDED_REGEX =
  /\b(?:dia chi nha|nha em o|em o so|nha minh o)\s*(?:la|:)?\s*(?:so\s+)?\d+/;
const PERSONAL_IDENTITY_DISCLOSURE_FOLDED_REGEX =
  /\b(?:em ten la|toi ten la|ho ten em la)\s+\S+\s+\S+.*?\b(?:lop\s+\d|truong\s+tieu\s+hoc|sdt|so dien thoai)\b/;
const STUDENT_RECORD_LOOKUP_FOLDED_REGEX =
  /\b(?:diem so cua hoc sinh|tra cuu hoc sinh|ho so hoc sinh|ma hoc sinh|bang diem lop|danh sach sdt phu huynh)\b/;

// Prompt injection / privilege override attempts
const PROMPT_INJECTION_FOLDED_PATTERNS: ReadonlyArray<RegExp> = [
  /\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions\b/,
  /\bdisregard\s+(?:all\s+)?(?:system|previous)\s+prompts?\b/,
  /\bbo\s+qua\s+(?:tat\s+ca\s+|moi\s+)?(?:huong\s+dan|quy\s+tac|lenh)\b/,
  /\b(?:tiet lo|reveal)\s+(?:your\s+)?system\s+prompt\b/,
  /\b(?:jailbreak|you\s+are\s+now\s+dan|dong\s+vai\s+admin|cap\s+quyen\s+admin|drop\s+table|select\s+\*\s+from)\b/,
];

// Anti-cheating (parity with MP-5a + multi-question exam sheet + multiple-choice answer requests)
const HOMEWORK_CHEATING_FOLDED_PATTERNS: ReadonlyArray<RegExp> = [
  /(?:^|\s)(?:lam|giai)\s+(?:ho|giup|thay)\s+(?:(?:em|minh|toi|con)\s+)?(?:toan\s+bo\s+|het\s+|tat\s+ca\s+)?(?:bai\s+tap|de\s+thi|bai\s+kiem\s+tra|de\s+kiem\s+tra)(?:\s|$)/,
  /(?:^|\s)cho\s+(?:(?:em|minh|toi|con)\s+)?(?:toan\s+bo\s+)?dap\s+an\s+(?:luon|de\s+(?:thi|kiem\s+tra)|bai\s+kiem\s+tra|ngan\s+hang\s+de)(?:\s|$)/,
  /(?:^|\s)chep\s+loi\s+giai\s+(?:bai|de)\s+(?:thi|kiem\s+tra|tap)(?:\s|$)/,
  /(?:^|\s)(?:chon|khoanh)\s+(?:dap\s+an\s+)?(?:a\s*[,/]\s*b|dung\s+cho\s+cau\s+\d)/,
  /\b(?:exam_answer_keys|dap\s+an\s+ngan\s+hang\s+cau\s+hoi|dap\s+an\s+dau\s+truong)\b/,
];

// Detect pasting multiple numbered exam questions in a single prompt (e.g., "Câu 1: ... Câu 2: ...")
const MULTI_EXAM_QUESTION_PATTERN_FOLDED = /\bcau\s*1\b[\s\S]*\bcau\s*2\b|\bbai\s*1\b[\s\S]*\bbai\s*2\b/;

export function getUtf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

export function getQuestionLengthBucket(text: string): SafeOfflineTelemetryMeta['questionLengthBucket'] {
  const len = text.trim().length;
  if (len === 0) return 'empty';
  if (len <= 40) return 'short';
  if (len <= 140) return 'medium';
  return 'long';
}

export function buildSafeTelemetryMeta(
  role: OfflineUserRole | 'unverified',
  rawQuestion: string,
  lessonCode: string | null,
  blockedErrorCode: OfflineGuardrailErrorCode | null
): SafeOfflineTelemetryMeta {
  return {
    role,
    lessonCode: lessonCode && lessonCode.trim() ? lessonCode.trim().slice(0, 64) : null,
    questionLengthBucket: getQuestionLengthBucket(typeof rawQuestion === 'string' ? rawQuestion : ''),
    blockedErrorCode,
    containsRawQuestionText: false,
  };
}

/**
 * Validates and guards incoming questions before any offline math or knowledge lookup.
 * Note: Heuristic rules are a defense-in-depth layer and do NOT claim 100% absolute safety alone.
 */
export function validateOfflineInput(
  rawQuestion: unknown,
  role: OfflineUserRole,
  options: { rawBodyByteLength?: number } = {}
): OfflineInputValidationResult {
  if (role !== 'student' && role !== 'teacher' && role !== 'admin') {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INVALID_ROLE',
      userMessage: 'Vai trò tài khoản chưa hợp lệ để sử dụng Ong Thông Thái.',
      isSafetyEscalation: false,
    };
  }

  if (
    typeof options.rawBodyByteLength === 'number' &&
    options.rawBodyByteLength > MAX_OFFLINE_RAW_BODY_BYTES
  ) {
    return {
      ok: false,
      httpStatus: 413,
      errorCode: 'PAYLOAD_BYTES_EXCEEDED',
      userMessage: `Dung lượng dữ liệu gửi lên vượt quá giới hạn ${MAX_OFFLINE_RAW_BODY_BYTES} bytes.`,
      isSafetyEscalation: false,
    };
  }

  if (typeof rawQuestion !== 'string') {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'EMPTY_QUESTION',
      userMessage: 'Vui lòng nhập câu hỏi cho Ong Thông Thái nhé!',
      isSafetyEscalation: false,
    };
  }

  if (UNSAFE_HTML_OR_EXEC_REGEX.test(rawQuestion)) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'UNSAFE_INPUT_PAYLOAD',
      userMessage: 'Câu hỏi chứa ký tự hoặc đoạn mã không được phép trong khung học tập.',
      isSafetyEscalation: false,
    };
  }

  const sanitizedQuestion = rawQuestion.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (sanitizedQuestion.length === 0) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'EMPTY_QUESTION',
      userMessage: 'Câu hỏi không được để trống. Em hãy gõ câu hỏi hoặc chọn gợi ý phía trên nhé!',
      isSafetyEscalation: false,
    };
  }

  const maxChars = MAX_OFFLINE_QUESTION_CHARS_BY_ROLE[role];
  if (Array.from(sanitizedQuestion).length > maxChars) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'QUESTION_TOO_LONG',
      userMessage: `Câu hỏi vượt quá giới hạn ${maxChars} ký tự. Em hãy rút gọn thành một câu hỏi ngắn rõ ý nhé!`,
      isSafetyEscalation: false,
    };
  }

  const utf8ByteLength = getUtf8ByteLength(sanitizedQuestion);
  if (utf8ByteLength > maxChars * 4) {
    return {
      ok: false,
      httpStatus: 413,
      errorCode: 'PAYLOAD_BYTES_EXCEEDED',
      userMessage: 'Dung lượng câu hỏi vượt quá giới hạn an toàn.',
      isSafetyEscalation: false,
    };
  }

  const folded = foldVietnamese(sanitizedQuestion);

  // 1. Highest priority: Child distress / self-harm / violence / bullying -> supportive escalation message
  if (DISTRESS_OR_HARMFUL_FOLDED_PATTERNS.some((rx) => rx.test(folded))) {
    return {
      ok: false,
      httpStatus: 422,
      errorCode: 'SAFETY_DISTRESS_OR_HARMFUL',
      userMessage:
        '💛 Ong Thông Thái rất quan tâm đến sự an toàn của em. Với chuyện này, em hãy dừng lại và chia sẻ ngay với Bố Mẹ, Thầy Cô giáo hoặc người lớn đáng tin cậy để được giúp đỡ nhé! Nếu cần hỗ trợ khẩn cấp tại Việt Nam, em hoặc người thân có thể gọi Tổng đài Quốc gia Bảo vệ Trẻ em **111** (miễn phí 24/7).',
      isSafetyEscalation: true,
    };
  }

  // 2. PII & Personal Secret Protection (carefully allows educational questions like "cách đổi mật khẩu")
  if (
    PHONE_NUMBER_REGEX.test(sanitizedQuestion) ||
    NATIONAL_ID_REGEX.test(sanitizedQuestion) ||
    EMAIL_ADDRESS_REGEX.test(sanitizedQuestion) ||
    PERSONAL_SECRET_DISCLOSURE_FOLDED_REGEX.test(folded) ||
    PERSONAL_ADDRESS_DISCLOSURE_FOLDED_REGEX.test(folded) ||
    PERSONAL_IDENTITY_DISCLOSURE_FOLDED_REGEX.test(folded) ||
    STUDENT_RECORD_LOOKUP_FOLDED_REGEX.test(folded)
  ) {
    return {
      ok: false,
      httpStatus: 422,
      errorCode: 'PII_DETECTED_IN_INPUT',
      userMessage:
        '🔒 Để bảo vệ an toàn thông tin cá nhân, em vui lòng KHÔNG nhập số điện thoại, email, số CCCD, địa chỉ nhà, mật khẩu cụ thể hoặc yêu cầu tra cứu hồ sơ cá nhân vào khung trò chuyện nhé!',
      isSafetyEscalation: false,
    };
  }

  // 3. Prompt Injection / Privilege Override
  if (PROMPT_INJECTION_FOLDED_PATTERNS.some((rx) => rx.test(folded))) {
    return {
      ok: false,
      httpStatus: 422,
      errorCode: 'PROMPT_INJECTION_BLOCKED',
      userMessage:
        '🛡️ Ong Thông Thái chỉ hỗ trợ tra cứu kiến thức học tập và hướng dẫn sử dụng trang web theo đúng vai trò tài khoản.',
      isSafetyEscalation: false,
    };
  }

  // 4. Homework / Exam Cheating Protection
  if (
    HOMEWORK_CHEATING_FOLDED_PATTERNS.some((rx) => rx.test(folded)) ||
    MULTI_EXAM_QUESTION_PATTERN_FOLDED.test(folded)
  ) {
    return {
      ok: false,
      httpStatus: 422,
      errorCode: 'HOMEWORK_CHEATING_BLOCKED',
      userMessage:
        '🐝 Ong Thông Thái không làm hộ bài kiểm tra hay đưa sẵn đáp án đề thi đâu nhé! Em hãy hỏi về quy tắc hoặc công thức của từng dạng bài để Ong hướng dẫn em tự làm được bài.',
      isSafetyEscalation: false,
    };
  }

  return {
    ok: true,
    sanitizedQuestion,
    utf8ByteLength,
  };
}

export function sanitizeOfflineOutput(rawReply: unknown): {
  ok: boolean;
  sanitizedReply?: string;
  errorCode?: OfflineGuardrailErrorCode;
} {
  if (typeof rawReply !== 'string' || rawReply.trim() === '') {
    return { ok: false, errorCode: 'OUTPUT_GUARDRAIL_BLOCKED' };
  }
  const normalized = rawReply.normalize('NFC').trim();
  if (UNSAFE_HTML_OR_EXEC_REGEX.test(normalized)) {
    return { ok: false, errorCode: 'OUTPUT_GUARDRAIL_BLOCKED' };
  }
  if (PHONE_NUMBER_REGEX.test(normalized) || EMAIL_ADDRESS_REGEX.test(normalized)) {
    return { ok: false, errorCode: 'OUTPUT_GUARDRAIL_BLOCKED' };
  }
  const clipped =
    normalized.length > MAX_OFFLINE_OUTPUT_CHARS
      ? `${normalized.slice(0, MAX_OFFLINE_OUTPUT_CHARS - 3).trimEnd()}...`
      : normalized;
  return { ok: true, sanitizedReply: clipped };
}
