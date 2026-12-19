// src/services/wiseBeeKnowledgeClient.js
// Wise Bee Offline Knowledge Assistant V1 (Phase 4) — Authenticated HTTP Service Client
// * Calls ONLY Supabase Edge Function `/functions/v1/wise-bee-knowledge` using caller JWT + apikey
// * ZERO service_role key on frontend, ZERO direct PostgREST `rpc_wbk_*` calls, ZERO external AI APIs
// * ZERO silent fallback to Gemini / OpenAI / wise-bee-assistant

import { generateWiseBeeRequestId } from './wiseBeeLiveClient.js';

export const WISE_BEE_OFFLINE_FUNCTION_NAME = 'wise-bee-knowledge';
export const WISE_BEE_OFFLINE_IDENTITY_LABEL = 'Kho tri thức nhà trường • Không dùng AI ngoài';

export const WISE_BEE_OFFLINE_SUBJECT_OPTIONS = Object.freeze([
  { value: 'toan', label: 'Toán', icon: '📐' },
  { value: 'tieng-viet', label: 'Tiếng Việt', icon: '📖' },
  { value: 'ky-nang-hoc-tap', label: 'Kỹ năng học tập', icon: '💡' },
  { value: 'huong-dan-web', label: 'Hướng dẫn Học Vui', icon: '🏫' },
  { value: 'khac', label: 'Chủ đề khác', icon: '📚' },
]);

export const WISE_BEE_OFFLINE_SUBJECT_LABELS = Object.freeze({
  toan: 'Toán',
  'tieng-viet': 'Tiếng Việt',
  'ky-nang-hoc-tap': 'Kỹ năng học tập',
  'huong-dan-web': 'Hướng dẫn Học Vui',
  khac: 'Chủ đề khác',
});

export const WISE_BEE_OFFLINE_STATUS_META = Object.freeze({
  draft: { label: 'Bản nháp', badgeClass: 'bg-amber-50 text-amber-900 border-amber-200' },
  review: { label: 'Chờ duyệt', badgeClass: 'bg-sky-50 text-sky-900 border-sky-200' },
  published: { label: 'Đã xuất bản', badgeClass: 'bg-emerald-50 text-emerald-900 border-emerald-200' },
  archived: { label: 'Đã lưu trữ', badgeClass: 'bg-slate-100 text-slate-700 border-slate-200' },
});

export const WISE_BEE_OFFLINE_ACTION_LABELS = Object.freeze({
  CREATE_DRAFT: 'Tạo bản nháp',
  UPDATE_DRAFT: 'Cập nhật bản nháp',
  SUBMIT_REVIEW: 'Gửi duyệt',
  REQUEST_CHANGES: 'Trả về bản nháp',
  APPROVE_PUBLISH: 'Duyệt & xuất bản',
  ARCHIVE: 'Lưu trữ',
  RESTORE_DRAFT: 'Khôi phục bản nháp',
  DRAFT: 'Trả về bản nháp',
  REVIEW: 'Gửi duyệt',
  PUBLISHED: 'Duyệt & xuất bản',
  ARCHIVED: 'Lưu trữ',
});

/**
 * Chuyển chuỗi nguồn trích dẫn kỹ thuật sang ngôn ngữ tiếng Việt thân thiện cho học sinh tiểu học.
 */
