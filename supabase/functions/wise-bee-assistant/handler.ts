// supabase/functions/wise-bee-assistant/handler.ts
// Wise Bee Gemini V1 (R2-B3A) — Edge Function Request Orchestrator (Mock Provider Only, Zero Chat Logging)
// Pure TypeScript module (zero remote URL imports) for both Deno Edge Runtime and Node.js Contract Tests.

import {
  authorizeVerifiedCallerProfile,
  inspectBearerTokenPreAuth,
  verifyCallerJwtOnly,
} from './auth.ts';
import type {
  CallerAuthVerificationClient,
  ServerProfileDirectory,
} from './auth.ts';
import { buildRuntimeConfigFromDbRow } from './contracts.ts';
import type {
  WiseBeeAssistantConfig,
  WiseBeeErrorCode,
  WiseBeeErrorResponse,
  WiseBeeSuccessResponse,
} from './contracts.ts';
import {
  evaluateProviderUsageAndCost,
  validateAndProjectInput,
  validateAndSanitizeAssistantOutput,
} from './guardrails.ts';
import type { WiseBeeAiProvider } from './mockProvider.ts';
import { PostgresRpcWiseBeeQuotaStore } from './stateMachine.ts';
import type {
  MarkDispatchingResult,
  WiseBeeQuotaStore,
  WiseBeeRpcClient,
} from './stateMachine.ts';

export const MAX_RAW_REQUEST_BODY_BYTES = 16_384;

export const BASE_CORS_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  Vary: 'Origin',
});

export interface CorsEvaluationResult {
  allowed: boolean;
  origin: string | null;
  headers: Record<string, string>;
}

/**
 * Normalizes a comma-separated CORS allowlist string into exact HTTP/HTTPS origins.
 * Rejects wildcards (`*`), paths, credentials, query strings, and malformed entries (fail-closed).
 */
export function parseAllowedOrigins(rawValue: string | null | undefined): string[] {
  if (!rawValue || typeof rawValue !== 'string') {
    return [];
  }

  const normalized = new Set<string>();
  for (const part of rawValue.split(',')) {
    const trimmed = part.trim().replace(/\/+$/, '');
    if (!trimmed || trimmed === '*') continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (parsed.username || parsed.password) continue;
      if (parsed.pathname !== '/' && parsed.pathname !== '') continue;
      if (parsed.search || parsed.hash) continue;
      normalized.add(parsed.origin);
    } catch {
      // Ignore malformed origin entry (fail-closed)
    }
  }

  return Array.from(normalized);
}

/**
 * Evaluates browser CORS policy using an explicit origin allowlist (fail-closed).
 * - Never emits `Access-Control-Allow-Origin: *`.
 * - Rejects any request carrying an `Origin` header not explicitly present in `allowedOrigins`.
 * - Rejects `OPTIONS` preflight requests lacking an allowed `Origin`.
 */
export function evaluateCorsPolicy(
  originHeader: string | null,
  allowedOrigins?: readonly string[],
  options: { isPreflight?: boolean; requireOriginHeader?: boolean } = {}
): CorsEvaluationResult {
  const baseHeaders: Record<string, string> = { ...BASE_CORS_HEADERS };
  const normalizedAllowlist = new Set<string>();

  if (Array.isArray(allowedOrigins)) {
    for (const candidate of allowedOrigins) {
      for (const valid of parseAllowedOrigins(candidate)) {
        normalizedAllowlist.add(valid);
      }
    }
  }

  const rawOrigin = typeof originHeader === 'string' ? originHeader.trim() : '';
  if (!rawOrigin) {
    if (options.isPreflight || options.requireOriginHeader) {
      return { allowed: false, origin: null, headers: baseHeaders };
    }
    return { allowed: true, origin: null, headers: baseHeaders };
  }

  const normalizedOrigins = parseAllowedOrigins(rawOrigin);
  if (normalizedOrigins.length !== 1) {
    return { allowed: false, origin: rawOrigin, headers: baseHeaders };
  }

  const exactOrigin = normalizedOrigins[0];
  if (normalizedAllowlist.size === 0 || !normalizedAllowlist.has(exactOrigin)) {
    return { allowed: false, origin: exactOrigin, headers: baseHeaders };
  }

  return {
    allowed: true,
    origin: exactOrigin,
    headers: {
      ...baseHeaders,
      'Access-Control-Allow-Origin': exactOrigin,
    },
  };
}

export interface OperationalTelemetryLogEntry {
  event: 'wise_bee_assist_completed' | 'wise_bee_assist_rejected';
  requestId: string | null;
  reservationId: string | null;
  callerRole: 'admin' | 'teacher' | 'student' | 'unverified';
  lessonId: string | null;
  httpStatus: number;
  outcomeStatus: string;
  errorCode: string | null;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  thinkingTokens: number;
  reservedCostMicros: number;
  rawEstimatedActualCostMicros: number;
  accountedCostMicros: number;
  costAnomalyFlag: boolean;
}

export interface QuotaStoreLoaderSuccess {
  ok: true;
  quotaStore: WiseBeeQuotaStore;
}

export interface QuotaStoreLoaderFailure {
  ok: false;
  httpStatus: 500 | 503;
  errorCode: WiseBeeErrorCode;
  message: string;
}

export type QuotaStoreLoaderResult = QuotaStoreLoaderSuccess | QuotaStoreLoaderFailure;

