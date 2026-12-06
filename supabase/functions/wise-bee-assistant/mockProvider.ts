// supabase/functions/wise-bee-assistant/mockProvider.ts
// Wise Bee Gemini V1 (R2-B1) — Local Mock AI Provider (ZERO Live Gemini Calls, ZERO API Keys)
// Pure TypeScript module (zero remote URL imports) for both Deno Edge Runtime and Node.js Contract Tests.

import type { RawProviderUsageMetadata } from './guardrails.ts';
import type { WiseBeeConversationTurn, WiseBeeRole } from './contracts.ts';

export type MockProviderScenario =
  | 'normal'
  | 'timeout'
  | 'network_error'
  | 'provider_429_unbilled'
  | 'missing_usage_metadata'
  | 'unexpected_thinking_tokens'
  | 'cost_overrun'
  | 'unsafe_html_output';

export interface MockProviderRequest {
  reservationId: string;
  requestId: string;
  modelId: 'gemini-2.5-flash-lite' | 'gemini-2.5-flash';
  callerRole?: Exclude<WiseBeeRole, 'anonymous'>;
  lessonId: string;
  lessonContextSummary: string;
  normalizedQuestion: string;
  conversationHistory?: readonly WiseBeeConversationTurn[];
  maxOutputTokens: number;
  thinkingBudget: 0;
  tools: readonly [];
}

export interface MockProviderSuccessResponse {
  ok: true;
  replyText: string;
  followUpSuggestions: string[];
  usageMetadata: RawProviderUsageMetadata | null;
}

export interface MockProviderFailureResponse {
  ok: false;
  failureType: 'TIMEOUT' | 'NETWORK_ERROR' | 'PROVIDER_4XX_UNBILLED' | 'PROVIDER_5XX';
  errorCode: string;
  zeroBillableTokens: boolean;
}

export type MockProviderResponse = MockProviderSuccessResponse | MockProviderFailureResponse;

export interface WiseBeeAiProvider {
  readonly isMockProvider: boolean;
  generatePedagogicalHint(req: MockProviderRequest): Promise<MockProviderResponse>;
}

/**
 * Deterministic Mock Provider for R2-B1 Local Verification.
 * Tracks every invocation by `reservationId` and `requestId` so tests can assert:
 * - Zero calls when auth/guardrails/quota/kill-switch reject a request.
 * - At-most-once invocation per `reservationId`.
 */
export class DeterministicMockWiseBeeProvider implements WiseBeeAiProvider {
  public readonly isMockProvider = true as const;
  private scenario: MockProviderScenario = 'normal';
  private callCount = 0;
  private callsByReservationId: Map<string, number> = new Map();
  private callsByRequestId: Map<string, number> = new Map();

  constructor(initialScenario: MockProviderScenario = 'normal') {
    this.scenario = initialScenario;
  }

  public setScenario(scenario: MockProviderScenario): void {
    this.scenario = scenario;
  }

  public getCallCount(): number {
    return this.callCount;
  }

  public getCallsForReservation(reservationId: string): number {
    return this.callsByReservationId.get(reservationId) ?? 0;
  }

  public getCallsForRequest(requestId: string): number {
    return this.callsByRequestId.get(requestId) ?? 0;
  }

  public async generatePedagogicalHint(req: MockProviderRequest): Promise<MockProviderResponse> {
    // Hard invariant check: Tool calling and non-zero thinking budget must never be passed
    if (req.thinkingBudget !== 0 || (Array.isArray(req.tools) && req.tools.length > 0)) {
      return {
        ok: false,
        failureType: 'PROVIDER_4XX_UNBILLED',
        errorCode: 'INVALID_GENERATION_CONFIG',
        zeroBillableTokens: true,
      };
    }

    const prevResCalls = this.callsByReservationId.get(req.reservationId) ?? 0;
    if (prevResCalls >= 1) {
      throw new Error(
        `CRITICAL_INVARIANT_VIOLATION: Reservation ${req.reservationId} invoked provider more than once!`
      );
    }

    this.callCount += 1;
    this.callsByReservationId.set(req.reservationId, prevResCalls + 1);
    this.callsByRequestId.set(req.requestId, (this.callsByRequestId.get(req.requestId) ?? 0) + 1);

    if (this.scenario === 'timeout') {
      return {
        ok: false,
        failureType: 'TIMEOUT',
        errorCode: 'UPSTREAM_TIMEOUT',
        zeroBillableTokens: false, // Provider may have already processed tokens before timeout!
      };
    }

    if (this.scenario === 'network_error') {
      return {
        ok: false,
        failureType: 'NETWORK_ERROR',
        errorCode: 'UPSTREAM_NETWORK_ERROR',
        zeroBillableTokens: false, // Dispatched over network; outcome unknown!
      };
    }

    if (this.scenario === 'provider_429_unbilled') {
      return {
        ok: false,
        failureType: 'PROVIDER_4XX_UNBILLED',
        errorCode: 'PROVIDER_RATE_LIMITED_429',
        zeroBillableTokens: true,
      };
    }

    const defaultReply =
      'Chào Thầy/Cô! Ong Thông Thái gợi ý chia hoạt động thành 3 bước trực quan: (1) Khởi động bằng ví dụ thực tế gần gũi, (2) Đặt câu hỏi gợi mở để học sinh tự nêu quy tắc, (3) Luyện tập nhanh theo cặp.';
    const defaultSuggestions = [
      'Gợi ý thêm câu hỏi khởi động ngắn',
      'Cách giúp học sinh hay nhầm lẫn bước tính',
    ];

    if (this.scenario === 'missing_usage_metadata') {
      return {
        ok: true,
        replyText: defaultReply,
        followUpSuggestions: defaultSuggestions,
        usageMetadata: null,
      };
    }

    if (this.scenario === 'unexpected_thinking_tokens') {
      return {
        ok: true,
        replyText: defaultReply,
        followUpSuggestions: defaultSuggestions,
        usageMetadata: {
          promptTokenCount: 220,
          candidatesTokenCount: 110,
          thoughtsTokenCount: 250, // Violates maxThinkingTokensCap = 0
          totalTokenCount: 580,
        },
      };
    }

    if (this.scenario === 'cost_overrun') {
      return {
        ok: true,
        replyText: defaultReply,
        followUpSuggestions: defaultSuggestions,
        usageMetadata: {
          promptTokenCount: 800,
          candidatesTokenCount: 1200, // High output tokens -> rawEstimatedActualCostMicros = 3240 > reservedCostMicros (2000)
          thoughtsTokenCount: 0,
          totalTokenCount: 2000,
        },
      };
    }

    if (this.scenario === 'unsafe_html_output') {
      return {
        ok: true,
        replyText: '<script>alert("xss")</script>',
        followUpSuggestions: defaultSuggestions,
        usageMetadata: {
          promptTokenCount: 180,
          candidatesTokenCount: 60,
          thoughtsTokenCount: 0,
          totalTokenCount: 240,
        },
      };
    }

    return {
      ok: true,
      replyText: defaultReply,
      followUpSuggestions: defaultSuggestions,
      usageMetadata: {
        promptTokenCount: 210,
        candidatesTokenCount: 95,
        thoughtsTokenCount: 0,
        totalTokenCount: 305,
      },
    };
  }
}
