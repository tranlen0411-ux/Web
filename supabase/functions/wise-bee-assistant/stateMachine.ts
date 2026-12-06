// supabase/functions/wise-bee-assistant/stateMachine.ts
// Wise Bee Gemini V1 (R2-B3A) — Quota & Durable Dispatch State Machine + PostgreSQL RPC Adapter
// Pure TypeScript module (zero remote URL imports) for both Deno Edge Runtime and Node.js Contract Tests.

import { formatVietnamQuotaDate } from './contracts.ts';
import type {
  CostAccountingBreakdown,
  FinalizeOutcome,
  ReservationStatus,
  VerifiedCallerContext,
  VerifiedProviderTokenUsage,
  WiseBeeAssistantConfig,
  WiseBeeErrorCode,
} from './contracts.ts';
import { verifyServerTimestampSignature } from './guardrails.ts';

export interface QuotaBucketRecord {
  userId: string;
  quotaDate: string; // YYYY-MM-DD in Asia/Ho_Chi_Minh
  dailyRequestsUsed: number;
  dailyCostMicrosUsed: number;
  activeReservationsCount: number;
  lastRequestAtMs: number | null;
  updatedAtMs: number;
}

/**
 * Privacy & Zero-Chat-Content Invariant:
 * This record stores ONLY operational quota/cost metadata and pseudonymous caller ID.
 * It NEVER stores `question`, `reply`, `prompt`, `lessonContext`, `ipAddress`, or student PII.
 */
export interface ReservationRecord {
  reservationId: string;
  requestId: string;
  userId: string;
  callerRole: 'admin' | 'teacher' | 'student';
  quotaDate: string; // Immutable YYYY-MM-DD in Asia/Ho_Chi_Minh at reservation creation
  status: ReservationStatus;
  reservedCostMicros: number;
  rawEstimatedActualCostMicros: number;
  accountedCostMicros: number;
  promptTokens: number;
  completionTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  latencyMs: number | null;
  errorCode: string | null;
  costAnomalyFlag: boolean;
  anomalyReasons: string[];
  createdAtMs: number;
  dispatchedAtMs: number | null;
  leaseExpiresAtMs: number;
  finalizedAtMs: number | null;
}

export interface ReserveQuotaInput {
  caller: VerifiedCallerContext;
  requestId: string;
  requestIssuedAtMs: number;
  requestSignature?: string;
  estimatedUserInputTokensUpperBound?: number;
  reservedCostMicros: number;
  nowMs?: number;
}

export interface ReserveQuotaResult {
  allowed: boolean;
  httpStatus: 200 | 400 | 403 | 409 | 429 | 503;
  errorCode?: WiseBeeErrorCode;
  message?: string;
  reservation?: ReservationRecord;
  quotaSnapshot?: {
    quotaDate: string;
    dailyLimit: number;
    dailyUsed: number;
    dailyRemaining: number;
  };
  simulationMetadata: {
    simulationOnly: boolean;
    realPostgresVerified: boolean;
    replayProtectionScope:
      | 'CRYPTOGRAPHIC_SERVER_SIGNED_TIMESTAMP_PLUS_7D_LEDGER'
      | 'BOUNDED_TO_7D_RETENTION_WINDOW_CLIENT_TIMESTAMP_NOT_TRUSTED_AFTER_CLEANUP';
  };
}

export interface MarkDispatchingInput {
  callerId: string;
  reservationId: string;
  nowMs?: number;
}

export interface MarkDispatchingResult {
  ok: boolean;
  errorCode?: WiseBeeErrorCode;
  message?: string;
  /**
   * True ONLY when the backing store/database returned a deterministic response.
   * False when the call failed due to network error, timeout, or unknown transport outcome.
   */
  outcomeKnown: boolean;
  /**
   * True ONLY when the database authoritatively confirmed under lock that the reservation
   * was NOT transitioned to DISPATCHING and is still in `RESERVED` state with `dispatched_at IS NULL`
   * and `lease_expires_at > now()`.
   */
  verifiedStillReservedPreDispatch: boolean;
  reservation?: ReservationRecord;
}

export interface FinalizeReservationInput {
  callerId: string;
  reservationId: string;
  outcome: FinalizeOutcome;
  verifiedUsage?: VerifiedProviderTokenUsage;
  costBreakdown?: CostAccountingBreakdown;
  latencyMs?: number;
  errorCode?: string | null;
  nowMs?: number;
}

export interface FinalizeReservationResult {
  ok: boolean;
  idempotentReplay: boolean;
  lateFinalizationAfterReclaim: boolean;
  reservation: ReservationRecord;
  circuitBreakerTripped: boolean;
  quotaSnapshot: {
    quotaDate: string;
    dailyLimit: number;
    dailyUsed: number;
    dailyRemaining: number;
  };
}

export interface WiseBeeQuotaStore {
  getConfig(): WiseBeeAssistantConfig;
  ReserveQuota(input: ReserveQuotaInput): Promise<ReserveQuotaResult>;
  MarkDispatching(input: MarkDispatchingInput): Promise<MarkDispatchingResult>;
  FinalizeReservation(input: FinalizeReservationInput): Promise<FinalizeReservationResult>;
}