export interface WiseBeeHandlerDependencies {
  authClient: CallerAuthVerificationClient;
  profileDirectory: ServerProfileDirectory;
  quotaStore?: WiseBeeQuotaStore;
  loadQuotaStoreAfterAuth?: () => Promise<QuotaStoreLoaderResult>;
  aiProvider: WiseBeeAiProvider;
  allowedOrigins?: readonly string[];
  requireOriginHeader?: boolean;
  requireStrictJwtStructure?: boolean;
  maxRawBodyBytes?: number;
  nowMs?: () => number;
  preDispatchCheck?: (reservationId: string) => Promise<{ ok: boolean; reason?: string }>;
  telemetryLogger?: (entry: OperationalTelemetryLogEntry) => void;
}

export type RawBodyJsonParseResult =
  | {
      ok: true;
      body: Record<string, unknown>;
      rawByteLength: number;
    }
  | {
      ok: false;
      httpStatus: 400 | 413;
      errorCode: 'INVALID_JSON_BODY' | 'PAYLOAD_BYTES_EXCEEDED';
      message: string;
    };

async function cancelRequestBodySafely(req: Request): Promise<void> {
  try {
    if (req.body && !req.bodyUsed) {
      await req.body.cancel();
    }
  } catch {
    // Ignore stream cancellation errors
  }
}

function isJsonContentType(contentTypeHeader: string | null): boolean {
  if (!contentTypeHeader || typeof contentTypeHeader !== 'string') {
    return false;
  }
  const mediaType = contentTypeHeader.split(';')[0]?.trim().toLowerCase() ?? '';
  return mediaType === 'application/json';
}

/**
 * Enforces `Content-Type: application/json` and a hard raw HTTP body byte limit
 * (default 16,384 bytes) BEFORE full JSON parsing.
 *
 * - Rejects oversized `Content-Length` immediately without reading the body stream.
 * - Streams chunked/unknown-length bodies via `ReadableStreamDefaultReader` and cancels
 *   the stream immediately as soon as cumulative bytes exceed `maxBytes`.
 * - Never logs request body content.
 */
export async function readAndParseJsonBodyWithLimit(
  req: Request,
  maxBytes: number = MAX_RAW_REQUEST_BODY_BYTES
): Promise<RawBodyJsonParseResult> {
  if (!isJsonContentType(req.headers.get('content-type'))) {
    await cancelRequestBodySafely(req);
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INVALID_JSON_BODY',
      message: 'Yêu cầu header Content-Type phải là application/json.',
    };
  }

  const rawContentLength = req.headers.get('content-length');
  if (rawContentLength !== null && rawContentLength.trim() !== '') {
    const trimmedLen = rawContentLength.trim();
    if (!/^\d+$/.test(trimmedLen)) {
      await cancelRequestBodySafely(req);
      return {
        ok: false,
        httpStatus: 400,
        errorCode: 'INVALID_JSON_BODY',
        message: 'Header Content-Length không hợp lệ.',
      };
    }
    const declaredBytes = Number(trimmedLen);
    if (!Number.isSafeInteger(declaredBytes) || declaredBytes > maxBytes) {
      await cancelRequestBodySafely(req);
      return {
        ok: false,
        httpStatus: 413,
        errorCode: 'PAYLOAD_BYTES_EXCEEDED',
        message: `Dung lượng dữ liệu gửi lên vượt quá giới hạn ${maxBytes} bytes.`,
      };
    }
  }

  if (!req.body) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INVALID_JSON_BODY',
      message: 'Dữ liệu gửi lên không đúng định dạng JSON.',
    };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore stream cancellation error
        }
        return {
          ok: false,
          httpStatus: 413,
          errorCode: 'PAYLOAD_BYTES_EXCEEDED',
          message: `Dung lượng dữ liệu gửi lên vượt quá giới hạn ${maxBytes} bytes.`,
        };
      }
      chunks.push(value);
    }
  } catch {
    try {
      await reader.cancel();
    } catch {
      // Ignore stream cancellation error
    }
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INVALID_JSON_BODY',
      message: 'Không thể đọc dữ liệu yêu cầu.',
    };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release error
    }
  }

  if (totalBytes === 0) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INVALID_JSON_BODY',
      message: 'Dữ liệu gửi lên không đúng định dạng JSON.',
    };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let decodedText: string;
  try {
    decodedText = new TextDecoder('utf-8', { fatal: true }).decode(combined);
  } catch {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INVALID_JSON_BODY',
      message: 'Dữ liệu gửi lên không phải mã hóa UTF-8 hợp lệ.',
    };
  }

  try {
    const parsed = JSON.parse(decodedText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        httpStatus: 400,
        errorCode: 'INVALID_JSON_BODY',
        message: 'Dữ liệu gửi lên không đúng định dạng JSON.',
      };
    }
    return {
      ok: true,
      body: parsed as Record<string, unknown>,
      rawByteLength: totalBytes,
    };
  } catch {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INVALID_JSON_BODY',
      message: 'Dữ liệu gửi lên không đúng định dạng JSON.',
    };
  }
}

