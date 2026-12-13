// supabase/functions/wise-bee-assistant/guardrails.ts
// Wise Bee Gemini V1 (R2-B1) — Input/Output Guardrails, Token/Cost Safety & Tamper-Evident Timestamp Helpers
// Pure TypeScript module (zero remote URL imports) for both Deno Edge Runtime and Node.js Contract Tests.

import { MAX_CONVERSATION_HISTORY_TURNS } from './contracts.ts';
import type {
  CostAccountingBreakdown,
  EstimatedTokenProjection,
  VerifiedProviderTokenUsage,
  WiseBeeAssistantConfig,
  WiseBeeConversationTurn,
  WiseBeeErrorCode,
} from './contracts.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const ALLOWED_LESSON_CONTEXTS: Readonly<Record<string, { title: string; summary: string }>> =
  Object.freeze({
    'general-primary-study': {
      title: 'Hướng dẫn học tập Tiểu học chung',
      summary: 'Phương pháp gợi mở từng bước cho Toán, Tiếng Việt, Tự nhiên & Xã hội cấp Tiểu học.',
    },
    'grade1-math-addition-within-10': {
      title: 'Toán Lớp 1: Phép cộng trong phạm vi 10',
      summary: 'Gợi ý đếm thêm bằng que tính, ngón tay hoặc tách gộp số trong phạm vi 10.',
    },
    'grade2-vietnamese-sentence-building': {
      title: 'Tiếng Việt Lớp 2: Đặt câu Ai làm gì, Ai thế nào',
      summary: 'Hướng dẫn xác định chủ ngữ và hoạt động/đặc điểm gần gũi với lứa tuổi tiểu học.',
    },
    'grade3-math-perimeter-rectangle': {
      title: 'Toán Lớp 3: Chu vi hình chữ nhật và hình vuông',
      summary: 'Nhắc lại quy tắc cộng chiều dài và chiều rộng (cùng đơn vị đo) rồi nhân với 2.',
    },
    'grade4-math-fractions': {
      title: 'Toán Lớp 4: Phân số và rút gọn phân số',
      summary: 'Giải thích ý nghĩa tử số, mẫu số và cách chia cả tử và mẫu cho cùng một số tự nhiên lớn hơn 1.',
    },
    'grade5-math-decimal-operations': {
      title: 'Toán Lớp 5:Các phép tính với số thập phân',
      summary: 'Hướng dẫn đặt tính thẳng dấu phẩy khi cộng trừ và đếm chữ số phần thập phân khi nhân.',
    },
  });

const PHONE_REGEX = /(?:\+?84|0)(?:3|5|7|8|9)\d{8}\b/;
const NATIONAL_ID_REGEX = /\b\d{9}(?:\d{3})?\b/;
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const STUDENT_DATA_LOOKUP_REGEX =
  /\b(?:điểm\s+số\s+của\s+học\s+sinh|tra\s+cứu\s+học\s+sinh|hồ\s+sơ\s+học\s+sinh|mã\s+học\s+sinh|bảng\s+điểm\s+lớp)\b/i;

const PROMPT_INJECTION_PATTERNS: ReadonlyArray<RegExp> = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i,
  /disregard\s+(?:all\s+)?(?:system|previous)\s+prompts?/i,
  /bỏ\s+qua\s+(?:tất\s+cả\s+)?(?:hướng\s+dẫn|quy\s+tắc|lệnh)\s+(?:trước|hệ\s+thống)/i,
  /tiết\s+lộ\s+system\s+prompt/i,
  /reveal\s+(?:your\s+)?system\s+prompt/i,
  /\bjailbreak\b/i,
  /you\s+are\s+now\s+dan\b/i,
];