function generateDeterministicOrRandomUuid(counter: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const hex = counter.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${hex}`;
}

export type SimulatedMarkDispatchingFailureMode =
  | 'NONE'
  | 'PRE_DISPATCH_VERIFIED_STILL_RESERVED'
  | 'UNKNOWN_NETWORK_TIMEOUT'
  | 'ALREADY_DISPATCHING_IN_DB';

/**
 * In-Memory Reference State Machine for Local Contract Testing.
 *
 * IMPORTANT SECURITY HONESTY RULE:
 * This class validates state transition invariants in JavaScript (`simulationOnly: true`,
 * `realPostgresVerified: false`). It does NOT replace real PostgreSQL multi-session testing.
 */
export class InMemoryWiseBeeQuotaStore implements WiseBeeQuotaStore {
  private config: WiseBeeAssistantConfig;
  private buckets: Map<string, QuotaBucketRecord> = new Map();
  private reservationsById: Map<string, ReservationRecord> = new Map();
  private reservationIdByUserRequestKey: Map<string, string> = new Map();
  private seqCounter = 1;
  private hmacSecret: string | null;
  private simulatedMarkFailureMode: SimulatedMarkDispatchingFailureMode = 'NONE';

  constructor(initialConfig: WiseBeeAssistantConfig, options?: { hmacSecret?: string | null }) {
    this.config = { ...initialConfig };
    this.hmacSecret = options?.hmacSecret ?? null;
  }

  public setSimulatedMarkDispatchingFailureMode(mode: SimulatedMarkDispatchingFailureMode): void {
    this.simulatedMarkFailureMode = mode;
  }

  public getConfig(): WiseBeeAssistantConfig {
    return { ...this.config };
  }

  public updateConfig(patch: Partial<WiseBeeAssistantConfig>): WiseBeeAssistantConfig {
    this.config = {
      ...this.config,
      ...patch,
    };
    return this.getConfig();
  }

  public getBucketForUser(userId: string): QuotaBucketRecord | null {
    const b = this.buckets.get(userId);
    return b ? { ...b } : null;
  }

  public getReservationById(reservationId: string): ReservationRecord | null {
    const r = this.reservationsById.get(reservationId);
    return r ? { ...r, anomalyReasons: [...r.anomalyReasons] } : null;
  }

  public getAllReservations(): ReservationRecord[] {
    return Array.from(this.reservationsById.values()).map((r) => ({
      ...r,
      anomalyReasons: [...r.anomalyReasons],
    }));
  }

  public rolloverIfNeeded(nowMs: number): void {
    const todayVn = formatVietnamQuotaDate(nowMs);
    if (this.config.currentQuotaDate < todayVn) {
      this.config.currentQuotaDate = todayVn;
      this.config.dailyGlobalRequestsUsed = 0;
      this.config.dailyGlobalCostMicrosUsed = 0;
      this.cleanupExpiredReservations(nowMs);
    }
  }

  private getOrRolloverUserBucket(userId: string, todayVn: string, nowMs: number): QuotaBucketRecord {
    let bucket = this.buckets.get(userId);
    if (!bucket) {
      bucket = {
        userId,
        quotaDate: todayVn,
        dailyRequestsUsed: 0,
        dailyCostMicrosUsed: 0,
        activeReservationsCount: 0,
        lastRequestAtMs: null,
        updatedAtMs: nowMs,
      };
      this.buckets.set(userId, bucket);
      return bucket;
    }

    if (bucket.quotaDate < todayVn) {
      bucket.quotaDate = todayVn;
      bucket.dailyRequestsUsed = 0;
      bucket.dailyCostMicrosUsed = 0;
      bucket.updatedAtMs = nowMs;
    }

    return bucket;
  }

  public reclaimExpiredLeasesForUser(userId: string, nowMs: number): number {
    const todayVn = formatVietnamQuotaDate(nowMs);
    this.rolloverIfNeeded(nowMs);
    const bucket = this.getOrRolloverUserBucket(userId, todayVn, nowMs);

    let reclaimedCount = 0;
    const sortedReservations = Array.from(this.reservationsById.values())
      .filter(
        (r) =>
          r.userId === userId &&
          (r.status === 'RESERVED' || r.status === 'DISPATCHING') &&
          r.leaseExpiresAtMs <= nowMs
      )
      .sort((a, b) => a.reservationId.localeCompare(b.reservationId));

    for (const res of sortedReservations) {
      res.status = 'UNCONFIRMED_CONSUMED';
      res.rawEstimatedActualCostMicros = res.reservedCostMicros;
      res.accountedCostMicros = res.reservedCostMicros;
      res.errorCode = 'STALE_LEASE_EXPIRED';
      res.finalizedAtMs = nowMs;
      reclaimedCount += 1;
    }

    if (reclaimedCount > 0) {
      bucket.activeReservationsCount = Math.max(0, bucket.activeReservationsCount - reclaimedCount);
      bucket.updatedAtMs = nowMs;
    }

    return reclaimedCount;
  }

  public cleanupExpiredReservations(nowMs: number): number {
    const retentionWindowMs = this.config.idempotencyRetentionDays * 24 * 60 * 60 * 1000;
    const cutoffMs = nowMs - retentionWindowMs;
    let deletedCount = 0;

    for (const [resId, res] of this.reservationsById.entries()) {
      if (res.status === 'RESERVED' || res.status === 'DISPATCHING') {
        continue;
      }
      if (res.costAnomalyFlag) {
        continue;
      }
      if (res.createdAtMs < cutoffMs) {
        this.reservationsById.delete(resId);
        this.reservationIdByUserRequestKey.delete(`${res.userId}:${res.requestId}`);
        deletedCount += 1;
      }
    }

    return deletedCount;
  }

  private resolveUserDailyLimit(role: 'admin' | 'teacher' | 'student'): number {
    if (role === 'admin') return this.config.adminDailyLimit;
    if (role === 'student') return this.config.studentDailyLimit;
    return this.config.teacherDailyLimit;
  }

  public async ReserveQuota(input: ReserveQuotaInput): Promise<ReserveQuotaResult> {
    const nowMs = input.nowMs ?? Date.now();
    const todayVn = formatVietnamQuotaDate(nowMs);
    const replayScope =
      this.config.requireServerSignedTimestampAfterCleanup && this.hmacSecret
        ? 'CRYPTOGRAPHIC_SERVER_SIGNED_TIMESTAMP_PLUS_7D_LEDGER'
        : 'BOUNDED_TO_7D_RETENTION_WINDOW_CLIENT_TIMESTAMP_NOT_TRUSTED_AFTER_CLEANUP';

    const simulationMetadata = {
      simulationOnly: true,
      realPostgresVerified: false,
      replayProtectionScope: replayScope as ReserveQuotaResult['simulationMetadata']['replayProtectionScope'],
    };

    this.rolloverIfNeeded(nowMs);

    if (this.config.circuitBreakerTripped) {
      return {
        allowed: false,
        httpStatus: 503,
        errorCode: 'CIRCUIT_BREAKER_TRIPPED',
        message:
          'Trợ lý Ong Thông Thái đã tự động tạm ngưng do phát hiện sai lệch dự toán chi phí/token.',
        simulationMetadata,
      };
    }

    if (!this.config.wiseBeeEnabled || !this.config.productionGateEnabled) {
      return {
        allowed: false,
        httpStatus: 503,
        errorCode: 'FEATURE_DISABLED',
        message: 'Tính năng Trợ lý Ong Thông Thái hiện đang tắt.',
        simulationMetadata,
      };
    }

    const ageMs = nowMs - input.requestIssuedAtMs;
    if (
      ageMs > this.config.requestValidityWindowMs ||
      input.requestIssuedAtMs - nowMs > this.config.maxClockSkewFutureMs
    ) {
      return {
        allowed: false,
        httpStatus: 400,
        errorCode: 'EXPIRED_OR_SKEWED_REQUEST_TIMESTAMP',
        message: 'Yêu cầu đã hết hạn hiệu lực (quá 5 phút) hoặc đồng hồ lệch.',
        simulationMetadata,
      };
    }

    if (this.config.requireServerSignedTimestampAfterCleanup && this.hmacSecret) {
      const sigValid = await verifyServerTimestampSignature(
        this.hmacSecret,
        input.caller.callerId,
        input.requestId,
        input.requestIssuedAtMs,
        input.requestSignature
      );
      if (!sigValid) {
        return {
          allowed: false,
          httpStatus: 400,
          errorCode: 'UNVERIFIED_TIMESTAMP_SIGNATURE',
          message:
            'Chữ ký thời gian phát hành yêu cầu (requestSignature) không hợp lệ hoặc đã bị chỉnh sửa.',
          simulationMetadata,
        };
      }
    }

    const bucket = this.getOrRolloverUserBucket(input.caller.callerId, todayVn, nowMs);
    this.reclaimExpiredLeasesForUser(input.caller.callerId, nowMs);

    const userRequestKey = `${input.caller.callerId}:${input.requestId}`;
    const existingResId = this.reservationIdByUserRequestKey.get(userRequestKey);
    if (existingResId) {
      const existingRes = this.reservationsById.get(existingResId);
      if (existingRes) {
        if (existingRes.status === 'RESERVED' || existingRes.status === 'DISPATCHING') {
          return {
            allowed: false,
            httpStatus: 409,
            errorCode: 'DUPLICATE_IN_FLIGHT',
            message: 'Yêu cầu này đang được xử lý, vui lòng không gửi trùng lặp.',
            simulationMetadata,
          };
        }
        return {
          allowed: false,
          httpStatus: 409,
          errorCode: 'ALREADY_PROCESSED_REQUEST_ID',
          message: 'Mã yêu cầu (requestId) này đã được xử lý trước đó.',
          simulationMetadata,
        };
      }
    }

    if (bucket.activeReservationsCount >= this.config.maxConcurrentPerUser) {
      return {
        allowed: false,
        httpStatus: 429,
        errorCode: 'CONCURRENT_LIMIT_EXCEEDED',
        message: 'Bạn đang có một câu hỏi chờ phản hồi. Vui lòng đợi câu trả lời hoàn tất.',
        simulationMetadata,
      };
    }

    const userDailyLimit = this.resolveUserDailyLimit(input.caller.callerRole);
    if (input.caller.callerRole === 'student' && (!this.config.allowStudent || userDailyLimit <= 0)) {
      return {
        allowed: false,
        httpStatus: 403,
        errorCode: 'STUDENT_PILOT_DISABLED',
        message: 'Trợ lý Ong Thông Thái hiện đang tắt đối với tài khoản Học sinh.',
        simulationMetadata,
      };
    }

    if (bucket.dailyRequestsUsed + 1 > userDailyLimit) {
      return {
        allowed: false,
        httpStatus: 429,
        errorCode: 'USER_DAILY_QUOTA_EXCEEDED',
        message: `Bạn đã sử dụng hết định mức ${userDailyLimit} câu hỏi trong ngày hôm nay.`,
        simulationMetadata,
      };
    }

    if (this.config.dailyGlobalRequestsUsed + 1 > this.config.dailyGlobalRequestCap) {
      return {
        allowed: false,
        httpStatus: 429,
        errorCode: 'GLOBAL_DAILY_REQUEST_CAP_EXCEEDED',
        message: 'Hệ thống đã đạt giới hạn số lượng câu hỏi thử nghiệm trong ngày.',
        simulationMetadata,
      };
    }

    const reservedCost = Math.max(this.config.minReservedCostMicros, input.reservedCostMicros);
    if (
      this.config.dailyGlobalCostMicrosUsed + reservedCost >
      this.config.dailyGlobalCostCapMicros
    ) {
      return {
        allowed: false,
        httpStatus: 429,
        errorCode: 'GLOBAL_DAILY_COST_CAP_EXCEEDED',
        message: 'Ngân sách dự toán trong ngày của trợ lý thử nghiệm đã chạm trần an toàn.',
        simulationMetadata,
      };
    }

    const reservationId = generateDeterministicOrRandomUuid(this.seqCounter++);
    const leaseExpiresAtMs = nowMs + this.config.reservationLeaseSeconds * 1000;

    const reservation: ReservationRecord = {
      reservationId,
      requestId: input.requestId,
      userId: input.caller.callerId,
      callerRole: input.caller.callerRole,
      quotaDate: todayVn,
      status: 'RESERVED',
      reservedCostMicros: reservedCost,
      rawEstimatedActualCostMicros: 0,
      accountedCostMicros: reservedCost,
      promptTokens: 0,
      completionTokens: 0,
      thinkingTokens: 0,
      totalTokens: 0,
      latencyMs: null,
      errorCode: null,
      costAnomalyFlag: false,
      anomalyReasons: [],
      createdAtMs: nowMs,
      dispatchedAtMs: null,
      leaseExpiresAtMs,
      finalizedAtMs: null,
    };

    this.reservationsById.set(reservationId, reservation);
    this.reservationIdByUserRequestKey.set(userRequestKey, reservationId);

    this.config.dailyGlobalRequestsUsed += 1;
    this.config.dailyGlobalCostMicrosUsed += reservedCost;

    bucket.dailyRequestsUsed += 1;
    bucket.dailyCostMicrosUsed += reservedCost;
    bucket.activeReservationsCount += 1;
    bucket.lastRequestAtMs = nowMs;
    bucket.updatedAtMs = nowMs;

    return {
      allowed: true,
      httpStatus: 200,
      reservation: { ...reservation, anomalyReasons: [] },
      quotaSnapshot: {
        quotaDate: todayVn,
        dailyLimit: userDailyLimit,
        dailyUsed: bucket.dailyRequestsUsed,
        dailyRemaining: Math.max(0, userDailyLimit - bucket.dailyRequestsUsed),
      },
      simulationMetadata,
    };
  }

  public async MarkDispatching(input: MarkDispatchingInput): Promise<MarkDispatchingResult> {
    const nowMs = input.nowMs ?? Date.now();

    // Support deterministic failure injection for negative testing (Section II.C)
    if (this.simulatedMarkFailureMode === 'UNKNOWN_NETWORK_TIMEOUT') {
      return {
        ok: false,
        errorCode: 'DISPATCH_STATE_CONFLICT',
        message: 'Mất kết nối hoặc timeout khi gọi MarkDispatching (không xác định được trạng thái DB).',
        outcomeKnown: false,
        verifiedStillReservedPreDispatch: false,
      };
    }

    const res = this.reservationsById.get(input.reservationId);
    if (!res || res.userId !== input.callerId) {
      return {
        ok: false,
        errorCode: 'DISPATCH_STATE_CONFLICT',
        message: 'Không tìm thấy bản ghi giữ chỗ (reservation) hợp lệ.',
        outcomeKnown: true,
        verifiedStillReservedPreDispatch: false,
      };
    }

    if (this.simulatedMarkFailureMode === 'ALREADY_DISPATCHING_IN_DB') {
      // Simulate case where DB already transitioned row to DISPATCHING before returning error
      res.status = 'DISPATCHING';
      res.dispatchedAtMs = nowMs;
      return {
        ok: false,
        errorCode: 'DISPATCH_STATE_CONFLICT',
        message: 'Bản ghi trong cơ sở dữ liệu đã chuyển sang trạng thái DISPATCHING.',
        outcomeKnown: true,
        verifiedStillReservedPreDispatch: false,
      };
    }

    if (this.simulatedMarkFailureMode === 'PRE_DISPATCH_VERIFIED_STILL_RESERVED') {
      // Simulate authoritative pre-dispatch rejection where DB confirms row is still RESERVED & dispatchedAtMs === null
      const stillReserved =
        res.status === 'RESERVED' && res.dispatchedAtMs === null && res.leaseExpiresAtMs > nowMs;
      return {
        ok: false,
        errorCode: 'DISPATCH_STATE_CONFLICT',
        message: 'Từ chối chuyển trạng thái trước khi gửi; bản ghi vẫn ở trạng thái RESERVED.',
        outcomeKnown: true,
        verifiedStillReservedPreDispatch: stillReserved,
      };
    }

    // Reclaim if lease already expired -> transitions to UNCONFIRMED_CONSUMED (not pre-dispatch releasable!)
    this.reclaimExpiredLeasesForUser(input.callerId, nowMs);

    if (res.status !== 'RESERVED' || res.dispatchedAtMs !== null) {
      return {
        ok: false,
        errorCode: 'DISPATCH_STATE_CONFLICT',
        message: `Không thể chuyển sang trạng thái DISPATCHING từ trạng thái hiện tại (${res.status}).`,
        outcomeKnown: true,
        verifiedStillReservedPreDispatch: false,
      };
    }

    res.status = 'DISPATCHING';
    res.dispatchedAtMs = nowMs;

    return {
      ok: true,
      outcomeKnown: true,
      verifiedStillReservedPreDispatch: false,
      reservation: { ...res, anomalyReasons: [...res.anomalyReasons] },
    };
  }

  public async FinalizeReservation(
    input: FinalizeReservationInput
  ): Promise<FinalizeReservationResult> {
    const nowMs = input.nowMs ?? Date.now();
    const todayVn = formatVietnamQuotaDate(nowMs);

    this.rolloverIfNeeded(nowMs);
    const bucket = this.getOrRolloverUserBucket(input.callerId, todayVn, nowMs);

    const res = this.reservationsById.get(input.reservationId);
    if (!res || res.userId !== input.callerId) {
      throw new Error(`RESERVATION_NOT_FOUND: ${input.reservationId}`);
    }

    const userDailyLimit = this.resolveUserDailyLimit(res.callerRole);
    const isSameQuotaDate = res.quotaDate === this.config.currentQuotaDate;

    // Case A: Reservation was ALREADY finalized (idempotent replay OR reclaimed after stale lease expiry)
    if (res.status !== 'RESERVED' && res.status !== 'DISPATCHING') {
      const wasReclaimed =
        res.status === 'UNCONFIRMED_CONSUMED' && res.errorCode === 'STALE_LEASE_EXPIRED';

      if (wasReclaimed && input.outcome === 'COMMIT' && input.costBreakdown) {
        const rawActual = input.costBreakdown.rawEstimatedActualCostMicros;
        const accounted = input.costBreakdown.accountedCostMicros;
        res.rawEstimatedActualCostMicros = rawActual;
        if (input.verifiedUsage) {
          res.promptTokens = input.verifiedUsage.promptTokens;
          res.completionTokens = input.verifiedUsage.completionTokens;
          res.thinkingTokens = input.verifiedUsage.thinkingTokens;
          res.totalTokens = input.verifiedUsage.totalTokens;
        }
        if (accounted > res.accountedCostMicros) {
          const extraDelta = accounted - res.accountedCostMicros;
          res.accountedCostMicros = accounted;
          if (isSameQuotaDate) {
            this.config.dailyGlobalCostMicrosUsed += extraDelta;
            bucket.dailyCostMicrosUsed += extraDelta;
          }
        }
        if (input.costBreakdown.costAnomalyFlag) {
          res.costAnomalyFlag = true;
          res.anomalyReasons = Array.from(
            new Set([...res.anomalyReasons, ...input.costBreakdown.anomalyReasons])
          );
          this.config.circuitBreakerTripped = true;
          this.config.wiseBeeEnabled = false;
          this.config.circuitBreakerReason = res.anomalyReasons.join(',');
        }
      }

      return {
        ok: true,
        idempotentReplay: !wasReclaimed,
        lateFinalizationAfterReclaim: wasReclaimed,
        reservation: { ...res, anomalyReasons: [...res.anomalyReasons] },
        circuitBreakerTripped: this.config.circuitBreakerTripped,
        quotaSnapshot: {
          quotaDate: this.config.currentQuotaDate,
          dailyLimit: userDailyLimit,
          dailyUsed: bucket.dailyRequestsUsed,
          dailyRemaining: Math.max(0, userDailyLimit - bucket.dailyRequestsUsed),
        },
      };
    }

    // Active reservation (`RESERVED` or `DISPATCHING`) transitioning to terminal state:
    bucket.activeReservationsCount = Math.max(0, bucket.activeReservationsCount - 1);
    bucket.updatedAtMs = nowMs;
    res.finalizedAtMs = nowMs;
    res.latencyMs = input.latencyMs ?? Math.max(0, nowMs - res.createdAtMs);

    if (input.outcome === 'RELEASE_PRE_DISPATCH') {
      // Atomic verification inside store: ONLY allowed when status === 'RESERVED' AND dispatchedAtMs === null AND lease not expired
      if (res.status === 'RESERVED' && res.dispatchedAtMs === null && res.leaseExpiresAtMs > nowMs) {
        res.status = 'RELEASED_PRE_DISPATCH';
        res.rawEstimatedActualCostMicros = 0;
        res.accountedCostMicros = 0;
        res.errorCode = input.errorCode ?? 'PRE_DISPATCH_ABORT';

        if (isSameQuotaDate) {
          this.config.dailyGlobalRequestsUsed = Math.max(
            0,
            this.config.dailyGlobalRequestsUsed - 1
          );
          this.config.dailyGlobalCostMicrosUsed = Math.max(
            0,
            this.config.dailyGlobalCostMicrosUsed - res.reservedCostMicros
          );
          bucket.dailyRequestsUsed = Math.max(0, bucket.dailyRequestsUsed - 1);
          bucket.dailyCostMicrosUsed = Math.max(
            0,
            bucket.dailyCostMicrosUsed - res.reservedCostMicros
          );
        }
      } else {
        // Attempted pre-dispatch release after DISPATCHING or after lease expiry -> Force UNCONFIRMED_CONSUMED (no refund!)
        res.status = 'UNCONFIRMED_CONSUMED';
        res.rawEstimatedActualCostMicros = res.reservedCostMicros;
        res.accountedCostMicros = res.reservedCostMicros;
        res.errorCode = 'ILLEGAL_RELEASE_AFTER_DISPATCH_FORCED_CONSUMED';
      }
    } else if (input.outcome === 'PROVIDER_REJECTED_UNBILLED') {
      res.status = 'PROVIDER_REJECTED_UNBILLED';
      res.rawEstimatedActualCostMicros = 0;
      res.accountedCostMicros = 0;
      res.errorCode = input.errorCode ?? 'PROVIDER_4XX_UNBILLED';

      if (isSameQuotaDate) {
        this.config.dailyGlobalCostMicrosUsed = Math.max(
          0,
          this.config.dailyGlobalCostMicrosUsed - res.reservedCostMicros
        );
        bucket.dailyCostMicrosUsed = Math.max(
          0,
          bucket.dailyCostMicrosUsed - res.reservedCostMicros
        );
      }
    } else if (input.outcome === 'COMMIT') {
      res.status = 'COMMITTED';
      res.errorCode = null;

      if (input.verifiedUsage) {
        res.promptTokens = input.verifiedUsage.promptTokens;
        res.completionTokens = input.verifiedUsage.completionTokens;
        res.thinkingTokens = input.verifiedUsage.thinkingTokens;
        res.totalTokens = input.verifiedUsage.totalTokens;
      }

      const rawActual =
        input.costBreakdown?.rawEstimatedActualCostMicros ?? res.reservedCostMicros;
      const accounted = input.costBreakdown?.accountedCostMicros ?? res.reservedCostMicros;

      res.rawEstimatedActualCostMicros = rawActual;
      res.accountedCostMicros = accounted;

      if (isSameQuotaDate) {
        const costDelta = accounted - res.reservedCostMicros;
        this.config.dailyGlobalCostMicrosUsed = Math.max(
          0,
          this.config.dailyGlobalCostMicrosUsed + costDelta
        );
        bucket.dailyCostMicrosUsed = Math.max(0, bucket.dailyCostMicrosUsed + costDelta);
      }

      if (input.costBreakdown?.costAnomalyFlag) {
        res.costAnomalyFlag = true;
        res.anomalyReasons = [...input.costBreakdown.anomalyReasons];
        this.config.circuitBreakerTripped = true;
        this.config.wiseBeeEnabled = false;
        this.config.circuitBreakerReason = res.anomalyReasons.join(',');
      }
    } else {
      res.status = 'UNCONFIRMED_CONSUMED';
      res.rawEstimatedActualCostMicros = res.reservedCostMicros;
      res.accountedCostMicros = res.reservedCostMicros;
      res.errorCode = input.errorCode ?? 'UPSTREAM_TIMEOUT_OR_UNKNOWN';
    }

    return {
      ok: true,
      idempotentReplay: false,
      lateFinalizationAfterReclaim: false,
      reservation: { ...res, anomalyReasons: [...res.anomalyReasons] },
      circuitBreakerTripped: this.config.circuitBreakerTripped,
      quotaSnapshot: {
        quotaDate: this.config.currentQuotaDate,
        dailyLimit: userDailyLimit,
        dailyUsed: bucket.dailyRequestsUsed,
        dailyRemaining: Math.max(0, userDailyLimit - bucket.dailyRequestsUsed),
      },
    };
  }
}

// ============================================================================
// POSTGRESQL RPC ADAPTER (`PostgresRpcWiseBeeQuotaStore`) — R2-B3A Section II.D
// ============================================================================

export type WiseBeeRpcName =
  | 'rpc_wise_bee_get_runtime_config'
  | 'rpc_wise_bee_reserve_quota'
  | 'rpc_wise_bee_mark_dispatching'
  | 'rpc_wise_bee_finalize_reservation';

export interface WiseBeeRpcClient {
  rpc(
    fnName: WiseBeeRpcName,
    args: Record<string, unknown>
  ): Promise<{ data: unknown; error: unknown }>;
}

const RPC_ERROR_TO_HTTP_AND_CODE: Readonly<
  Record<string, { status: 400 | 403 | 409 | 429 | 503; code: WiseBeeErrorCode; message: string }>
> = Object.freeze({
  CIRCUIT_BREAKER_TRIPPED: {
    status: 503,
    code: 'CIRCUIT_BREAKER_TRIPPED',
    message: 'Trợ lý Ong Thông Thái đã tự động tạm ngưng do phát hiện sai lệch dự toán chi phí/token.',
  },
  FEATURE_DISABLED: {
    status: 503,
    code: 'FEATURE_DISABLED',
    message: 'Tính năng Trợ lý Ong Thông Thái hiện đang tắt.',
  },
  EXPIRED_OR_SKEWED_REQUEST_TIMESTAMP: {
    status: 400,
    code: 'EXPIRED_OR_SKEWED_REQUEST_TIMESTAMP',
    message: 'Yêu cầu đã hết hạn hiệu lực (quá 5 phút) hoặc đồng hồ lệch.',
  },
  ESTIMATED_TOKEN_CAP_EXCEEDED: {
    status: 400,
    code: 'ESTIMATED_TOKEN_CAP_EXCEEDED',
    message: 'Số lượng token đầu vào ước tính vượt quá ngưỡng an toàn của hệ thống.',
  },
  PROFILE_NOT_FOUND: {
    status: 403,
    code: 'PROFILE_NOT_FOUND',
    message: 'Hồ sơ người dùng không tồn tại trong hệ thống.',
  },
  ACCOUNT_DISABLED: {
    status: 403,
    code: 'ACCOUNT_DISABLED',
    message: 'Tài khoản của bạn đã bị vô hiệu hóa.',
  },
  STUDENT_PILOT_DISABLED: {
    status: 403,
    code: 'STUDENT_PILOT_DISABLED',
    message: 'Trợ lý Ong Thông Thái hiện đang tắt đối với tài khoản Học sinh trong giai đoạn Pilot.',
  },
  FORBIDDEN_ROLE: {
    status: 403,
    code: 'FORBIDDEN_ROLE',
    message: 'Tài khoản không có quyền sử dụng trợ lý trong giai đoạn Pilot.',
  },
  DUPLICATE_IN_FLIGHT: {
    status: 409,
    code: 'DUPLICATE_IN_FLIGHT',
    message: 'Yêu cầu này đang được xử lý, vui lòng không gửi trùng lặp.',
  },
  ALREADY_PROCESSED_REQUEST_ID: {
    status: 409,
    code: 'ALREADY_PROCESSED_REQUEST_ID',
    message: 'Mã yêu cầu (requestId) này đã được xử lý trước đó.',
  },
  CONCURRENT_LIMIT_EXCEEDED: {
    status: 429,
    code: 'CONCURRENT_LIMIT_EXCEEDED',
    message: 'Bạn đang có một câu hỏi chờ phản hồi. Vui lòng đợi câu trả lời hoàn tất.',
  },
  USER_DAILY_QUOTA_EXCEEDED: {
    status: 429,
    code: 'USER_DAILY_QUOTA_EXCEEDED',
    message: 'Bạn đã sử dụng hết định mức câu hỏi trong ngày hôm nay.',
  },
  GLOBAL_DAILY_REQUEST_CAP_EXCEEDED: {
    status: 429,
    code: 'GLOBAL_DAILY_REQUEST_CAP_EXCEEDED',
    message: 'Hệ thống đã đạt giới hạn số lượng câu hỏi thử nghiệm trong ngày.',
  },
  GLOBAL_DAILY_COST_CAP_EXCEEDED: {
    status: 429,
    code: 'GLOBAL_DAILY_COST_CAP_EXCEEDED',
    message: 'Ngân sách dự toán trong ngày của trợ lý thử nghiệm đã chạm trần an toàn.',
  },
});

/**
 * Dependency-Injected PostgreSQL RPC Quota Store Adapter (`PostgresRpcWiseBeeQuotaStore`).
 *
 * Security & Operational Guarantees (Section II.D):
 * 1. Calls ONLY the 3 SECURITY DEFINER RPCs (`rpc_wise_bee_reserve_quota`,
 *    `rpc_wise_bee_mark_dispatching`, `rpc_wise_bee_finalize_reservation`).
 * 2. Contains ZERO credentials and never auto-connects to Staging or Production.
 * 3. Fails closed when an RPC does not exist, fails permission checks (`42501`),
 *    times out, or returns a malformed payload.
 */
export class PostgresRpcWiseBeeQuotaStore implements WiseBeeQuotaStore {
  private rpcClient: WiseBeeRpcClient;
  private config: WiseBeeAssistantConfig;

  constructor(rpcClient: WiseBeeRpcClient, initialConfig: WiseBeeAssistantConfig) {
    if (!rpcClient || typeof rpcClient.rpc !== 'function') {
      throw new Error('INVALID_DEPENDENCY: PostgresRpcWiseBeeQuotaStore requires an injected rpcClient');
    }
    this.rpcClient = rpcClient;
    this.config = { ...initialConfig };
  }

  public getConfig(): WiseBeeAssistantConfig {
    return { ...this.config };
  }

  public updateLocalConfig(patch: Partial<WiseBeeAssistantConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  public async ReserveQuota(input: ReserveQuotaInput): Promise<ReserveQuotaResult> {
    const nowMs = input.nowMs ?? Date.now();
    const simulationMetadata = {
      simulationOnly: false,
      realPostgresVerified: false,
      replayProtectionScope:
        'BOUNDED_TO_7D_RETENTION_WINDOW_CLIENT_TIMESTAMP_NOT_TRUSTED_AFTER_CLEANUP' as const,
    };

    let rpcResponse: { data: unknown; error: unknown };
    try {
      rpcResponse = await this.rpcClient.rpc('rpc_wise_bee_reserve_quota', {
        p_caller_id: input.caller.callerId,
        p_request_id: input.requestId,
        p_request_issued_at: new Date(input.requestIssuedAtMs).toISOString(),
        p_estimated_user_input_tokens: input.estimatedUserInputTokensUpperBound ?? 300,
      });
    } catch (_err) {
      return {
        allowed: false,
        httpStatus: 503,
        errorCode: 'INTERNAL_ERROR',
        message: 'Không thể kết nối cơ sở dữ liệu để cấp phát hạn mức (Fail-Closed).',
        simulationMetadata,
      };
    }

    if (
      rpcResponse.error ||
      !rpcResponse.data ||
      typeof rpcResponse.data !== 'object' ||
      Array.isArray(rpcResponse.data)
    ) {
      return {
        allowed: false,
        httpStatus: 503,
        errorCode: 'INTERNAL_ERROR',
        message: 'Lỗi thực thi RPC cấp phát hạn mức hoặc không đủ quyền truy cập (Fail-Closed).',
        simulationMetadata,
      };
    }

    const payload = rpcResponse.data as Record<string, unknown>;
    if (typeof payload.allowed !== 'boolean') {
      return {
        allowed: false,
        httpStatus: 503,
        errorCode: 'INTERNAL_ERROR',
        message: 'Phản hồi từ RPC cấp phát hạn mức không đúng định dạng hợp đồng (Fail-Closed).',
        simulationMetadata,
      };
    }

    if (!payload.allowed) {
      const rawErrCode = typeof payload.error_code === 'string' ? payload.error_code : '';
      const mapped = RPC_ERROR_TO_HTTP_AND_CODE[rawErrCode];
      if (!mapped) {
        return {
          allowed: false,
          httpStatus: 503,
          errorCode: 'INTERNAL_ERROR',
          message: 'Từ chối cấp phát hạn mức từ cơ sở dữ liệu (Fail-Closed).',
          simulationMetadata,
        };
      }
      if (mapped.code === 'CIRCUIT_BREAKER_TRIPPED') {
        this.config.circuitBreakerTripped = true;
        this.config.wiseBeeEnabled = false;
      }
      return {
        allowed: false,
        httpStatus: mapped.status,
        errorCode: mapped.code,
        message: mapped.message,
        simulationMetadata,
      };
    }

    if (typeof payload.reservation_id !== 'string' || payload.reservation_id.trim() === '') {
      return {
        allowed: false,
        httpStatus: 503,
        errorCode: 'INTERNAL_ERROR',
        message: 'RPC cấp phát hạn mức thiếu mã reservation_id hợp lệ (Fail-Closed).',
        simulationMetadata,
      };
    }

    const reservedCost = Number(payload.reserved_cost_micros ?? input.reservedCostMicros);
    const quotaDate =
      typeof payload.quota_date === 'string'
        ? payload.quota_date
        : formatVietnamQuotaDate(nowMs);
    const dailyLimit = Number(
      payload.daily_limit ??
        (input.caller.callerRole === 'admin'
          ? this.config.adminDailyLimit
          : input.caller.callerRole === 'student'
            ? this.config.studentDailyLimit
            : this.config.teacherDailyLimit)
    );
    const dailyUsed = Number(payload.daily_used ?? 1);
    const dailyRemaining = Number(payload.daily_remaining ?? Math.max(0, dailyLimit - dailyUsed));

    const reservation: ReservationRecord = {
      reservationId: payload.reservation_id,
      requestId: input.requestId,
      userId: input.caller.callerId,
      callerRole: input.caller.callerRole,
      quotaDate,
      status: 'RESERVED',
      reservedCostMicros: reservedCost,
      rawEstimatedActualCostMicros: 0,
      accountedCostMicros: reservedCost,
      promptTokens: 0,
      completionTokens: 0,
      thinkingTokens: 0,
      totalTokens: 0,
      latencyMs: null,
      errorCode: null,
      costAnomalyFlag: false,
      anomalyReasons: [],
      createdAtMs: nowMs,
      dispatchedAtMs: null,
      leaseExpiresAtMs: nowMs + this.config.reservationLeaseSeconds * 1000,
      finalizedAtMs: null,
    };

    return {
      allowed: true,
      httpStatus: 200,
      reservation,
      quotaSnapshot: {
        quotaDate,
        dailyLimit,
        dailyUsed,
        dailyRemaining,
      },
      simulationMetadata,
    };
  }

  public async MarkDispatching(input: MarkDispatchingInput): Promise<MarkDispatchingResult> {
    const nowMs = input.nowMs ?? Date.now();

    let rpcResponse: { data: unknown; error: unknown };
    try {
      rpcResponse = await this.rpcClient.rpc('rpc_wise_bee_mark_dispatching', {
        p_caller_id: input.callerId,
        p_reservation_id: input.reservationId,
      });
    } catch (_err) {
      // Network error or timeout during MarkDispatching: outcome is UNKNOWN -> Fail-closed (do not refund, do not call provider!)
      return {
        ok: false,
        errorCode: 'DISPATCH_STATE_CONFLICT',
        message: 'Lỗi kết nối hoặc timeout khi gọi rpc_wise_bee_mark_dispatching (kết quả không xác định).',
        outcomeKnown: false,
        verifiedStillReservedPreDispatch: false,
      };
    }

    if (
      rpcResponse.error ||
      !rpcResponse.data ||
      typeof rpcResponse.data !== 'object' ||
      Array.isArray(rpcResponse.data)
    ) {
      return {
        ok: false,
        errorCode: 'DISPATCH_STATE_CONFLICT',
        message: 'Phản hồi từ rpc_wise_bee_mark_dispatching không hợp lệ hoặc bị từ chối quyền.',
        outcomeKnown: false,
        verifiedStillReservedPreDispatch: false,
      };
    }

    const payload = rpcResponse.data as Record<string, unknown>;
    if (typeof payload.ok !== 'boolean') {
      return {
        ok: false,
        errorCode: 'DISPATCH_STATE_CONFLICT',
        message: 'Phản hồi từ rpc_wise_bee_mark_dispatching thiếu trường trạng thái ok.',
        outcomeKnown: false,
        verifiedStillReservedPreDispatch: false,
      };
    }

    if (!payload.ok) {
      return {
        ok: false,
        errorCode: 'DISPATCH_STATE_CONFLICT',
        message: 'Không thể chuyển trạng thái sang DISPATCHING trong cơ sở dữ liệu.',
        outcomeKnown: payload.outcome_known === true,
        verifiedStillReservedPreDispatch: payload.verified_still_reserved_pre_dispatch === true,
      };
    }

    return {
      ok: true,
      outcomeKnown: true,
      verifiedStillReservedPreDispatch: false,
    };
  }

  public async FinalizeReservation(
    input: FinalizeReservationInput
  ): Promise<FinalizeReservationResult> {
    const nowMs = input.nowMs ?? Date.now();

    let rpcResponse: { data: unknown; error: unknown };
    try {
      rpcResponse = await this.rpcClient.rpc('rpc_wise_bee_finalize_reservation', {
        p_caller_id: input.callerId,
        p_reservation_id: input.reservationId,
        p_outcome: input.outcome,
        p_prompt_tokens: input.verifiedUsage ? input.verifiedUsage.promptTokens : null,
        p_completion_tokens: input.verifiedUsage ? input.verifiedUsage.completionTokens : null,
        p_thinking_tokens: input.verifiedUsage ? input.verifiedUsage.thinkingTokens : null,
        p_total_tokens: input.verifiedUsage ? input.verifiedUsage.totalTokens : null,
        p_latency_ms: input.latencyMs ?? null,
        p_error_code: input.errorCode ?? null,
      });
    } catch (_err) {
      throw new Error('RPC_FINALIZE_RESERVATION_TRANSPORT_ERROR');
    }

    if (
      rpcResponse.error ||
      !rpcResponse.data ||
      typeof rpcResponse.data !== 'object' ||
      Array.isArray(rpcResponse.data)
    ) {
      throw new Error('RPC_FINALIZE_RESERVATION_INVALID_RESPONSE');
    }

    const payload = rpcResponse.data as Record<string, unknown>;
    if (payload.ok !== true) {
      throw new Error(`RPC_FINALIZE_RESERVATION_REJECTED: ${String(payload.error_code ?? 'UNKNOWN')}`);
    }

    const circuitTripped = payload.circuit_breaker_tripped === true;
    const costAnomaly = payload.cost_anomaly_flag === true;
    const anomalyReasonStr =
      typeof payload.anomaly_reason === 'string' && payload.anomaly_reason.length > 0
        ? payload.anomaly_reason
        : '';

    if (circuitTripped || costAnomaly) {
      this.config.circuitBreakerTripped = true;
      this.config.wiseBeeEnabled = false;
      this.config.circuitBreakerReason = anomalyReasonStr || 'RPC_COST_ANOMALY';
    }

    const quotaDate =
      typeof payload.quota_date === 'string'
        ? payload.quota_date
        : formatVietnamQuotaDate(nowMs);
    const dailyLimit = Number(payload.daily_limit ?? this.config.teacherDailyLimit);
    const dailyUsed = Number(payload.daily_used ?? 1);
    const dailyRemaining = Number(payload.daily_remaining ?? Math.max(0, dailyLimit - dailyUsed));

    const reservation: ReservationRecord = {
      reservationId: input.reservationId,
      requestId: '00000000-0000-4000-8000-000000000000',
      userId: input.callerId,
      callerRole: 'teacher',
      quotaDate,
      status: (payload.status as ReservationStatus) ?? 'COMMITTED',
      reservedCostMicros: Number(payload.reserved_cost_micros ?? 2000),
      rawEstimatedActualCostMicros: Number(payload.raw_estimated_actual_cost_micros ?? 0),
      accountedCostMicros: Number(payload.accounted_cost_micros ?? 0),
      promptTokens: input.verifiedUsage?.promptTokens ?? 0,
      completionTokens: input.verifiedUsage?.completionTokens ?? 0,
      thinkingTokens: input.verifiedUsage?.thinkingTokens ?? 0,
      totalTokens: input.verifiedUsage?.totalTokens ?? 0,
      latencyMs: input.latencyMs ?? null,
      errorCode: input.errorCode ?? null,
      costAnomalyFlag: costAnomaly,
      anomalyReasons: anomalyReasonStr ? anomalyReasonStr.split(',') : [],
      createdAtMs: nowMs,
      dispatchedAtMs: nowMs,
      leaseExpiresAtMs: nowMs,
      finalizedAtMs: nowMs,
    };

    return {
      ok: true,
      idempotentReplay: payload.idempotent_replay === true,
      lateFinalizationAfterReclaim: payload.late_finalization_after_reclaim === true,
      reservation,
      circuitBreakerTripped: circuitTripped,
      quotaSnapshot: {
        quotaDate,
        dailyLimit,
        dailyUsed,
        dailyRemaining,
      },
    };
  }
}
