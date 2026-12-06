// supabase/functions/wise-bee-assistant/contracts.ts
// Wise Bee Gemini V1 (R2-B1) — Request/Response Contracts, Error Taxonomy & Pilot Configuration
// Pure TypeScript module (zero remote URL imports) for both Deno Edge Runtime and Node.js Contract Tests.

export type WiseBeeRole = 'admin' | 'teacher' | 'student' | 'anonymous';

export type ReservationStatus =
  | 'RESERVED'
  | 'DISPATCHING'
  | 'COMMITTED'
  | 'RELEASED_PRE_DISPATCH'
  | 'PROVIDER_REJECTED_UNBILLED'
  | 'UNCONFIRMED_CONSUMED';

export type FinalizeOutcome =
  | 'COMMIT'
  | 'RELEASE_PRE_DISPATCH'
  | 'PROVIDER_REJECTED_UNBILLED'
  | 'UNCONFIRMED_CONSUMED';

export type WiseBeeErrorCode =
  | 'METHOD_NOT_ALLOWED'
  | 'CORS_ORIGIN_FORBIDDEN'
  | 'FEATURE_DISABLED'
  | 'CIRCUIT_BREAKER_TRIPPED'
  | 'AUTH_REQUIRED'
  | 'INVALID_TOKEN'
  | 'PROFILE_NOT_FOUND'
  | 'ACCOUNT_DISABLED'
  | 'FORBIDDEN_ROLE'
  | 'STUDENT_PILOT_DISABLED'
  | 'ROLE_SPOOFING_DETECTED'
  | 'INVALID_JSON_BODY'
  | 'INVALID_REQUEST_ID'
  | 'INVALID_TIMESTAMP'
  | 'EXPIRED_OR_SKEWED_REQUEST_TIMESTAMP'
  | 'UNVERIFIED_TIMESTAMP_SIGNATURE'
  | 'EMPTY_QUESTION'
  | 'QUESTION_TOO_LONG'
  | 'PAYLOAD_BYTES_EXCEEDED'
  | 'ESTIMATED_TOKEN_CAP_EXCEEDED'
  | 'UNSUPPORTED_LESSON_CONTEXT'
  | 'TOOL_CALLING_FORBIDDEN'
  | 'PII_DETECTED_IN_INPUT'
  | 'PROMPT_INJECTION_BLOCKED'
  | 'HOMEWORK_CHEATING_BLOCKED'
  | 'DUPLICATE_IN_FLIGHT'
  | 'ALREADY_PROCESSED_REQUEST_ID'
  | 'CONCURRENT_LIMIT_EXCEEDED'
  | 'USER_DAILY_QUOTA_EXCEEDED'
  | 'GLOBAL_DAILY_REQUEST_CAP_EXCEEDED'
  | 'GLOBAL_DAILY_COST_CAP_EXCEEDED'
  | 'DISPATCH_STATE_CONFLICT'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_PROVIDER_ERROR'
  | 'OUTPUT_GUARDRAIL_BLOCKED'
  | 'COST_ANOMALY_CIRCUIT_TRIPPED'
  | 'INTERNAL_ERROR';

export interface WiseBeeAssistantConfig {
  id: 1;
  wiseBeeEnabled: boolean;
  productionGateEnabled: boolean;
  circuitBreakerTripped: boolean;
  circuitBreakerReason: string | null;
  allowAdmin: boolean;
  allowTeacher: boolean;
  allowStudent: boolean;
  adminDailyLimit: number;
  teacherDailyLimit: number;
  studentDailyLimit: number;
  maxConcurrentPerUser: number;
  reservationLeaseSeconds: number;
  requestValidityWindowMs: number;
  maxClockSkewFutureMs: number;
  idempotencyRetentionDays: number;
  requireServerSignedTimestampAfterCleanup: boolean;
  allowedModelId: 'gemini-2.5-flash-lite' | 'gemini-2.5-flash';
  maxInputChars: number;
  maxInputUtf8Bytes: number;
  maxPayloadUtf8Bytes: number;
  maxSystemAndFramingTokensCap: number;
  maxUserInputTokensCap: number;
  maxTotalInputTokensCap: number;
  maxOutputTokensCap: number;
  maxThinkingTokensCap: number;
  inputPriceMicrosPer1M: number;
  outputPriceMicrosPer1M: number;
  costSafetyMultiplierPct: number;
  minReservedCostMicros: number;
  dailyGlobalRequestCap: number;
  dailyGlobalCostCapMicros: number;
  currentQuotaDate: string; // YYYY-MM-DD in Asia/Ho_Chi_Minh
  dailyGlobalRequestsUsed: number;
  dailyGlobalCostMicrosUsed: number;
}