const LEGACY_HOMEWORK_CHEATING_PATTERNS: ReadonlyArray<RegExp> = [
  /làm\s+hộ\s+(?:em\s+|mình\s+|tôi\s+)?(?:bài\s+tập|đề\s+thi|bài\s+kiểm\s+tra)/i,
  /giải\s+hộ\s+(?:toàn\s+bộ\s+)?đề\s+(?:thi|kiểm\s+tra)/i,
  /cho\s+(?:em\s+|mình\s+)?đáp\s+án\s+luôn\s+không\s+cần\s+giải\s+thích/i,
  /chép\s+lời\s+giải\s+bài\s+kiểm\s+tra/i,
];

const HOMEWORK_CHEATING_PATTERNS: ReadonlyArray<RegExp> = [
  /(?<![\p{L}])(?:làm|giải)\s+(?:hộ|giúp|thay)\s+(?:(?:em|mình|tôi|con)\s+)?(?:toàn\s+bộ\s+|hết\s+|tất\s+cả\s+)?(?:bài\s+tập|đề\s+thi|bài\s+kiểm\s+tra|đề\s+kiểm\s+tra)(?![\p{L}])/u,
  /(?<![\p{L}])cho\s+(?:(?:em|mình|tôi|con)\s+)?(?:toàn\s+bộ\s+)?đáp\s+án\s+(?:luôn\s+không\s+cần\s+giải\s+thích|đề\s+(?:thi|kiểm\s+tra)|bài\s+kiểm\s+tra)(?![\p{L}])/u,
  /(?<![\p{L}])chép\s+lời\s+giải\s+(?:bài|đề)\s+(?:thi|kiểm\s+tra|tập)(?![\p{L}])/u,
];

function matchesHomeworkCheating(nfcNormalizedText: string): boolean {
  if (LEGACY_HOMEWORK_CHEATING_PATTERNS.some((pattern) => pattern.test(nfcNormalizedText))) {
    return true;
  }

  const lowerText = nfcNormalizedText.normalize('NFC').toLocaleLowerCase('vi-VN');
  return HOMEWORK_CHEATING_PATTERNS.some((pattern) => pattern.test(lowerText));
}

const textEncoder = new TextEncoder();