export function formatFriendlySourceCitation(rawCitation, role = 'student') {
  if (typeof rawCitation !== 'string' || !rawCitation.trim()) {
    return null;
  }
  const trimmed = rawCitation.trim();
  if (role !== 'student') {
    return trimmed;
  }
  let clean = trimmed
    .replace(/\[SYNTHETIC_TEST_FIXTURE_ONLY\]\s*/gi, '')
    .replace(/DRAFT_SEED\s*[•\-–:]?\s*/gi, '')
    .replace(/Safe Math Engine V1\s*[•\-–:]?\s*/gi, 'Bảng tính Toán Tiểu học • ')
    .replace(/\((?:Chưa duyệt|Fixture kiểm thử cục bộ)\)/gi, '')
    .replace(/Đối chiếu\s+[A-Za-z0-9_./:-]+(?:\s*&\s*[A-Za-z0-9_./:-]+)*/gi, 'Hướng dẫn sử dụng Học Vui')
    .replace(/CT GDPT 2018\s*/gi, 'Chương trình GDPT 2018 • ')
    .replace(/\s*[•\-–]\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return clean || 'Kho tri thức nhà trường';
}

export const WISE_BEE_OFFLINE_TOPIC_CHIPS = Object.freeze([
  {
    subject: 'toan',
    label: '📐 Toán',
    prompts: [
      'Chu vi hình chữ nhật tính thế nào?',
      '17 : 5',
      'Rút gọn phân số 12/18',
    ],
  },
  {
    subject: 'tieng-viet',
    label: '📖 Tiếng Việt',
    prompts: [
      'Phân biệt từ đồng nghĩa và từ trái nghĩa?',
      'Bố cục bài văn miêu tả gồm những gì?',
    ],
  },
  {
    subject: 'ky-nang-hoc-tap',
    label: '💡 Kỹ năng học tập',
    prompts: [
      'Những thông tin nào không nên chia sẻ trên mạng?',
      'Làm sao để học thuộc bảng cửu chương nhanh?',
    ],
  },
  {
    subject: 'huong-dan-web',
    label: '🏫 Hướng dẫn Học Vui',
    prompts: [
      'Trên trang Học sinh có những mục nào?',
      'Vì sao nút Ong Thông Thái bị ẩn khi làm bài thi?',
    ],
  },
]);

export function isWiseBeeOfflineFeatureEnabled(env) {
  if (!env || typeof env !== 'object') {
    return false;
  }
  return env.VITE_ENABLE_WISE_BEE_OFFLINE === 'true';
}

async function resolveSupabaseHttpAuth({
  supabaseClient = null,
  supabaseUrl = undefined,
  supabaseAnonKey = undefined,
  accessToken = '',
} = {}) {
  let supabaseModule = null;
  if (!supabaseClient || supabaseUrl === undefined || supabaseAnonKey === undefined) {
    try {
      supabaseModule = await import('../lib/supabase.js');
    } catch {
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
        code: 'OFFLINE_FEATURE_DISABLED',
        message: 'Cấu hình máy chủ Supabase chưa sẵn sàng (Fail-Closed).',
        retryable: false,
      },
    };
  }

  let resolvedToken = typeof accessToken === 'string' ? accessToken.trim() : '';
  if (!resolvedToken && activeClient?.auth && typeof activeClient.auth.getSession === 'function') {
    try {
      const sessionRes = await activeClient.auth.getSession();
      resolvedToken = sessionRes?.data?.session?.access_token?.trim() || '';
    } catch {
      resolvedToken = '';
    }
  }

  if (!resolvedToken) {
    return {
      ok: false,
      error: {
        code: 'AUTH_REQUIRED',
        message: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại để sử dụng Ong Thông Thái.',
        retryable: false,
      },
    };
  }

  return {
    ok: true,
    endpointUrl: `${resolvedUrl}/functions/v1/${WISE_BEE_OFFLINE_FUNCTION_NAME}`,
    anonKey: resolvedAnonKey,
    token: resolvedToken,
  };
}

/**
 * Gửi yêu cầu đã xác thực tới Edge Function `wise-bee-knowledge`.
 * Không bao giờ gửi role/userId giả mạo và không bao giờ gọi RPC đặc quyền trực tiếp từ trình duyệt.
 */