export const MAX_CONVERSATION_HISTORY_TURNS = 4;

export interface WiseBeeConversationTurn {
  sender: 'user' | 'assistant';
  text: string;
}

export interface WiseBeeRequestPayload {
  requestId: string;
  requestIssuedAt: string; // ISO-8601 timestamp or numeric epoch string
  requestSignature?: string; // Optional server-issued HMAC signature binding (userId, requestId, requestIssuedAt)
  question: string;
  lessonId?: string;
  intentChipId?: string;
  conversationHistory?: WiseBeeConversationTurn[];
  // Security test fields: if a client tries to send userId or role in body, server detects/ignores or rejects spoofing
  userId?: unknown;
  role?: unknown;
  tools?: unknown;
  functionDeclarations?: unknown;
}

export interface VerifiedCallerContext {
  callerId: string;
  callerRole: 'admin' | 'teacher' | 'student';
  isDisabled: false;
}

export interface EstimatedTokenProjection {
  isEstimateOnly: true;
  normalizedCharCount: number;
  questionUtf8Bytes: number;
  totalPayloadUtf8Bytes: number;
  estimatedUserInputTokensUpperBound: number;
  estimatedSystemAndFramingTokensUpperBound: number;
  estimatedTotalInputTokensUpperBound: number;
  maxOutputTokensCap: number;
  maxThinkingTokensCap: number;
  rawProjectedMaxCostMicros: number;
  reservedCostMicros: number;
}

export interface VerifiedProviderTokenUsage {
  isVerifiedFromProvider: boolean;
  promptTokens: number;
  completionTokens: number;
  thinkingTokens: number;
  totalTokens: number;
}

export interface CostAccountingBreakdown {
  /**
   * HONESTY NOTE:
   * Database cost figures are application-layer estimates based on configured token prices.
   * They do NOT guarantee an absolute ceiling on the Google Cloud Billing invoice.
   */
  isAbsoluteBillingGuarantee: false;
  reservedCostMicros: number;
  rawEstimatedActualCostMicros: number;
  accountedCostMicros: number;
  costAnomalyFlag: boolean;
  anomalyReasons: string[];
  circuitBreakerTripped: boolean;
}

export interface WiseBeeSuccessResponse {
  ok: true;
  requestId: string;
  reservationId: string;
  mode: 'mock_r2_b1' | 'gemini_live';
  reply: string;
  followUpSuggestions: string[];
  quota: {
    quotaDate: string;
    dailyLimit: number;
    dailyUsed: number;
    dailyRemaining: number;
  };
  accounting: {
    isAbsoluteBillingGuarantee: false;
    reservedCostMicros: number;
    rawEstimatedActualCostMicros: number;
    accountedCostMicros: number;
  };
}

export interface WiseBeeErrorResponse {
  ok: false;
  requestId: string | null;
  errorCode: WiseBeeErrorCode;
  message: string;
  retryable: boolean;
}