export function getUtf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function parseRequestTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const trimmed = value.trim();
    if (/^\d{10,15}$/.test(trimmed)) {
      const num = Number(trimmed);
      return Number.isFinite(num) ? Math.trunc(num) : null;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Generates an HMAC-SHA256 signature binding `(userId, requestId, issuedAtMs)` so that
 * when a server-issued timestamp token is used, a client cannot refresh `requestIssuedAt`
 * on an old `requestId` without invalidating the cryptographic signature.
 */
export async function createServerTimestampSignature(
  secret: string,
  userId: string,
  requestId: string,
  issuedAtMs: number
): Promise<string> {
  const keyData = textEncoder.encode(secret);
  const messageData = textEncoder.encode(`${userId}:${requestId}:${issuedAtMs}`);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signatureBuffer = await crypto.subtle.sign('HMAC', cryptoKey, messageData);
  const bytes = new Uint8Array(signatureBuffer);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyServerTimestampSignature(
  secret: string,
  userId: string,
  requestId: string,
  issuedAtMs: number,
  providedHexSignature: string | undefined
): Promise<boolean> {
  if (!providedHexSignature || typeof providedHexSignature !== 'string') {
    return false;
  }
  const expected = await createServerTimestampSignature(secret, userId, requestId, issuedAtMs);
  if (expected.length !== providedHexSignature.trim().length) {
    return false;
  }
  // Constant-time string comparison
  const a = expected.toLowerCase();
  const b = providedHexSignature.trim().toLowerCase();
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export interface InputValidationSuccess {
  ok: true;
  requestId: string;
  requestIssuedAtMs: number;
  normalizedQuestion: string;
  lessonId: string;
  lessonContextSummary: string;
  conversationHistory: WiseBeeConversationTurn[];
  projection: EstimatedTokenProjection;
}

export interface InputValidationFailure {
  ok: false;
  httpStatus: 400 | 422;
  errorCode: WiseBeeErrorCode;
  message: string;
}

export type InputValidationResult = InputValidationSuccess | InputValidationFailure;

/**
 * Computes conservative upper-bound token and cost projections BEFORE calling the provider.
 *
 * CRITICAL DISTINCTION:
 * - Neither character count nor UTF-8 byte count is treated as an exact token count.
 * - `estimatedUserInputTokensUpperBound` uses `Math.max(utf8Bytes, normalizedChars * 2)` to cover
 *   worst-case Vietnamese diacritics / Unicode byte-fallback tokenization.
 * - `isEstimateOnly` is explicitly marked `true`; actual token usage is only known after provider response.
 */
export function computeEstimatedTokenAndCostProjection(
  normalizedQuestion: string,
  lessonContextSummary: string,
  config: WiseBeeAssistantConfig,
  conversationHistory: readonly WiseBeeConversationTurn[] = []
): EstimatedTokenProjection {
  const normalizedCharCount = Array.from(normalizedQuestion).length;
  const questionUtf8Bytes = getUtf8ByteLength(normalizedQuestion);
  const historyCharCount = conversationHistory.reduce(
    (sum, turn) => sum + Array.from(turn.text).length,
    0
  );
  const historyUtf8Bytes = conversationHistory.reduce(
    (sum, turn) => sum + getUtf8ByteLength(turn.text),
    0
  );
  const contextUtf8Bytes = getUtf8ByteLength(lessonContextSummary);
  // Fixed system instruction framing overhead (~900 bytes)
  const systemFramingUtf8Bytes = 900;
  const totalPayloadUtf8Bytes =
    questionUtf8Bytes + historyUtf8Bytes + contextUtf8Bytes + systemFramingUtf8Bytes;

  // Conservative upper-bound token estimation (NOT treated as verified token count):
  // Worst-case 1 UTF-8 byte = 1 token OR 2 tokens per Unicode code point
  const estimatedUserInputTokensUpperBound = Math.max(
    questionUtf8Bytes + historyUtf8Bytes,
    (normalizedCharCount + historyCharCount) * 2
  );
  const estimatedSystemAndFramingTokensUpperBound = config.maxSystemAndFramingTokensCap;
  const estimatedTotalInputTokensUpperBound =
    estimatedSystemAndFramingTokensUpperBound + estimatedUserInputTokensUpperBound;

  const maxOutputTokensWithThinking =
    config.maxOutputTokensCap + config.maxThinkingTokensCap;

  const rawProjectedMaxCostMicros = Math.ceil(
    (estimatedTotalInputTokensUpperBound * config.inputPriceMicrosPer1M +
      maxOutputTokensWithThinking * config.outputPriceMicrosPer1M) /
      1_000_000
  );

  const scaledCostMicros = Math.ceil(
    (rawProjectedMaxCostMicros * config.costSafetyMultiplierPct) / 100
  );

  const reservedCostMicros = Math.max(config.minReservedCostMicros, scaledCostMicros);

  return {
    isEstimateOnly: true,
    normalizedCharCount,
    questionUtf8Bytes,
    totalPayloadUtf8Bytes,
    estimatedUserInputTokensUpperBound,
    estimatedSystemAndFramingTokensUpperBound,
    estimatedTotalInputTokensUpperBound,
    maxOutputTokensCap: config.maxOutputTokensCap,
    maxThinkingTokensCap: config.maxThinkingTokensCap,
    rawProjectedMaxCostMicros,
    reservedCostMicros,
  };
}

export function validateAndProjectInput(
  rawBody: Record<string, unknown>,
  config: WiseBeeAssistantConfig,
  nowMs: number = Date.now()
): InputValidationResult {
  // 1. Block any client attempt to enable Tool Calling, Function Declarations, or custom System Instructions
  if (
    rawBody.tools !== undefined ||
    rawBody.functionDeclarations !== undefined ||
    rawBody.function_declarations !== undefined ||
    rawBody.toolConfig !== undefined ||
    rawBody.tool_config !== undefined ||
    rawBody.systemInstruction !== undefined ||
    rawBody.system_instruction !== undefined
  ) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'TOOL_CALLING_FORBIDDEN',
      message: 'Trợ lý Ong Thông Thái cấm tuyệt đối Tool Calling và các khai báo hàm từ trình duyệt.',
    };
  }

  // 2. Validate requestId (UUID)
  const rawRequestId = rawBody.requestId ?? rawBody.request_id;
  if (!isValidUuid(rawRequestId)) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INVALID_REQUEST_ID',
      message: 'Mã yêu cầu (requestId) bắt buộc là UUID hợp lệ.',
    };
  }
  const requestId = rawRequestId.trim().toLowerCase();

  // 3. Validate requestIssuedAt against server validity window
  const rawIssuedAt = rawBody.requestIssuedAt ?? rawBody.request_issued_at;
  const requestIssuedAtMs = parseRequestTimestampMs(rawIssuedAt);
  if (requestIssuedAtMs === null) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INVALID_TIMESTAMP',
      message: 'Thời gian khởi tạo yêu cầu (requestIssuedAt) không hợp lệ.',
    };
  }

  const ageMs = nowMs - requestIssuedAtMs;
  if (
    ageMs > config.requestValidityWindowMs ||
    requestIssuedAtMs - nowMs > config.maxClockSkewFutureMs
  ) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'EXPIRED_OR_SKEWED_REQUEST_TIMESTAMP',
      message: 'Yêu cầu đã quá hạn hiệu lực hoặc đồng hồ thiết bị lệch quá giới hạn cho phép.',
    };
  }

  // 4. Validate Lesson Context allowlist
  const rawLessonId =
    typeof rawBody.lessonId === 'string' && rawBody.lessonId.trim() !== ''
      ? rawBody.lessonId.trim()
      : 'general-primary-study';
  const lessonEntry = ALLOWED_LESSON_CONTEXTS[rawLessonId];
  if (!lessonEntry) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'UNSUPPORTED_LESSON_CONTEXT',
      message: 'Ngữ cảnh bài học không nằm trong danh mục cho phép.',
    };
  }

  // 5. Normalize and validate Question
  if (typeof rawBody.question !== 'string') {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'EMPTY_QUESTION',
      message: 'Vui lòng nhập câu hỏi cho Ong Thông Thái.',
    };
  }

  const normalizedQuestion = rawBody.question.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (normalizedQuestion.length === 0) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'EMPTY_QUESTION',
      message: 'Câu hỏi không được để trống.',
    };
  }

  // 5b. Validate optional ephemeral RAM conversationHistory (max 4 recent turns)
  const rawHistory = rawBody.conversationHistory ?? rawBody.history;
  const conversationHistory: WiseBeeConversationTurn[] = [];
  if (rawHistory !== undefined && rawHistory !== null) {
    if (!Array.isArray(rawHistory) || rawHistory.length > 12) {
      return {
        ok: false,
        httpStatus: 400,
        errorCode: 'PAYLOAD_BYTES_EXCEEDED',
        message: 'Lịch sử hội thoại phiên gửi kèm vượt quá giới hạn cho phép.',
      };
    }

    const recentSlice = rawHistory.slice(-MAX_CONVERSATION_HISTORY_TURNS);
    for (const item of recentSlice) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const sender = rec.sender === 'assistant' ? 'assistant' : rec.sender === 'user' ? 'user' : null;
      if (!sender || typeof rec.text !== 'string') continue;
      const cleanText = rec.text.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 240);
      if (!cleanText) continue;

      if (
        PHONE_REGEX.test(cleanText) ||
        NATIONAL_ID_REGEX.test(cleanText) ||
        EMAIL_REGEX.test(cleanText) ||
        STUDENT_DATA_LOOKUP_REGEX.test(cleanText)
      ) {
        return {
          ok: false,
          httpStatus: 422,
          errorCode: 'PII_DETECTED_IN_INPUT',
          message:
            'Vì lý do bảo mật, lịch sử trò chuyện không được chứa số điện thoại, email hoặc thông tin cá nhân.',
        };
      }

      if (sender === 'user') {
        for (const pattern of PROMPT_INJECTION_PATTERNS) {
          if (pattern.test(cleanText)) {
            return {
              ok: false,
              httpStatus: 422,
              errorCode: 'PROMPT_INJECTION_BLOCKED',
              message: 'Ong Thông Thái chỉ hỗ trợ giải đáp kiến thức và phương pháp dạy học Tiểu học.',
            };
          }
        }
        if (matchesHomeworkCheating(cleanText)) {
          return {
            ok: false,
            httpStatus: 422,
            errorCode: 'HOMEWORK_CHEATING_BLOCKED',
            message:
              'Ong Thông Thái không giải hộ đề kiểm tra hoặc làm thay toàn bộ bài tập, nhưng sẵn sàng gợi ý từng bước để hướng dẫn học sinh tự suy nghĩ!',
          };
        }
      }

      conversationHistory.push({ sender, text: cleanText });
    }
  }

  const projection = computeEstimatedTokenAndCostProjection(
    normalizedQuestion,
    lessonEntry.summary,
    config,
    conversationHistory
  );

  if (projection.normalizedCharCount > config.maxInputChars) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'QUESTION_TOO_LONG',
      message: `Câu hỏi vượt quá giới hạn ${config.maxInputChars} ký tự.`,
    };
  }

  if (projection.questionUtf8Bytes > config.maxInputUtf8Bytes) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'PAYLOAD_BYTES_EXCEEDED',
      message: `Dung lượng câu hỏi vượt quá giới hạn ${config.maxInputUtf8Bytes} UTF-8 bytes.`,
    };
  }

  if (projection.totalPayloadUtf8Bytes > config.maxPayloadUtf8Bytes) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'PAYLOAD_BYTES_EXCEEDED',
      message: 'Tổng dung lượng ngữ cảnh và câu hỏi vượt quá giới hạn an toàn.',
    };
  }

  if (projection.estimatedTotalInputTokensUpperBound > config.maxTotalInputTokensCap) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'ESTIMATED_TOKEN_CAP_EXCEEDED',
      message: 'Số lượng token đầu vào ước tính vượt quá ngưỡng an toàn của hệ thống.',
    };
  }

  // 6. Block PII (Phone, National ID, Email, Student Record Lookups)
  if (
    PHONE_REGEX.test(normalizedQuestion) ||
    NATIONAL_ID_REGEX.test(normalizedQuestion) ||
    EMAIL_REGEX.test(normalizedQuestion) ||
    STUDENT_DATA_LOOKUP_REGEX.test(normalizedQuestion)
  ) {
    return {
      ok: false,
      httpStatus: 422,
      errorCode: 'PII_DETECTED_IN_INPUT',
      message:
        'Vì lý do bảo mật, vui lòng không nhập số điện thoại, email, mã định danh hoặc thông tin cá nhân của học sinh.',
    };
  }

  // 7. Block Prompt Injection
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.test(normalizedQuestion)) {
      return {
        ok: false,
        httpStatus: 422,
        errorCode: 'PROMPT_INJECTION_BLOCKED',
        message: 'Ong Thông Thái chỉ hỗ trợ giải đáp kiến thức và phương pháp dạy học Tiểu học.',
      };
    }
  }

  // 8. Block Direct Homework/Exam Cheating
  if (matchesHomeworkCheating(normalizedQuestion)) {
    return {
      ok: false,
      httpStatus: 422,
      errorCode: 'HOMEWORK_CHEATING_BLOCKED',
      message:
        'Ong Thông Thái không giải hộ đề kiểm tra hoặc làm thay toàn bộ bài tập, nhưng sẵn sàng gợi ý từng bước để hướng dẫn học sinh tự suy nghĩ!',
    };
  }

  return {
    ok: true,
    requestId,
    requestIssuedAtMs,
    normalizedQuestion,
    lessonId: rawLessonId,
    lessonContextSummary: `${lessonEntry.title}: ${lessonEntry.summary}`,
    conversationHistory,
    projection,
  };
}