function jsonErrorResponse(
  httpStatus: number,
  requestId: string | null,
  errorCode: WiseBeeErrorCode,
  message: string,
  retryable = false,
  corsHeaders: Record<string, string> = { ...BASE_CORS_HEADERS }
): Response {
  const payload: WiseBeeErrorResponse = {
    ok: false,
    requestId,
    errorCode,
    message,
    retryable,
  };
  return new Response(JSON.stringify(payload), {
    status: httpStatus,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function handleWiseBeeAssistantRequest(
  req: Request,
  deps: WiseBeeHandlerDependencies
): Promise<Response> {
  const startMs = deps.nowMs ? deps.nowMs() : Date.now();
  const emitLog = (
    partial: Partial<OperationalTelemetryLogEntry> & { httpStatus: number; outcomeStatus: string }
  ) => {
    if (!deps.telemetryLogger) return;
    const now = deps.nowMs ? deps.nowMs() : Date.now();
    deps.telemetryLogger({
      event: partial.httpStatus === 200 ? 'wise_bee_assist_completed' : 'wise_bee_assist_rejected',
      requestId: partial.requestId ?? null,
      reservationId: partial.reservationId ?? null,
      callerRole: partial.callerRole ?? 'unverified',
      lessonId: partial.lessonId ?? null,
      httpStatus: partial.httpStatus,
      outcomeStatus: partial.outcomeStatus,
      errorCode: partial.errorCode ?? null,
      latencyMs: Math.max(0, now - startMs),
      promptTokens: partial.promptTokens ?? 0,
      completionTokens: partial.completionTokens ?? 0,
      thinkingTokens: partial.thinkingTokens ?? 0,
      reservedCostMicros: partial.reservedCostMicros ?? 0,
      rawEstimatedActualCostMicros: partial.rawEstimatedActualCostMicros ?? 0,
      accountedCostMicros: partial.accountedCostMicros ?? 0,
      costAnomalyFlag: partial.costAnomalyFlag ?? false,
    });
  };

  // 0. Strict Allowlist CORS Check (Fail-Closed: never emits wildcard `*`)
  const corsDecision = evaluateCorsPolicy(req.headers.get('origin'), deps.allowedOrigins, {
    isPreflight: req.method === 'OPTIONS',
    requireOriginHeader: deps.requireOriginHeader === true,
  });

  if (!corsDecision.allowed) {
    emitLog({
      httpStatus: 403,
      outcomeStatus: 'REJECTED_CORS_ORIGIN',
      errorCode: 'CORS_ORIGIN_FORBIDDEN',
    });
    return jsonErrorResponse(
      403,
      null,
      'CORS_ORIGIN_FORBIDDEN',
      'Nguồn truy cập (Origin) không nằm trong danh sách cho phép.',
      false,
      corsDecision.headers
    );
  }

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsDecision.headers });
  }

  const respondError = (
    httpStatus: number,
    requestId: string | null,
    errorCode: WiseBeeErrorCode,
    message: string,
    retryable = false
  ): Response => jsonErrorResponse(httpStatus, requestId, errorCode, message, retryable, corsDecision.headers);

  if (req.method !== 'POST') {
    await cancelRequestBodySafely(req);
    emitLog({
      httpStatus: 405,
      outcomeStatus: 'REJECTED_METHOD',
      errorCode: 'METHOD_NOT_ALLOWED',
    });
    return respondError(
      405,
      null,
      'METHOD_NOT_ALLOWED',
      'Chỉ chấp nhận phương thức POST.'
    );
  }

  const strictJwt = deps.requireStrictJwtStructure === true;

  // 1. Pre-Auth Bearer Check (Zero I/O, Zero Body Read, Zero service_role DB)
  const preAuthCheck = inspectBearerTokenPreAuth(req, {
    requireStrictJwtStructure: strictJwt,
  });
  if (!preAuthCheck.ok) {
    await cancelRequestBodySafely(req);
    emitLog({
      httpStatus: preAuthCheck.httpStatus,
      outcomeStatus: 'REJECTED_PRE_AUTH_BEARER',
      errorCode: preAuthCheck.errorCode,
    });
    return respondError(
      preAuthCheck.httpStatus,
      null,
      preAuthCheck.errorCode,
      preAuthCheck.message
    );
  }

  // 2. Enforce Content-Type & Hard Raw HTTP Body Size Limit (<= 16 KB) BEFORE full JSON parse & DB
  const bodyResult = await readAndParseJsonBodyWithLimit(
    req,
    deps.maxRawBodyBytes ?? MAX_RAW_REQUEST_BODY_BYTES
  );
  if (!bodyResult.ok) {
    emitLog({
      httpStatus: bodyResult.httpStatus,
      outcomeStatus:
        bodyResult.httpStatus === 413 ? 'REJECTED_RAW_BODY_TOO_LARGE' : 'REJECTED_INVALID_JSON',
      errorCode: bodyResult.errorCode,
    });
    return respondError(
      bodyResult.httpStatus,
      null,
      bodyResult.errorCode,
      bodyResult.message
    );
  }

  const rawBody = bodyResult.body;
  const candidateReqId =
    typeof rawBody.requestId === 'string'
      ? rawBody.requestId
      : typeof rawBody.request_id === 'string'
        ? rawBody.request_id
        : null;

  // 3. Server-Side JWT Authentication via Supabase Auth ANON client (Zero service_role DB before auth)
  const jwtAuthResult = await verifyCallerJwtOnly(req, deps.authClient, {
    requireStrictJwtStructure: strictJwt,
  });
  if (!jwtAuthResult.ok) {
    emitLog({
      requestId: candidateReqId,
      httpStatus: jwtAuthResult.httpStatus,
      outcomeStatus: 'REJECTED_AUTH_JWT',
      errorCode: jwtAuthResult.errorCode,
    });
    return respondError(
      jwtAuthResult.httpStatus,
      candidateReqId,
      jwtAuthResult.errorCode,
      jwtAuthResult.message
    );
  }

  // 4. ONLY AFTER JWT VERIFICATION: Load authoritative DB config via service_role & check Fail-Closed Gates
  let activeQuotaStore: WiseBeeQuotaStore;
  if (deps.loadQuotaStoreAfterAuth) {
    let loadedStore: QuotaStoreLoaderResult;
    try {
      loadedStore = await deps.loadQuotaStoreAfterAuth();
    } catch (_loadErr) {
      emitLog({
        requestId: candidateReqId,
        httpStatus: 503,
        outcomeStatus: 'REJECTED_RUNTIME_CONFIG_LOAD_ERROR',
        errorCode: 'FEATURE_DISABLED',
      });
      return respondError(
        503,
        candidateReqId,
        'FEATURE_DISABLED',
        'Lỗi kết nối khi nạp cấu hình vận hành Ong Thông Thái (Fail-Closed).'
      );
    }

    if (!loadedStore.ok) {
      emitLog({
        requestId: candidateReqId,
        httpStatus: loadedStore.httpStatus,
        outcomeStatus: 'REJECTED_RUNTIME_CONFIG_UNAVAILABLE',
        errorCode: loadedStore.errorCode,
      });
      return respondError(
        loadedStore.httpStatus,
        candidateReqId,
        loadedStore.errorCode,
        loadedStore.message
      );
    }
    activeQuotaStore = loadedStore.quotaStore;
  } else if (deps.quotaStore) {
    activeQuotaStore = deps.quotaStore;
  } else {
    emitLog({
      requestId: candidateReqId,
      httpStatus: 500,
      outcomeStatus: 'REJECTED_MISSING_QUOTA_STORE',
      errorCode: 'INTERNAL_ERROR',
    });
    return respondError(
      500,
      candidateReqId,
      'INTERNAL_ERROR',
      'Cấu hình máy chủ chưa sẵn sàng (Fail-Closed).'
    );
  }

  const config = activeQuotaStore.getConfig();

  if (config.circuitBreakerTripped) {
    emitLog({
      requestId: candidateReqId,
      httpStatus: 503,
      outcomeStatus: 'REJECTED_CIRCUIT_BREAKER',
      errorCode: 'CIRCUIT_BREAKER_TRIPPED',
    });
    return respondError(
      503,
      candidateReqId,
      'CIRCUIT_BREAKER_TRIPPED',
      'Trợ lý Ong Thông Thái đã tự động tạm ngưng do phát hiện bất thường về dự toán chi phí/token.'
    );
  }

  if (!config.wiseBeeEnabled || !config.productionGateEnabled) {
    emitLog({
      requestId: candidateReqId,
      httpStatus: 503,
      outcomeStatus: 'REJECTED_FEATURE_DISABLED',
      errorCode: 'FEATURE_DISABLED',
    });
    return respondError(
      503,
      candidateReqId,
      'FEATURE_DISABLED',
      'Tính năng Trợ lý Ong Thông Thái hiện đang tắt.'
    );
  }

  // 5. Server-Side Profile Authorization & Anti-Spoofing (Never trusts client userId/role)
  const authResult = await authorizeVerifiedCallerProfile(
    req,
    rawBody,
    jwtAuthResult.callerId,
    deps.profileDirectory,
    config
  );

  if (!authResult.ok) {
    emitLog({
      requestId: candidateReqId,
      httpStatus: authResult.httpStatus,
      outcomeStatus: 'REJECTED_AUTH',
      errorCode: authResult.errorCode,
    });
    return respondError(
      authResult.httpStatus,
      candidateReqId,
      authResult.errorCode,
      authResult.message
    );
  }

  const caller = authResult.context;

  // 6. Input Guardrails & Conservative Upper-Bound Token/Cost Projection
  const currentNowMs = deps.nowMs ? deps.nowMs() : Date.now();
  const validation = validateAndProjectInput(rawBody, config, currentNowMs);
  if (!validation.ok) {
    emitLog({
      requestId: candidateReqId,
      callerRole: caller.callerRole,
      httpStatus: validation.httpStatus,
      outcomeStatus: 'REJECTED_INPUT_GUARDRAIL',
      errorCode: validation.errorCode,
    });
    return respondError(
      validation.httpStatus,
      candidateReqId,
      validation.errorCode,
      validation.message
    );
  }

  const requestSignature =
    typeof rawBody.requestSignature === 'string'
      ? rawBody.requestSignature
      : req.headers.get('x-wise-bee-request-sig') ?? undefined;

  // 7. Atomic Quota Reservation (`RESERVED` state)
  const reserveResult = await activeQuotaStore.ReserveQuota({
    caller,
    requestId: validation.requestId,
    requestIssuedAtMs: validation.requestIssuedAtMs,
    requestSignature,
    estimatedUserInputTokensUpperBound: validation.projection.estimatedUserInputTokensUpperBound,
    reservedCostMicros: validation.projection.reservedCostMicros,
    nowMs: currentNowMs,
  });

  if (!reserveResult.allowed || !reserveResult.reservation) {
    const errCode = reserveResult.errorCode ?? 'INTERNAL_ERROR';
    emitLog({
      requestId: validation.requestId,
      callerRole: caller.callerRole,
      lessonId: validation.lessonId,
      httpStatus: reserveResult.httpStatus,
      outcomeStatus: 'REJECTED_QUOTA_OR_REPLAY',
      errorCode: errCode,
    });
    return respondError(
      reserveResult.httpStatus,
      validation.requestId,
      errCode,
      reserveResult.message ?? 'Không thể cấp phát lượt hỏi lúc này.',
      reserveResult.httpStatus === 429
    );
  }

  const reservation = reserveResult.reservation;

  // 8. Optional Pre-Dispatch Check (Before MarkDispatching is called)
  if (deps.preDispatchCheck) {
    const preCheck = await deps.preDispatchCheck(reservation.reservationId);
    if (!preCheck.ok) {
      let finalizeFailed = false;
      try {
        await activeQuotaStore.FinalizeReservation({
          callerId: caller.callerId,
          reservationId: reservation.reservationId,
          outcome: 'RELEASE_PRE_DISPATCH',
          errorCode: preCheck.reason ?? 'PRE_DISPATCH_ABORT',
          nowMs: deps.nowMs ? deps.nowMs() : Date.now(),
        });
      } catch (_finErr) {
        finalizeFailed = true;
      }
      emitLog({
        requestId: validation.requestId,
        reservationId: reservation.reservationId,
        callerRole: caller.callerRole,
        lessonId: validation.lessonId,
        httpStatus: finalizeFailed ? 503 : 500,
        outcomeStatus: finalizeFailed
          ? 'FINALIZE_PRE_DISPATCH_ERROR_FAIL_CLOSED'
          : 'RELEASED_PRE_DISPATCH',
        errorCode: 'INTERNAL_ERROR',
        reservedCostMicros: reservation.reservedCostMicros,
      });
      return respondError(
        finalizeFailed ? 503 : 500,
        validation.requestId,
        'INTERNAL_ERROR',
        finalizeFailed
          ? 'Không thể hoàn tất giải phóng phiên giữ chỗ do lỗi cơ sở dữ liệu (Fail-Closed).'
          : 'Đã hủy yêu cầu an toàn trước khi gửi tới nhà cung cấp AI.',
        !finalizeFailed
      );
    }
  }

  // 9. Durable Transition `RESERVED -> DISPATCHING` BEFORE calling AI Provider
  let markRes: MarkDispatchingResult;
  try {
    markRes = await activeQuotaStore.MarkDispatching({
      callerId: caller.callerId,
      reservationId: reservation.reservationId,
      nowMs: deps.nowMs ? deps.nowMs() : Date.now(),
    });
  } catch (_markErr) {
    markRes = {
      ok: false,
      errorCode: 'DISPATCH_STATE_CONFLICT',
      message: 'Lỗi kết nối hoặc timeout khi xác nhận trạng thái điều phối (Fail-Closed).',
      outcomeKnown: false,
      verifiedStillReservedPreDispatch: false,
    };
  }

  if (!markRes.ok) {
    if (!markRes.outcomeKnown) {
      emitLog({
        requestId: validation.requestId,
        reservationId: reservation.reservationId,
        callerRole: caller.callerRole,
        lessonId: validation.lessonId,
        httpStatus: 503,
        outcomeStatus: 'REJECTED_MARK_DISPATCHING_UNKNOWN_OUTCOME_NO_REFUND',
        errorCode: 'DISPATCH_STATE_CONFLICT',
        reservedCostMicros: reservation.reservedCostMicros,
        rawEstimatedActualCostMicros: reservation.reservedCostMicros,
        accountedCostMicros: reservation.reservedCostMicros,
      });
      return respondError(
        503,
        validation.requestId,
        'DISPATCH_STATE_CONFLICT',
        markRes.message ??
          'Không thể xác nhận trạng thái điều phối do lỗi kết nối cơ sở dữ liệu (Fail-Closed).',
        false
      );
    }

    if (markRes.verifiedStillReservedPreDispatch === true) {
      let finalizeFailed = false;
      try {
        await activeQuotaStore.FinalizeReservation({
          callerId: caller.callerId,
          reservationId: reservation.reservationId,
          outcome: 'RELEASE_PRE_DISPATCH',
          errorCode: 'MARK_DISPATCHING_REJECTED_STILL_RESERVED',
          nowMs: deps.nowMs ? deps.nowMs() : Date.now(),
        });
      } catch (_finErr) {
        finalizeFailed = true;
      }
      emitLog({
        requestId: validation.requestId,
        reservationId: reservation.reservationId,
        callerRole: caller.callerRole,
        lessonId: validation.lessonId,
        httpStatus: finalizeFailed ? 503 : 409,
        outcomeStatus: finalizeFailed
          ? 'FINALIZE_MARK_REJECTION_ERROR_FAIL_CLOSED'
          : 'RELEASED_PRE_DISPATCH_ON_VERIFIED_MARK_REJECTION',
        errorCode: finalizeFailed ? 'INTERNAL_ERROR' : 'DISPATCH_STATE_CONFLICT',
        reservedCostMicros: reservation.reservedCostMicros,
        rawEstimatedActualCostMicros: finalizeFailed ? reservation.reservedCostMicros : 0,
        accountedCostMicros: finalizeFailed ? reservation.reservedCostMicros : 0,
      });
      return respondError(
        finalizeFailed ? 503 : 409,
        validation.requestId,
        finalizeFailed ? 'INTERNAL_ERROR' : 'DISPATCH_STATE_CONFLICT',
        finalizeFailed
          ? 'Lỗi kết nối cơ sở dữ liệu khi hủy phiên giữ chỗ trước điều phối (Fail-Closed).'
          : markRes.message ?? 'Đã hủy yêu cầu an toàn trước khi gửi tới nhà cung cấp AI.',
        !finalizeFailed
      );
    }

    emitLog({
      requestId: validation.requestId,
      reservationId: reservation.reservationId,
      callerRole: caller.callerRole,
      lessonId: validation.lessonId,
      httpStatus: 409,
      outcomeStatus: 'REJECTED_DISPATCH_CONFLICT_NO_REFUND',
      errorCode: 'DISPATCH_STATE_CONFLICT',
      reservedCostMicros: reservation.reservedCostMicros,
      rawEstimatedActualCostMicros: reservation.reservedCostMicros,
      accountedCostMicros: reservation.reservedCostMicros,
    });
    return respondError(
      409,
      validation.requestId,
      'DISPATCH_STATE_CONFLICT',
      markRes.message ?? 'Xung đột trạng thái điều phối yêu cầu (không hoàn trả).',
      false
    );
  }

  // 10. Invoke AI Provider (Mock in tests/dev or Real Gemini REST API when configured; zero tools; zero thinking budget)
  const providerOutcome = await deps.aiProvider.generatePedagogicalHint({
    reservationId: reservation.reservationId,
    requestId: validation.requestId,
    modelId: config.allowedModelId,
    callerRole: caller.callerRole,
    lessonId: validation.lessonId,
    lessonContextSummary: validation.lessonContextSummary,
    normalizedQuestion: validation.normalizedQuestion,
    conversationHistory: validation.conversationHistory,
    maxOutputTokens: config.maxOutputTokensCap,
    thinkingBudget: 0,
    tools: [],
  });

  const postCallNowMs = deps.nowMs ? deps.nowMs() : Date.now();

  if (!providerOutcome.ok) {
    if (
      providerOutcome.failureType === 'PROVIDER_4XX_UNBILLED' &&
      providerOutcome.zeroBillableTokens === true
    ) {
      let finalizeFailed = false;
      try {
        await activeQuotaStore.FinalizeReservation({
          callerId: caller.callerId,
          reservationId: reservation.reservationId,
          outcome: 'PROVIDER_REJECTED_UNBILLED',
          errorCode: providerOutcome.errorCode,
          nowMs: postCallNowMs,
        });
      } catch (_finErr) {
        finalizeFailed = true;
      }
      emitLog({
        requestId: validation.requestId,
        reservationId: reservation.reservationId,
        callerRole: caller.callerRole,
        lessonId: validation.lessonId,
        httpStatus: finalizeFailed ? 503 : 502,
        outcomeStatus: finalizeFailed
          ? 'FINALIZE_PROVIDER_4XX_ERROR_FAIL_CLOSED'
          : 'PROVIDER_REJECTED_UNBILLED',
        errorCode: finalizeFailed ? 'INTERNAL_ERROR' : 'UPSTREAM_PROVIDER_ERROR',
        reservedCostMicros: reservation.reservedCostMicros,
      });
      return respondError(
        finalizeFailed ? 503 : 502,
        validation.requestId,
        finalizeFailed ? 'INTERNAL_ERROR' : 'UPSTREAM_PROVIDER_ERROR',
        finalizeFailed
          ? 'Không thể ghi nhận trạng thái từ chối của nhà cung cấp AI vào cơ sở dữ liệu (Fail-Closed).'
          : 'Nhà cung cấp AI từ chối yêu cầu (chưa phát sinh token).',
        !finalizeFailed
      );
    }

    // Timeout, Network Drop, or HTTP 5xx AFTER dispatch:
    // Transition to UNCONFIRMED_CONSUMED (Fail-Closed: DO NOT refund daily quota or reserved cost!)
    let finalizeFailed = false;
    try {
      await activeQuotaStore.FinalizeReservation({
        callerId: caller.callerId,
        reservationId: reservation.reservationId,
        outcome: 'UNCONFIRMED_CONSUMED',
        errorCode: providerOutcome.errorCode,
        nowMs: postCallNowMs,
      });
    } catch (_finErr) {
      finalizeFailed = true;
    }

    const isTimeout = providerOutcome.failureType === 'TIMEOUT';
    const mappedErr: WiseBeeErrorCode = isTimeout
      ? 'UPSTREAM_TIMEOUT'
      : 'UPSTREAM_PROVIDER_ERROR';

    emitLog({
      requestId: validation.requestId,
      reservationId: reservation.reservationId,
      callerRole: caller.callerRole,
      lessonId: validation.lessonId,
      httpStatus: isTimeout ? 504 : 502,
      outcomeStatus: finalizeFailed
        ? 'FINALIZE_UNCONFIRMED_ERROR_LEASE_RECLAIM_FALLBACK'
        : 'UNCONFIRMED_CONSUMED',
      errorCode: mappedErr,
      reservedCostMicros: reservation.reservedCostMicros,
      rawEstimatedActualCostMicros: reservation.reservedCostMicros,
      accountedCostMicros: reservation.reservedCostMicros,
    });

    return respondError(
      isTimeout ? 504 : 502,
      validation.requestId,
      mappedErr,
      isTimeout
        ? 'Nhà cung cấp AI phản hồi quá thời gian chờ. Lượt hỏi đã được ghi nhận để đảm bảo an toàn ngân sách.'
        : 'Kết nối tới nhà cung cấp AI bị gián đoạn sau khi gửi yêu cầu.',
      false
    );
  }

  // 11. Evaluate Verified Token Usage & Unclipped Cost Accounting
  const { verifiedUsage, breakdown } = evaluateProviderUsageAndCost(
    providerOutcome.usageMetadata,
    reservation.reservedCostMicros,
    config
  );

  // 12. Finalize Reservation (`COMMIT`) — standardized fail-closed handling on DB/RPC transport error
  let finalized;
  try {
    finalized = await activeQuotaStore.FinalizeReservation({
      callerId: caller.callerId,
      reservationId: reservation.reservationId,
      outcome: 'COMMIT',
      verifiedUsage,
      costBreakdown: breakdown,
      nowMs: postCallNowMs,
    });
  } catch (_finErr) {
    const errCode: WiseBeeErrorCode = breakdown.costAnomalyFlag
      ? 'COST_ANOMALY_CIRCUIT_TRIPPED'
      : 'INTERNAL_ERROR';
    emitLog({
      requestId: validation.requestId,
      reservationId: reservation.reservationId,
      callerRole: caller.callerRole,
      lessonId: validation.lessonId,
      httpStatus: 503,
      outcomeStatus: 'FINALIZE_COMMIT_ERROR_FAIL_CLOSED',
      errorCode: errCode,
      promptTokens: verifiedUsage.promptTokens,
      completionTokens: verifiedUsage.completionTokens,
      thinkingTokens: verifiedUsage.thinkingTokens,
      reservedCostMicros: breakdown.reservedCostMicros,
      rawEstimatedActualCostMicros: breakdown.rawEstimatedActualCostMicros,
      accountedCostMicros: breakdown.accountedCostMicros,
      costAnomalyFlag: breakdown.costAnomalyFlag,
    });

    return respondError(
      503,
      validation.requestId,
      errCode,
      breakdown.costAnomalyFlag
        ? 'Phát hiện bất thường chi phí/token và không thể xác nhận chốt phiên với cơ sở dữ liệu (Fail-Closed).'
        : 'Không thể xác nhận chốt lượt hỏi với cơ sở dữ liệu (Fail-Closed). Vui lòng thử lại sau ít phút.',
      false
    );
  }

  if (breakdown.costAnomalyFlag || finalized.circuitBreakerTripped) {
    emitLog({
      requestId: validation.requestId,
      reservationId: reservation.reservationId,
      callerRole: caller.callerRole,
      lessonId: validation.lessonId,
      httpStatus: 503,
      outcomeStatus: 'COMMITTED_WITH_COST_ANOMALY_CIRCUIT_TRIPPED',
      errorCode: 'COST_ANOMALY_CIRCUIT_TRIPPED',
      promptTokens: verifiedUsage.promptTokens,
      completionTokens: verifiedUsage.completionTokens,
      thinkingTokens: verifiedUsage.thinkingTokens,
      reservedCostMicros: breakdown.reservedCostMicros,
      rawEstimatedActualCostMicros: breakdown.rawEstimatedActualCostMicros,
      accountedCostMicros: breakdown.accountedCostMicros,
      costAnomalyFlag: true,
    });

    return respondError(
      503,
      validation.requestId,
      'COST_ANOMALY_CIRCUIT_TRIPPED',
      'Phát hiện thông số token/chi phí từ mô hình vượt ngưỡng dự toán an toàn. Hệ thống đã tự động ngắt cầu dao bảo vệ.',
      false
    );
  }

  // 11. Output Guardrail Check
  const outputValidation = validateAndSanitizeAssistantOutput(providerOutcome.replyText);
  if (!outputValidation.ok || !outputValidation.sanitizedReply) {
    emitLog({
      requestId: validation.requestId,
      reservationId: reservation.reservationId,
      callerRole: caller.callerRole,
      lessonId: validation.lessonId,
      httpStatus: 502,
      outcomeStatus: 'COMMITTED_OUTPUT_BLOCKED',
      errorCode: outputValidation.errorCode ?? 'OUTPUT_GUARDRAIL_BLOCKED',
      promptTokens: verifiedUsage.promptTokens,
      completionTokens: verifiedUsage.completionTokens,
      thinkingTokens: verifiedUsage.thinkingTokens,
      reservedCostMicros: breakdown.reservedCostMicros,
      rawEstimatedActualCostMicros: breakdown.rawEstimatedActualCostMicros,
      accountedCostMicros: breakdown.accountedCostMicros,
      costAnomalyFlag: false,
    });

    return respondError(
      502,
      validation.requestId,
      outputValidation.errorCode ?? 'OUTPUT_GUARDRAIL_BLOCKED',
      outputValidation.message ?? 'Phản hồi từ mô hình không vượt qua bộ lọc an toàn.'
    );
  }

  emitLog({
    requestId: validation.requestId,
    reservationId: reservation.reservationId,
    callerRole: caller.callerRole,
    lessonId: validation.lessonId,
    httpStatus: 200,
    outcomeStatus: 'COMMITTED',
    errorCode: null,
    promptTokens: verifiedUsage.promptTokens,
    completionTokens: verifiedUsage.completionTokens,
    thinkingTokens: verifiedUsage.thinkingTokens,
    reservedCostMicros: breakdown.reservedCostMicros,
    rawEstimatedActualCostMicros: breakdown.rawEstimatedActualCostMicros,
    accountedCostMicros: breakdown.accountedCostMicros,
    costAnomalyFlag: false,
  });

  const responsePayload: WiseBeeSuccessResponse = {
    ok: true,
    requestId: validation.requestId,
    reservationId: finalized.reservation.reservationId,
    mode: deps.aiProvider.isMockProvider ? 'mock_r2_b1' : 'gemini_live',
    reply: outputValidation.sanitizedReply,
    followUpSuggestions: providerOutcome.followUpSuggestions.slice(0, 3),
    quota: finalized.quotaSnapshot,
    accounting: {
      isAbsoluteBillingGuarantee: false,
      reservedCostMicros: breakdown.reservedCostMicros,
      rawEstimatedActualCostMicros: breakdown.rawEstimatedActualCostMicros,
      accountedCostMicros: breakdown.accountedCostMicros,
    },
  };

  return new Response(JSON.stringify(responsePayload), {
    status: 200,
    headers: {
      ...corsDecision.headers,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export interface WiseBeeEdgeRuntimeDependencies {
  allowedOrigins: readonly string[];
  authClient: CallerAuthVerificationClient;
  profileDirectory: ServerProfileDirectory;
  rpcClient: WiseBeeRpcClient;
  aiProvider: WiseBeeAiProvider;
  envWiseBeeEnabled: boolean;
  envPilotGateEnabled: boolean;
  providerMode: string;
  hasGeminiApiKey: boolean;
  createQuotaStore?: (runtimeConfig: WiseBeeAssistantConfig) => WiseBeeQuotaStore;
  nowMs?: () => number;
  telemetryLogger?: (entry: OperationalTelemetryLogEntry) => void;
}

/**
 * Production Edge Runtime pipeline used by `index.ts` and directly testable in offline Node tests.
 *
 * Enforces strict Zero-Service-Role-Before-Auth ordering:
 * 1. Strict Allowlist CORS + HTTP Method (`OPTIONS` -> 204, bad Origin -> 403, non-POST -> 405)
 * 2. Strict Bearer / JWT structure + non-anon / non-publishable pre-auth check (401)
 * 3. Hard 16 KB raw HTTP body streaming cap + `Content-Type: application/json` (413 / 400)
 * 4. Supabase Auth `getUser(jwt)` via ANON key (ES256 & HS256 supported) (401)
 * 5. ONLY AFTER auth succeeds: `rpc_wise_bee_get_runtime_config()` via `service_role`,
 *    Dual Fail-Closed Gate (`503 FEATURE_DISABLED`), `public.profiles` RBAC & anti-spoofing.
 */
export function createWiseBeeEdgeRuntimeHandler(
  deps: WiseBeeEdgeRuntimeDependencies
): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    return handleWiseBeeAssistantRequest(req, {
      authClient: deps.authClient,
      profileDirectory: deps.profileDirectory,
      aiProvider: deps.aiProvider,
      allowedOrigins: deps.allowedOrigins,
      requireOriginHeader: true,
      requireStrictJwtStructure: true,
      maxRawBodyBytes: MAX_RAW_REQUEST_BODY_BYTES,
      nowMs: deps.nowMs,
      telemetryLogger: deps.telemetryLogger,
      loadQuotaStoreAfterAuth: async (): Promise<QuotaStoreLoaderResult> => {
        if (deps.providerMode === 'gemini' && !deps.hasGeminiApiKey) {
          return {
            ok: false,
            httpStatus: 503,
            errorCode: 'FEATURE_DISABLED',
            message: 'Thiếu khóa kết nối Gemini trên máy chủ Edge Function (Fail-Closed).',
          };
        }

        let runtimeConfig: WiseBeeAssistantConfig;
        try {
          const cfgRes = await deps.rpcClient.rpc('rpc_wise_bee_get_runtime_config', {});
          if (
            cfgRes.error ||
            !cfgRes.data ||
            typeof cfgRes.data !== 'object' ||
            Array.isArray(cfgRes.data)
          ) {
            return {
              ok: false,
              httpStatus: 503,
              errorCode: 'FEATURE_DISABLED',
              message:
                'Không thể xác minh cấu hình vận hành Ong Thông Thái từ cơ sở dữ liệu (Fail-Closed).',
            };
          }
          runtimeConfig = buildRuntimeConfigFromDbRow(
            cfgRes.data as Record<string, unknown>,
            deps.envWiseBeeEnabled,
            deps.envPilotGateEnabled,
            deps.nowMs ? deps.nowMs() : Date.now()
          );
        } catch (_cfgErr) {
          return {
            ok: false,
            httpStatus: 503,
            errorCode: 'FEATURE_DISABLED',
            message: 'Lỗi kết nối khi nạp cấu hình vận hành Ong Thông Thái (Fail-Closed).',
          };
        }

        return {
          ok: true,
          quotaStore: deps.createQuotaStore
            ? deps.createQuotaStore(runtimeConfig)
            : new PostgresRpcWiseBeeQuotaStore(deps.rpcClient, runtimeConfig),
        };
      },
    });
  };
}