export const DEFAULT_PILOT_CONFIG: Readonly<WiseBeeAssistantConfig> = Object.freeze({
  id: 1,
  wiseBeeEnabled: false, // Fail-closed by default
  productionGateEnabled: false, // Production Feature Gate OFF by default
  circuitBreakerTripped: false,
  circuitBreakerReason: null,
  allowAdmin: true,
  allowTeacher: true,
  allowStudent: false, // Student Mode OFF in Pilot
  adminDailyLimit: 20, // 20 questions/day for Admin
  teacherDailyLimit: 10, // 10 questions/day for Teacher
  studentDailyLimit: 0, // 0 questions/day for Student
  maxConcurrentPerUser: 1,
  reservationLeaseSeconds: 20,
  requestValidityWindowMs: 5 * 60 * 1000, // 5 minutes
  maxClockSkewFutureMs: 60 * 1000, // +1 minute clock skew tolerance
  idempotencyRetentionDays: 7, // 7 days retention in DB
  requireServerSignedTimestampAfterCleanup: false,
  allowedModelId: 'gemini-2.5-flash-lite',
  maxInputChars: 300,
  maxInputUtf8Bytes: 900,
  maxPayloadUtf8Bytes: 3600,
  maxSystemAndFramingTokensCap: 1100,
  maxUserInputTokensCap: 900,
  maxTotalInputTokensCap: 2000,
  maxOutputTokensCap: 320,
  maxThinkingTokensCap: 0, // Thinking tokens must be disabled (thinkingBudget: 0)
  inputPriceMicrosPer1M: 300000, // $0.30 / 1M input tokens (conservative upper tier)
  outputPriceMicrosPer1M: 2500000, // $2.50 / 1M output tokens (conservative upper tier)
  costSafetyMultiplierPct: 150, // 1.5x safety margin
  minReservedCostMicros: 2000, // Minimum $0.0020 reserved per call
  dailyGlobalRequestCap: 50, // 50 questions/day globally across Pilot
  dailyGlobalCostCapMicros: 100000, // 100,000 micro-USD ($0.10/day) application-layer cap
  currentQuotaDate: '2026-11-05',
  dailyGlobalRequestsUsed: 0,
  dailyGlobalCostMicrosUsed: 0,
});

export function createDefaultPilotConfig(
  overrides: Partial<WiseBeeAssistantConfig> = {}
): WiseBeeAssistantConfig {
  return {
    ...DEFAULT_PILOT_CONFIG,
    ...overrides,
  };
}

/**
 * Phase 1 Production-Ready Config (Fail-Closed by default: gates OFF).
 * Enables Student (5/day), Teacher (20/day), Admin (30/day) and RAM-only 4-turn history caps.
 */
export const DEFAULT_PHASE1_CONFIG: Readonly<WiseBeeAssistantConfig> = Object.freeze({
  ...DEFAULT_PILOT_CONFIG,
  allowAdmin: true,
  allowTeacher: true,
  allowStudent: true,
  adminDailyLimit: 30,
  teacherDailyLimit: 20,
  studentDailyLimit: 5,
  maxPayloadUtf8Bytes: 6400,
  maxUserInputTokensCap: 2400,
  maxTotalInputTokensCap: 3500,
  minReservedCostMicros: 2800,
});

export function createPhase1Config(
  overrides: Partial<WiseBeeAssistantConfig> = {}
): WiseBeeAssistantConfig {
  return {
    ...DEFAULT_PHASE1_CONFIG,
    ...overrides,
  };
}

export const ALLOWED_WISE_BEE_MODELS: ReadonlyArray<WiseBeeAssistantConfig['allowedModelId']> =
  Object.freeze(['gemini-2.5-flash-lite', 'gemini-2.5-flash']);

export function resolveAllowedModelId(
  rawModelId: unknown,
  fallback: WiseBeeAssistantConfig['allowedModelId'] = 'gemini-2.5-flash-lite'
): WiseBeeAssistantConfig['allowedModelId'] {
  if (typeof rawModelId === 'string') {
    const trimmed = rawModelId.trim();
    if (
      ALLOWED_WISE_BEE_MODELS.includes(
        trimmed as WiseBeeAssistantConfig['allowedModelId']
      )
    ) {
      return trimmed as WiseBeeAssistantConfig['allowedModelId'];
    }
  }
  return fallback;
}