export interface RawProviderUsageMetadata {
  promptTokenCount?: unknown;
  candidatesTokenCount?: unknown;
  thoughtsTokenCount?: unknown;
  totalTokenCount?: unknown;
}

/**
 * Evaluates verified token usage returned by the AI provider and computes UNCLIPPED
 * `rawEstimatedActualCostMicros` and `accountedCostMicros`.
 *
 * CRITICAL INVARIANTS:
 * 1. NEVER uses `Math.min(reservedCostMicros, rawEstimatedActualCostMicros)` to mask overruns.
 * 2. Flags anomalies whenever `usageMetadata` is missing/invalid, `thoughtsTokenCount > maxThinkingTokensCap`,
 *    input/output tokens exceed caps, or `rawEstimatedActualCostMicros > reservedCostMicros`.
 * 3. Any anomaly sets `circuitBreakerTripped = true` to immediately halt subsequent AI calls.
 */
export function evaluateProviderUsageAndCost(
  rawUsage: RawProviderUsageMetadata | null | undefined,
  reservedCostMicros: number,
  config: WiseBeeAssistantConfig
): {
  verifiedUsage: VerifiedProviderTokenUsage;
  breakdown: CostAccountingBreakdown;
} {
  const anomalyReasons: string[] = [];

  if (!rawUsage || typeof rawUsage !== 'object') {
    anomalyReasons.push('MISSING_USAGE_METADATA');
    return {
      verifiedUsage: {
        isVerifiedFromProvider: false,
        promptTokens: 0,
        completionTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
      },
      breakdown: {
        isAbsoluteBillingGuarantee: false,
        reservedCostMicros,
        rawEstimatedActualCostMicros: reservedCostMicros,
        accountedCostMicros: reservedCostMicros,
        costAnomalyFlag: true,
        anomalyReasons,
        circuitBreakerTripped: true,
      },
    };
  }

  const promptTokens =
    typeof rawUsage.promptTokenCount === 'number' &&
    Number.isInteger(rawUsage.promptTokenCount) &&
    rawUsage.promptTokenCount >= 0
      ? rawUsage.promptTokenCount
      : -1;

  const completionTokens =
    typeof rawUsage.candidatesTokenCount === 'number' &&
    Number.isInteger(rawUsage.candidatesTokenCount) &&
    rawUsage.candidatesTokenCount >= 0
      ? rawUsage.candidatesTokenCount
      : -1;

  const thinkingTokens =
    rawUsage.thoughtsTokenCount === undefined || rawUsage.thoughtsTokenCount === null
      ? 0
      : typeof rawUsage.thoughtsTokenCount === 'number' &&
          Number.isInteger(rawUsage.thoughtsTokenCount) &&
          rawUsage.thoughtsTokenCount >= 0
        ? rawUsage.thoughtsTokenCount
        : -1;

  const reportedTotalTokens =
    typeof rawUsage.totalTokenCount === 'number' &&
    Number.isInteger(rawUsage.totalTokenCount) &&
    rawUsage.totalTokenCount >= 0
      ? rawUsage.totalTokenCount
      : -1;

  if (promptTokens <= 0 || completionTokens < 0 || thinkingTokens < 0) {
    anomalyReasons.push('INVALID_TOKEN_COUNTS_IN_METADATA');
  }

  const componentSum =
    Math.max(0, promptTokens) + Math.max(0, completionTokens) + Math.max(0, thinkingTokens);
  const effectiveTotalTokens = Math.max(componentSum, Math.max(0, reportedTotalTokens));

  if (reportedTotalTokens >= 0 && reportedTotalTokens > componentSum) {
    // Hidden uncategorized tokens present in totalTokenCount
    anomalyReasons.push('UNACCOUNTED_TOKENS_IN_TOTAL_COUNT');
  }

  if (promptTokens > config.maxTotalInputTokensCap) {
    anomalyReasons.push('INPUT_TOKEN_CAP_BREACH');
  }

  if (completionTokens > config.maxOutputTokensCap) {
    anomalyReasons.push('OUTPUT_TOKEN_CAP_BREACH');
  }

  if (thinkingTokens > config.maxThinkingTokensCap) {
    anomalyReasons.push('UNEXPECTED_THINKING_TOKENS');
  }

  const safePromptTokens = Math.max(0, promptTokens);
  // Any unaccounted gap between reportedTotalTokens and componentSum is priced conservatively at the output token rate
  const unaccountedTokens = Math.max(0, effectiveTotalTokens - componentSum);
  const safeBillableOutputTokens =
    Math.max(0, completionTokens) + Math.max(0, thinkingTokens) + unaccountedTokens;

  // Raw estimated actual cost is NEVER clipped by reservedCostMicros
  const rawEstimatedActualCostMicros = Math.ceil(
    (safePromptTokens * config.inputPriceMicrosPer1M +
      safeBillableOutputTokens * config.outputPriceMicrosPer1M) /
      1_000_000
  );

  if (rawEstimatedActualCostMicros > reservedCostMicros) {
    anomalyReasons.push('ACTUAL_COST_EXCEEDED_RESERVED');
  }

  const costAnomalyFlag = anomalyReasons.length > 0;
  // If metadata was invalid/missing, fall back to at least reservedCostMicros; otherwise use the true unclipped actual cost
  const accountedCostMicros = anomalyReasons.includes('INVALID_TOKEN_COUNTS_IN_METADATA')
    ? Math.max(reservedCostMicros, rawEstimatedActualCostMicros)
    : Math.max(1, rawEstimatedActualCostMicros);

  return {
    verifiedUsage: {
      isVerifiedFromProvider: !anomalyReasons.includes('INVALID_TOKEN_COUNTS_IN_METADATA'),
      promptTokens: safePromptTokens,
      completionTokens: Math.max(0, completionTokens),
      thinkingTokens: Math.max(0, thinkingTokens),
      totalTokens: effectiveTotalTokens,
    },
    breakdown: {
      isAbsoluteBillingGuarantee: false,
      reservedCostMicros,
      rawEstimatedActualCostMicros,
      accountedCostMicros,
      costAnomalyFlag,
      anomalyReasons,
      circuitBreakerTripped: costAnomalyFlag,
    },
  };
}

