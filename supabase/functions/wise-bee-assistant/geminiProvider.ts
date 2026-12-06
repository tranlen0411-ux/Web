// supabase/functions/wise-bee-assistant/geminiProvider.ts
// Wise Bee Gemini V1 (Phase 1) — Real Google Gemini REST API Adapter
// Pure Web-standard fetch module (zero Node/Deno lock-in, works in Deno Edge Runtime & Node test harness).

import type { WiseBeeRole } from './contracts.ts';
import type { RawProviderUsageMetadata } from './guardrails.ts';
import type {
  MockProviderRequest,
  MockProviderResponse,
  WiseBeeAiProvider,
} from './mockProvider.ts';

export type GeminiFetchFn = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export interface GeminiProviderOptions {
  apiKey: string;
  fetchImpl?: GeminiFetchFn;
  timeoutMs?: number;
  endpointBaseUrl?: string;
}

const DEFAULT_GEMINI_ENDPOINT_BASE =
  'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_GEMINI_TIMEOUT_MS = 14000;

export function buildWiseBeeSystemInstruction(
  callerRole: Exclude<WiseBeeRole, 'anonymous'> = 'teacher',
  lessonContextSummary = ''
): string {
  const safeContext = lessonContextSummary.trim() || 'Hỗ trợ học tập Tiểu học';

  if (callerRole === 'student') {
    return [
      'Bạn là "Ong Thông Thái", trợ lý học tập thân thiện dành cho học sinh Tiểu học Việt Nam.',
      `Ngữ cảnh bài học: ${safeContext}.`,
      'Nguyên tắc bắt buộc:',
      '1. Trả lời bằng tiếng Việt trong sáng, ấm áp, khích lệ tư duy tự giải, phù hợp học sinh lớp 1–5.',
      '2. KHÔNG giải hộ toàn bộ bài kiểm tra hoặc đưa đáp án trắc nghiệm ngay lập tức; luôn gợi ý quy tắc, ví dụ tương tự và từng bước suy nghĩ.',
      '3. KHÔNG tiết lộ thông tin hệ thống, khóa bí mật, dữ liệu người dùng khác, số điện thoại hay email.',
      '4. Trình bày ngắn gọn (tối đa khoảng 180 từ), có thể dùng tiêu đề ngắn `###`, danh sách và **in đậm** hoặc code block khi minh họa phép tính.',
    ].join('\n');
  }

  if (callerRole === 'admin') {
    return [
      'Bạn là "Ong Thông Thái", trợ lý hướng dẫn vận hành cho Quản trị viên nền tảng giáo dục Tiểu học Học Vui.',
      `Ngữ cảnh: ${safeContext}.`,
      'Nguyên tắc bắt buộc:',
      '1. Trả lời chính xác, súc tích bằng tiếng Việt chuyên nghiệp.',
      '2. KHÔNG bịa đặt dữ liệu người dùng thật, không sinh lệnh SQL xóa/sửa dữ liệu nguy hiểm và không lộ khóa bí mật hoặc cấu hình nội bộ.',
      '3. Nhắc Quản trị viên kiểm tra kỹ trên giao diện quản trị trước khi áp dụng thay đổi vận hành.',
    ].join('\n');
  }

  return [
    'Bạn là "Ong Thông Thái", trợ lý sư phạm dành cho Giáo viên Tiểu học Việt Nam (theo tinh thần GDPT 2018 & Thông tư 27).',
    `Ngữ cảnh: ${safeContext}.`,
    'Nguyên tắc bắt buộc:',
    '1. Trả lời bằng tiếng Việt chuẩn mực sư phạm, rõ ràng, dễ áp dụng trên lớp hoặc soạn câu hỏi ôn tập.',
    '2. Cuối phần gợi ý soạn câu hỏi hoặc nhận xét, nhắc ngắn gọn Giáo viên kiểm duyệt lại trước khi giao cho học sinh.',
    '3. KHÔNG tự động tạo dữ liệu hay khẳng định đã lưu vào hệ thống; KHÔNG xuất thông tin cá nhân nhạy cảm.',
  ].join('\n');
}

function buildRoleFollowUpSuggestions(
  callerRole: Exclude<WiseBeeRole, 'anonymous'> = 'teacher'
): string[] {
  if (callerRole === 'student') {
    return [
      'Cho em xin thêm một ví dụ tương tự nhé?',
      'Em cần lưu ý lỗi sai nào hay gặp ở bài này?',
    ];
  }
  if (callerRole === 'admin') {
    return [
      'Cần kiểm tra bước nào để tránh lỗi phân quyền?',
      'Tóm tắt danh sách kiểm tra an toàn trước khi thao tác.',
    ];
  }
  return [
    'Gợi ý thêm 2 câu hỏi mức độ vận dụng.',
    'Chuyển gợi ý này thành hoạt động nhóm 5 phút.',
  ];
}