export function buildRuntimeConfigFromDbRow(
  dbRow: Record<string, unknown>,
  envWiseBeeEnabled: boolean,
  envPilotGateEnabled: boolean,
  nowMs: number = Date.now()
): WiseBeeAssistantConfig {
  const base = createPhase1Config({
    currentQuotaDate: formatVietnamQuotaDate(nowMs),
  });

  // Strict Dual Fail-Closed Gate: BOTH DB flags AND Edge Function env flags must be true
  const dbEnabled = dbRow.wise_bee_enabled === true;
  const dbPilotGate = dbRow.production_gate_enabled === true;

  return {
    ...base,
    wiseBeeEnabled: dbEnabled && envWiseBeeEnabled,
    productionGateEnabled: dbPilotGate && envPilotGateEnabled,
    circuitBreakerTripped: dbRow.circuit_breaker_tripped === true,
    circuitBreakerReason:
      typeof dbRow.circuit_breaker_reason === 'string' ? dbRow.circuit_breaker_reason : null,
    allowAdmin: dbRow.allow_admin === true,
    allowTeacher: dbRow.allow_teacher === true,
    allowStudent: dbRow.allow_student === true,
    adminDailyLimit: Number(dbRow.admin_daily_limit ?? base.adminDailyLimit),
    teacherDailyLimit: Number(dbRow.teacher_daily_limit ?? base.teacherDailyLimit),
    studentDailyLimit: Number(dbRow.student_daily_limit ?? base.studentDailyLimit),
    maxConcurrentPerUser: Number(dbRow.max_concurrent_per_user ?? base.maxConcurrentPerUser),
    reservationLeaseSeconds: Number(dbRow.reservation_lease_seconds ?? base.reservationLeaseSeconds),
    idempotencyRetentionDays: Number(
      dbRow.idempotency_retention_days ?? base.idempotencyRetentionDays
    ),
    allowedModelId: resolveAllowedModelId(dbRow.allowed_model_id, base.allowedModelId),
    maxInputChars: Number(dbRow.max_input_chars ?? base.maxInputChars),
    maxInputUtf8Bytes: Number(dbRow.max_input_utf8_bytes ?? base.maxInputUtf8Bytes),
    maxPayloadUtf8Bytes: Number(dbRow.max_payload_utf8_bytes ?? base.maxPayloadUtf8Bytes),
    maxSystemAndFramingTokensCap: Number(
      dbRow.max_system_and_framing_tokens_cap ?? base.maxSystemAndFramingTokensCap
    ),
    maxUserInputTokensCap: Number(
      dbRow.max_user_input_tokens_cap ?? base.maxUserInputTokensCap
    ),
    maxTotalInputTokensCap: Number(
      dbRow.max_total_input_tokens_cap ?? base.maxTotalInputTokensCap
    ),
    maxOutputTokensCap: Number(dbRow.max_output_tokens_cap ?? base.maxOutputTokensCap),
    maxThinkingTokensCap: Number(dbRow.max_thinking_tokens_cap ?? base.maxThinkingTokensCap),
    inputPriceMicrosPer1M: Number(
      dbRow.input_price_micros_per_1m ?? base.inputPriceMicrosPer1M
    ),
    outputPriceMicrosPer1M: Number(
      dbRow.output_price_micros_per_1m ?? base.outputPriceMicrosPer1M
    ),
    costSafetyMultiplierPct: Number(
      dbRow.cost_safety_multiplier_pct ?? base.costSafetyMultiplierPct
    ),
    minReservedCostMicros: Number(
      dbRow.min_reserved_cost_micros ?? base.minReservedCostMicros
    ),
    dailyGlobalRequestCap: Number(
      dbRow.daily_global_request_cap ?? base.dailyGlobalRequestCap
    ),
    dailyGlobalCostCapMicros: Number(
      dbRow.daily_global_cost_cap_micros ?? base.dailyGlobalCostCapMicros
    ),
    currentQuotaDate:
      typeof dbRow.current_quota_date === 'string'
        ? dbRow.current_quota_date
        : base.currentQuotaDate,
    dailyGlobalRequestsUsed: Number(dbRow.daily_global_requests_used ?? 0),
    dailyGlobalCostMicrosUsed: Number(dbRow.daily_global_cost_micros_used ?? 0),
  };
}

export function formatVietnamQuotaDate(nowMs: number = Date.now()): string {
  // Asia/Ho_Chi_Minh is UTC+7 year-round (no DST)
  const vnTimeMs = nowMs + 7 * 60 * 60 * 1000;
  const vnDate = new Date(vnTimeMs);
  const year = vnDate.getUTCFullYear();
  const month = String(vnDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(vnDate.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

