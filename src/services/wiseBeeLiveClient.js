// src/services/wiseBeeLiveClient.js
// Wise Bee Gemini V1 (Phase 1) — Live Edge Function Client & Dispatcher
// Chỉ kết nối tới Supabase Edge Function `wise-bee-assistant` khi cờ `VITE_ENABLE_WISE_BEE_LIVE === 'true'`.
// Tuyệt đối không giữ GEMINI_API_KEY, không lưu hội thoại vào Web Storage, chỉ gửi tối đa 4 lượt gần nhất từ RAM.

import {
  inspectQuestionSafety,
  isWiseBeeMockFeatureEnabled,
  requestWiseBeeMockReply,
  VALID_WISE_BEE_ROLES,
  WISE_BEE_MOCK_IDENTITY_LABEL,
} from './wiseBeeClient.js';

export const WISE_BEE_LIVE_IDENTITY_LABEL = 'Kết nối Gemini AI (Trực tiếp)';
export const WISE_BEE_LIVE_FUNCTION_NAME = 'wise-bee-assistant';
export const WISE_BEE_DEFAULT_LESSON_ID = 'general-primary-study';
export const MAX_HISTORY_TURNS_TO_SEND = 4;

/**
 * Kiểm tra công tắc kết nối trực tiếp Backend Gemini (Feature Gate).
 * Mặc định TẮT (false) trên mọi môi trường (kể cả Production), chỉ bật khi
 * `VITE_ENABLE_WISE_BEE_LIVE === 'true'` được cấu hình tường minh.
 */
export function isWiseBeeLiveFeatureEnabled(env) {
  if (!env || typeof env !== 'object') {
    return false;
  }
  return env.VITE_ENABLE_WISE_BEE_LIVE === 'true';
}

export function isWiseBeeAppMountEnabled(env) {
  return isWiseBeeMockFeatureEnabled(env) || isWiseBeeLiveFeatureEnabled(env);
}