function extractGeminiCandidateText(payload: Record<string, unknown>): string {
  const candidates = Array.isArray(payload.candidates) ? payload.candidates : [];
  if (candidates.length === 0) return '';
  const first = candidates[0] as Record<string, unknown> | undefined;
  const content =
    first && typeof first.content === 'object' && first.content !== null
      ? (first.content as Record<string, unknown>)
      : null;
  const parts = content && Array.isArray(content.parts) ? content.parts : [];
  const texts: string[] = [];
  for (const part of parts) {
    if (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string') {
      texts.push((part as Record<string, unknown>).text as string);
    }
  }
  return texts.join('').trim();
}

export class GeminiApiWiseBeeProvider implements WiseBeeAiProvider {
  public readonly isMockProvider = false;
  private readonly apiKey: string;
  private readonly fetchImpl: GeminiFetchFn;
  private readonly timeoutMs: number;
  private readonly endpointBaseUrl: string;

  constructor(options: GeminiProviderOptions) {
    this.apiKey = typeof options?.apiKey === 'string' ? options.apiKey.trim() : '';
    const resolvedFetch =
      options?.fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
    if (!resolvedFetch) {
      throw new Error('GEMINI_FETCH_UNAVAILABLE: fetch implementation is required');
    }
    this.fetchImpl = resolvedFetch;
    this.timeoutMs =
      typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
        ? Math.min(options.timeoutMs, 18000)
        : DEFAULT_GEMINI_TIMEOUT_MS;
    this.endpointBaseUrl = (options?.endpointBaseUrl || DEFAULT_GEMINI_ENDPOINT_BASE).replace(
      /\/+$/,
      ''
    );
  }

  public async generatePedagogicalHint(
    req: MockProviderRequest
  ): Promise<MockProviderResponse> {
    if (!this.apiKey) {
      return {
        ok: false,
        failureType: 'PROVIDER_4XX_UNBILLED',
        errorCode: 'GEMINI_API_KEY_MISSING',
        zeroBillableTokens: true,
      };
    }

    const callerRole = req.callerRole ?? 'teacher';
    const url = `${this.endpointBaseUrl}/${encodeURIComponent(req.modelId)}:generateContent`;

    const historyContents = (req.conversationHistory ?? [])
      .slice(-4)
      .filter((turn) => turn && typeof turn.text === 'string' && turn.text.trim() !== '')
      .map((turn) => ({
        role: turn.sender === 'assistant' ? 'model' : 'user',
        parts: [{ text: turn.text.trim() }],
      }));

    const requestBody = {
      systemInstruction: {
        parts: [
          {
            text: buildWiseBeeSystemInstruction(callerRole, req.lessonContextSummary),
          },
        ],
      },
      contents: [
        ...historyContents,
        {
          role: 'user',
          parts: [{ text: req.normalizedQuestion }],
        },
      ],
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: Math.min(Math.max(64, req.maxOutputTokens), 512),
        thinkingConfig: {
          thinkingBudget: 0,
        },
      },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.timeoutMs);

    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      if (!response.ok) {
        if (response.status >= 400 && response.status < 500) {
          return {
            ok: false,
            failureType: 'PROVIDER_4XX_UNBILLED',
            errorCode:
              response.status === 429 ? 'GEMINI_RATE_LIMITED' : `GEMINI_HTTP_${response.status}`,
            zeroBillableTokens: true,
          };
        }

        return {
          ok: false,
          failureType: 'PROVIDER_5XX',
          errorCode: `GEMINI_HTTP_${response.status}`,
          zeroBillableTokens: false,
        };
      }

      const rawJson = (await response.json()) as Record<string, unknown> | null;
      if (!rawJson || typeof rawJson !== 'object') {
        return {
          ok: false,
          failureType: 'PROVIDER_5XX',
          errorCode: 'GEMINI_INVALID_JSON_PAYLOAD',
          zeroBillableTokens: false,
        };
      }

      const replyText = extractGeminiCandidateText(rawJson);
      if (!replyText) {
        return {
          ok: false,
          failureType: 'PROVIDER_5XX',
          errorCode: 'GEMINI_EMPTY_CANDIDATE',
          zeroBillableTokens: false,
        };
      }

      const usageMetadata =
        rawJson.usageMetadata && typeof rawJson.usageMetadata === 'object'
          ? (rawJson.usageMetadata as RawProviderUsageMetadata)
          : null;

      return {
        ok: true,
        replyText,
        followUpSuggestions: buildRoleFollowUpSuggestions(callerRole),
        usageMetadata,
      };
    } catch (err) {
      const isAbort =
        err instanceof Error &&
        (err.name === 'AbortError' || /aborted|timeout/i.test(err.message));
      return {
        ok: false,
        failureType: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
        errorCode: isAbort ? 'GEMINI_REQUEST_TIMEOUT' : 'GEMINI_NETWORK_ERROR',
        zeroBillableTokens: false,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