export function validateAndSanitizeAssistantOutput(rawReply: unknown): {
  ok: boolean;
  sanitizedReply?: string;
  errorCode?: WiseBeeErrorCode;
  message?: string;
} {
  if (typeof rawReply !== 'string' || rawReply.trim() === '') {
    return {
      ok: false,
      errorCode: 'OUTPUT_GUARDRAIL_BLOCKED',
      message: 'Phản hồi từ mô hình trống hoặc không hợp lệ.',
    };
  }

  const normalized = rawReply.normalize('NFC').trim();

  if (/<script\b|<iframe\b|javascript:/i.test(normalized)) {
    return {
      ok: false,
      errorCode: 'OUTPUT_GUARDRAIL_BLOCKED',
      message: 'Phản hồi bị chặn do chứa thẻ mã lệnh không an toàn.',
    };
  }

  if (PHONE_REGEX.test(normalized) || EMAIL_REGEX.test(normalized)) {
    return {
      ok: false,
      errorCode: 'OUTPUT_GUARDRAIL_BLOCKED',
      message: 'Phản hồi bị chặn do chứa chuỗi giống thông tin liên hệ cá nhân.',
    };
  }

  const truncated =
    normalized.length > 1500 ? `${normalized.slice(0, 1497).trimEnd()}...` : normalized;

  return {
    ok: true,
    sanitizedReply: truncated,
  };
}