export function generateWiseBeeRequestId() {
  if (typeof globalThis !== 'undefined' && typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function normalizeRecentHistoryForLive(conversationHistory) {
  if (!Array.isArray(conversationHistory) || conversationHistory.length === 0) {
    return [];
  }
  return conversationHistory
    .slice(-MAX_HISTORY_TURNS_TO_SEND)
    .filter(
      (item) =>
        item &&
        (item.sender === 'user' || item.sender === 'assistant') &&
        typeof item.text === 'string' &&
        item.text.trim() !== ''
    )
    .map((item) => ({
      sender: item.sender,
      text: item.text.trim().slice(0, 240),
    }));
}

function isWiseBeeErrorRetryable(errorCode, httpStatus) {
  if (httpStatus === 502 || httpStatus === 504) return true;
  return (
    errorCode === 'UPSTREAM_PROVIDER_ERROR' ||
    errorCode === 'LIVE_NETWORK_ERROR' ||
    errorCode === 'DISPATCH_STATE_CONFLICT'
  );
}

/**
 * Gửi câu hỏi trực tiếp tới Edge Function `wise-bee-assistant` (Gemini Backend).
 * - Chỉ truyền tối đa 4 lượt gần nhất từ RAM phiên (`conversationHistory`), không đọc/ghi storage.
 * - Không gửi `userId` hay `role` giả mạo từ client; Backend tự xác thực JWT + `public.profiles`.
 */
export async function requestWiseBeeLiveReply({
  role,
  question,
  conversationHistory = [],
  lessonId = WISE_BEE_DEFAULT_LESSON_ID,
  featureEnabled = typeof import.meta !== 'undefined' && import.meta.env
    ? isWiseBeeLiveFeatureEnabled(import.meta.env)
    : false,
  fetchImpl = typeof fetch === 'function' ? fetch.bind(globalThis) : null,
  supabaseClient = null,
  supabaseUrl = undefined,
  supabaseAnonKey = undefined,
  accessToken = '',
} = {}) {
  if (!featureEnabled) {
    return {
      ok: false,
      error: {
        code: 'FEATURE_DISABLED',
        message: 'Tính năng kết nối Gemini của Ong Thông Thái hiện đang tắt.',
        retryable: false,
      },
    };
  }

  const validRole = VALID_WISE_BEE_ROLES.includes(role) ? role : null;
  if (!validRole) {
    return {
      ok: false,
      error: {
        code: 'UNAUTHORIZED_ROLE',
        message: 'Tài khoản hiện tại không có quyền sử dụng Ong Thông Thái.',
        retryable: false,
      },
    };
  }

  const safetyCheck = inspectQuestionSafety(question, validRole);
  if (!safetyCheck.allowed) {
    return {
      ok: false,
      error: {
        code: safetyCheck.reasonCode,
        message: safetyCheck.userMessage,
        retryable: false,
      },
    };
  }

  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      error: {
        code: 'LIVE_NETWORK_ERROR',
        message: 'Trình duyệt hiện chưa sẵn sàng gửi yêu cầu mạng.',
        retryable: true,
      },
    };
  }

  // Luôn đồng bộ địa chỉ Supabase & Anon Key qua chốt chặn môi trường `src/lib/supabase.js`
  // (không đọc trực tiếp `import.meta.env.VITE_SUPABASE_URL` chưa qua kiểm soát).
  let supabaseModule = null;
  if (!supabaseClient || supabaseUrl === undefined || supabaseAnonKey === undefined) {
    try {
      supabaseModule = await import('../lib/supabase.js');
    } catch (_err) {
      supabaseModule = null;
    }
  }

  const activeClient = supabaseClient || supabaseModule?.supabase || null;

  let resolvedUrl = '';
  let resolvedAnonKey = '';
  if (supabaseUrl !== undefined || supabaseAnonKey !== undefined) {
    resolvedUrl = typeof supabaseUrl === 'string' ? supabaseUrl.trim().replace(/\/+$/, '') : '';
    resolvedAnonKey = typeof supabaseAnonKey === 'string' ? supabaseAnonKey.trim() : '';
  } else if (supabaseModule?.isSupabaseConfigured === true) {
    resolvedUrl =
      typeof supabaseModule.supabaseUrl === 'string'
        ? supabaseModule.supabaseUrl.trim().replace(/\/+$/, '')
        : '';
    resolvedAnonKey =
      typeof supabaseModule.supabaseAnonKey === 'string'
        ? supabaseModule.supabaseAnonKey.trim()
        : '';
  }

  if (!resolvedUrl || !resolvedAnonKey) {
    return {
      ok: false,
      error: {
        code: 'FEATURE_DISABLED',
        message: 'Cấu hình máy chủ Supabase chưa hợp lệ hoặc đã bị chặn theo môi trường (Fail-Closed).',
        retryable: false,
      },
    };
  }

  let resolvedToken = typeof accessToken === 'string' ? accessToken.trim() : '';
  if (!resolvedToken && activeClient?.auth && typeof activeClient.auth.getSession === 'function') {
    try {
      const sessionRes = await activeClient.auth.getSession();
      resolvedToken = sessionRes?.data?.session?.access_token?.trim() || '';
    } catch (_err) {
      resolvedToken = '';
    }
  }

  if (!resolvedToken) {
    return {
      ok: false,
      error: {
        code: 'AUTH_REQUIRED',
        message: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại để hỏi Ong Thông Thái.',
        retryable: false,
      },
    };
  }

  const endpointUrl = `${resolvedUrl}/functions/v1/${WISE_BEE_LIVE_FUNCTION_NAME}`;
  const payload = {
    requestId: generateWiseBeeRequestId(),
    requestIssuedAt: new Date().toISOString(),
    question: safetyCheck.sanitizedQuestion,
    lessonId:
      typeof lessonId === 'string' && lessonId.trim() ? lessonId.trim() : WISE_BEE_DEFAULT_LESSON_ID,
    conversationHistory: normalizeRecentHistoryForLive(conversationHistory),
  };

  let response;
  try {
    response = await fetchImpl(endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resolvedToken}`,
        apikey: resolvedAnonKey,
      },
      body: JSON.stringify(payload),
    });
  } catch (_netErr) {
    return {
      ok: false,
      error: {
        code: 'LIVE_NETWORK_ERROR',
        message: 'Không thể kết nối tới Ong Thông Thái lúc này. Vui lòng kiểm tra mạng và thử lại!',
        retryable: true,
      },
    };
  }

  let json = null;
  try {
    json = await response.json();
  } catch (_parseErr) {
    json = null;
  }

  if (!response.ok || !json || json.ok !== true) {
    const errorCode =
      json && typeof json.errorCode === 'string' ? json.errorCode : 'LIVE_HTTP_ERROR';
    const message =
      json && typeof json.message === 'string'
        ? json.message
        : 'Ong Thông Thái tạm thời chưa trả lời được. Vui lòng thử lại sau.';
    const retryable =
      json && typeof json.retryable === 'boolean'
        ? json.retryable
        : isWiseBeeErrorRetryable(errorCode, response.status);
    return {
      ok: false,
      error: {
        code: errorCode,
        message,
        retryable,
      },
    };
  }

  const mode = json.mode === 'gemini_live' ? 'gemini_live' : 'mock_r2_b1';
  const isMock = mode !== 'gemini_live';

  return {
    ok: true,
    data: {
      role: validRole,
      reply: json.reply,
      isMock,
      mode,
      reservationId: json.reservationId || null,
      followUpSuggestions: Array.isArray(json.followUpSuggestions) ? json.followUpSuggestions : [],
      quota: json.quota && typeof json.quota === 'object' ? json.quota : null,
      mockLabel: isMock ? WISE_BEE_MOCK_IDENTITY_LABEL : WISE_BEE_LIVE_IDENTITY_LABEL,
    },
  };
}

/**
 * Hàm điều phối duy nhất từ UI: chọn Live BFF nếu bật cờ Live, ngược lại dùng Mock cục bộ (chỉ khi bật Mock/DEV).
 */
export async function requestWiseBeeAssistantReply({
  useLiveMode = false,
  ...params
} = {}) {
  if (useLiveMode) {
    return requestWiseBeeLiveReply({
      ...params,
      featureEnabled: params.featureEnabled !== undefined ? params.featureEnabled : true,
    });
  }
  return requestWiseBeeMockReply(params);
}