export async function invokeWiseBeeKnowledgeService(
  payload,
  {
    featureEnabled = typeof import.meta !== 'undefined' && import.meta.env
      ? isWiseBeeOfflineFeatureEnabled(import.meta.env)
      : false,
    fetchImpl = typeof fetch === 'function' ? fetch.bind(globalThis) : null,
    supabaseClient = null,
    supabaseUrl = undefined,
    supabaseAnonKey = undefined,
    accessToken = '',
  } = {}
) {
  if (!featureEnabled) {
    return {
      ok: false,
      error: {
        code: 'OFFLINE_FEATURE_DISABLED',
        message: 'Kho tri thức Ong Thông Thái hiện đang tắt trên môi trường này.',
        retryable: false,
      },
    };
  }

  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      error: {
        code: 'NETWORK_ERROR',
        message: 'Trình duyệt hiện chưa sẵn sàng gửi yêu cầu mạng.',
        retryable: true,
      },
    };
  }

  const authInfo = await resolveSupabaseHttpAuth({
    supabaseClient,
    supabaseUrl,
    supabaseAnonKey,
    accessToken,
  });
  if (!authInfo.ok) {
    return authInfo;
  }

  let response;
  try {
    response = await fetchImpl(authInfo.endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authInfo.token}`,
        apikey: authInfo.anonKey,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    return {
      ok: false,
      error: {
        code: 'NETWORK_ERROR',
        message: 'Không thể kết nối tới dịch vụ Ong Thông Thái lúc này. Vui lòng thử lại sau!',
        retryable: true,
      },
    };
  }

  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }

  if (!response.ok || !json || json.ok !== true) {
    const code = json && typeof json.errorCode === 'string' ? json.errorCode : 'HTTP_ERROR';
    const message =
      json && typeof json.message === 'string'
        ? json.message
        : json && typeof json.replyMarkdown === 'string'
        ? json.replyMarkdown
        : 'Ong Thông Thái tạm thời chưa xử lý được yêu cầu này.';
    return {
      ok: false,
      httpStatus: response.status,
      data: json,
      error: {
        code,
        message,
        retryable: Boolean(json?.retryable) || response.status >= 500,
        currentVersion: typeof json?.currentVersion === 'number' ? json.currentVersion : null,
      },
    };
  }

  return {
    ok: true,
    httpStatus: response.status,
    data: json,
  };
}

export async function queryWiseBeeOfflineKnowledge(
  { question, subject = null, lessonCode = null, requestId = null } = {},
  options = {}
) {
  const cleanQ = typeof question === 'string' ? question.trim() : '';
  if (!cleanQ) {
    return {
      ok: false,
      error: {
        code: 'EMPTY_INPUT',
        message: 'Em hãy nhập câu hỏi hoặc chọn một gợi ý chủ đề nhé!',
        retryable: false,
      },
    };
  }

  const res = await invokeWiseBeeKnowledgeService(
    {
      action: 'query',
      requestId: requestId || generateWiseBeeRequestId(),
      question: cleanQ,
      subject,
      lessonCode,
    },
    options
  );

  if (!res.ok) return res;

  return {
    ok: true,
    data: {
      reply: res.data.replyMarkdown || '',
      studyHint: res.data.studyHint || null,
      sourceCitation: res.data.sourceCitation || null,
      matchTier: res.data.matchTier || 'ABSTENTION',
      matchedKnowledgeCode: res.data.matchedKnowledgeCode || null,
      clarificationSuggestions: Array.isArray(res.data.clarificationSuggestions)
        ? res.data.clarificationSuggestions
        : [],
      mode: 'offline_knowledge_v1',
      externalAiUsed: false,
      quota: res.data.quota || null,
    },
  };
}

export function listManageableKnowledge({ status = null, subject = null } = {}, options = {}) {
  return invokeWiseBeeKnowledgeService({ action: 'list_manageable', status, subject }, options);
}

export function upsertDraftKnowledge(entryPayload, options = {}) {
  return invokeWiseBeeKnowledgeService({ action: 'upsert_draft', ...entryPayload }, options);
}

export function transitionKnowledgeStatus(
  { entryId, expectedVersion, targetStatus, reviewNote = null },
  options = {}
) {
  return invokeWiseBeeKnowledgeService(
    { action: 'transition_status', entryId, expectedVersion, targetStatus, reviewNote },
    options
  );
}

export function getKnowledgeRevisions(entryId, options = {}) {
  return invokeWiseBeeKnowledgeService({ action: 'get_revisions', entryId }, options);
}
