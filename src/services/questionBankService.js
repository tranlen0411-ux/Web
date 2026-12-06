// src/services/questionBankService.js
// Question Bank Client Service V2A (Read-Only + Authoring Create Integration)

import { supabase } from '../lib/supabase.js';
import { resolveAssessmentFunctionUrl } from './assessmentEndpointResolver.js';

export const DEFAULT_QUESTION_BANK_BASE_URL =
  'https://szptvqkoiphrhlionfoh.supabase.co/functions/v1/question-bank-api';

export function getQuestionBankBaseUrl() {
  return resolveAssessmentFunctionUrl('question-bank-api');
}

const ALLOWED_LIST_PARAMS = [
  'page',
  'page_size',
  'subject',
  'grade_level',
  'question_type',
  'difficulty',
  'status',
  'visibility',
  'search'
];

let customTokenProvider = null;

/**
 * Hook for test environments to inject a mock token provider without modifying Supabase client.
 * @param {Function|null} provider
 */
export const setAuthTokenProviderForTesting = (provider) => {
  customTokenProvider = typeof provider === 'function' ? provider : null;
};

/**
 * Lấy Bearer Token an toàn từ phiên đăng nhập Supabase OLD
 * @returns {Promise<string>}
 */
export const getOldAccessToken = async () => {
  if (typeof customTokenProvider === 'function') {
    return await customTokenProvider();
  }
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError || !sessionData?.session?.access_token) {
    throw new Error('Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.');
  }
  return sessionData.session.access_token;
};

/**
 * Lấy danh sách câu hỏi từ Question Bank BFF API (Read-Only)
 * @param {Object} filters
 * @returns {Promise<{ items: Array, total_count: number, page: number, page_size: number }>}
 */
export const listQuestions = async (filters = {}) => {
  const accessToken = await getOldAccessToken();
  const searchParams = new URLSearchParams();

  for (const key of ALLOWED_LIST_PARAMS) {
    const val = filters[key];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      searchParams.append(key, String(val).trim());
    }
  }

  const queryString = searchParams.toString();
  const requestUrl = `${getQuestionBankBaseUrl()}/qb/questions${queryString ? `?${queryString}` : ''}`;

  const response = await fetch(requestUrl, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Accept': 'application/json'
    },
    redirect: 'error'
  });

  let jsonResult;
  try {
    jsonResult = await response.json();
  } catch (_err) {
    throw new Error(`Lỗi kết nối máy chủ Question Bank (HTTP ${response.status})`);
  }

  if (!response.ok || !jsonResult || jsonResult.success !== true) {
    const errorMsg = jsonResult?.message || jsonResult?.error || `Lỗi tải danh sách câu hỏi (${response.status})`;
    throw new Error(errorMsg);
  }

  return jsonResult.data || { items: [], total_count: 0, page: 1, page_size: 20 };
};

/**
 * Tạo mới một câu hỏi trong Question Bank (Authoring Create V2A)
 * @param {Object} payload Question Bank compliant payload
 * @returns {Promise<{ item_id: string, version_id: string, version_number: number }>}
 */
export const createQuestion = async (payload) => {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Dữ liệu câu hỏi không hợp lệ.');
  }

  const accessToken = await getOldAccessToken();
  const requestUrl = `${getQuestionBankBaseUrl()}/qb/questions`;

  const response = await fetch(requestUrl, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: JSON.stringify(payload),
    redirect: 'error'
  });

  let jsonResult;
  try {
    jsonResult = await response.json();
  } catch (_err) {
    throw new Error(`Lỗi kết nối máy chủ khi tạo câu hỏi (HTTP ${response.status})`);
  }

  if (!response.ok || !jsonResult || jsonResult.success !== true) {
    const errorMsg = jsonResult?.message || jsonResult?.error || `Lỗi tạo câu hỏi (${response.status})`;
    throw new Error(errorMsg);
  }

  return jsonResult.data;
};

/**
 * Ẩn câu hỏi (Soft Delete / Archive) khỏi Ngân hàng câu hỏi
 * @param {string} itemId UUID của câu hỏi cần ẩn
 * @returns {Promise<{ item_id: string, status: string, message: string }>}
 */
export const archiveQuestion = async (itemId) => {
  if (!itemId || typeof itemId !== 'string') {
    throw new Error('ID câu hỏi không hợp lệ.');
  }

  const accessToken = await getOldAccessToken();
  const requestUrl = `${getQuestionBankBaseUrl()}/qb/questions/${encodeURIComponent(itemId)}/archive`;

  const response = await fetch(requestUrl, {
    method: 'PATCH',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Accept': 'application/json'
    },
    redirect: 'error'
  });

  let jsonResult;
  try {
    jsonResult = await response.json();
  } catch (_err) {
    throw new Error(`Lỗi kết nối máy chủ khi ẩn câu hỏi (HTTP ${response.status})`);
  }

  if (!response.ok || !jsonResult || jsonResult.success !== true) {
    const errorMsg = jsonResult?.message || jsonResult?.error || `Lỗi khi ẩn câu hỏi (${response.status})`;
    throw new Error(errorMsg);
  }

  return jsonResult.data;
};

/**
 * Khôi phục câu hỏi đã ẩn (Archived -> Draft) trong Ngân hàng câu hỏi
 * @param {string} itemId UUID của câu hỏi cần khôi phục
 * @returns {Promise<{ item_id: string, status: string, message: string }>}
 */
export const restoreQuestion = async (itemId) => {
  if (!itemId || typeof itemId !== 'string') {
    throw new Error('ID câu hỏi không hợp lệ.');
  }

  const accessToken = await getOldAccessToken();
  const requestUrl = `${getQuestionBankBaseUrl()}/qb/questions/${encodeURIComponent(itemId)}/restore`;

  const response = await fetch(requestUrl, {
    method: 'PATCH',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Accept': 'application/json'
    },
    redirect: 'error'
  });

  let jsonResult;
  try {
    jsonResult = await response.json();
  } catch (_err) {
    throw new Error(`Lỗi kết nối máy chủ khi khôi phục câu hỏi (HTTP ${response.status})`);
  }

  if (!response.ok || !jsonResult || jsonResult.success !== true) {
    const errorMsg = jsonResult?.message || jsonResult?.error || `Lỗi khi khôi phục câu hỏi (${response.status})`;
    throw new Error(errorMsg);
  }

  return jsonResult.data;
};

/**
 * Xuất bản câu hỏi (Draft -> Published) trong Ngân hàng câu hỏi Dual-Head
 * Bắt buộc expected_version_id để loại trừ xuất bản nhầm phiên bản khi có tương tranh.
 * @param {string} itemId UUID của câu hỏi cần xuất bản
 * @param {Object} options Tùy chọn (visibility, expected_version_id)
 * @param {string} options.expected_version_id UUID của phiên bản nháp mà giáo viên xác nhận (bắt buộc)
 * @param {string} [options.visibility] Phạm vi hiển thị ('private' | 'public_template' | 'school_shared')
 * @returns {Promise<{ item_id: string, status: string, message: string }>}
 */
export const publishQuestion = async (itemId, options = {}) => {
  if (!itemId || typeof itemId !== 'string') {
    const err = new Error('ID câu hỏi không hợp lệ.');
    err.status = 400;
    err.errorCode = 'INVALID_INPUT';
    throw err;
  }

  const expectedVersionId = options?.expected_version_id;
  if (!expectedVersionId || typeof expectedVersionId !== 'string' || !expectedVersionId.trim()) {
    const err = new Error('Tham số expected_version_id là bắt buộc để đảm bảo an toàn xuất bản đúng phiên bản.');
    err.status = 400;
    err.errorCode = 'INVALID_INPUT';
    throw err;
  }

  const accessToken = await getOldAccessToken();
  const requestUrl = `${getQuestionBankBaseUrl()}/qb/questions/${encodeURIComponent(itemId)}/publish`;
  const requestBody = {
    expected_version_id: expectedVersionId.trim(),
    ...(options?.visibility ? { visibility: options.visibility } : {})
  };

  const response = await fetch(requestUrl, {
    method: 'PATCH',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: JSON.stringify(requestBody),
    redirect: 'error'
  });

  let jsonResult;
  try {
    jsonResult = await response.json();
  } catch (_err) {
    const networkErr = new Error(`Lỗi kết nối máy chủ khi xuất bản câu hỏi (HTTP ${response.status})`);
    networkErr.status = response.status;
    networkErr.errorCode = null;
    throw networkErr;
  }

  if (!response.ok || !jsonResult || jsonResult.success !== true) {
    const errorMsg = jsonResult?.message || jsonResult?.error || `Lỗi khi xuất bản câu hỏi (${response.status})`;
    const structuredErr = new Error(errorMsg);
    structuredErr.status = response.status;
    structuredErr.errorCode = jsonResult?.error_code || null;
    throw structuredErr;
  }

  return jsonResult.data;
};

/**
 * Lấy lịch sử phiên bản của một câu hỏi (Version History V2.1)
 * @param {string} itemId UUID của câu hỏi
 * @returns {Promise<{ item_id: string, current_version_id: string, total_versions: number, versions: Array }>}
 */
export const listQuestionVersions = async (itemId) => {
  if (!itemId || typeof itemId !== 'string') {
    const err = new Error('ID câu hỏi không hợp lệ.');
    err.status = 400;
    err.errorCode = 'INVALID_INPUT';
    throw err;
  }

  const accessToken = await getOldAccessToken();
  const requestUrl = `${getQuestionBankBaseUrl()}/qb/questions/${encodeURIComponent(itemId)}/versions`;

  const response = await fetch(requestUrl, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Accept': 'application/json'
    },
    redirect: 'error'
  });

  let jsonResult;
  try {
    jsonResult = await response.json();
  } catch (_err) {
    const networkErr = new Error(`Lỗi kết nối máy chủ khi tải lịch sử phiên bản (HTTP ${response.status})`);
    networkErr.status = response.status;
    networkErr.errorCode = null;
    throw networkErr;
  }

  if (!response.ok || !jsonResult || jsonResult.success !== true) {
    const errorMsg = jsonResult?.message || jsonResult?.error || `Lỗi tải lịch sử phiên bản (${response.status})`;
    const structuredErr = new Error(errorMsg);
    structuredErr.status = response.status;
    structuredErr.errorCode = jsonResult?.error_code || null;
    throw structuredErr;
  }

  return jsonResult.data;
};

/**
 * Tạo phiên bản mới cho một câu hỏi (Create Question Version V2.2)
 * @param {string} itemId UUID của câu hỏi
 * @param {Object} payload Payload phiên bản mới (prompt, options, answer_key, change_log, explanation, hints, media_urls, metadata)
 * @returns {Promise<{ item_id: string, version_id: string, version_number: number }>}
 */
export const createQuestionVersion = async (itemId, payload) => {
  if (!itemId || typeof itemId !== 'string') {
    const err = new Error('ID câu hỏi không hợp lệ.');
    err.status = 400;
    err.errorCode = 'INVALID_INPUT';
    throw err;
  }

  if (!payload || typeof payload !== 'object') {
    const err = new Error('Dữ liệu phiên bản mới không hợp lệ.');
    err.status = 400;
    err.errorCode = 'INVALID_INPUT';
    throw err;
  }

  const accessToken = await getOldAccessToken();
  const requestUrl = `${getQuestionBankBaseUrl()}/qb/questions/${encodeURIComponent(itemId)}/versions`;

  const response = await fetch(requestUrl, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: JSON.stringify(payload),
    redirect: 'error'
  });

  let jsonResult;
  try {
    jsonResult = await response.json();
  } catch (_err) {
    const networkErr = new Error(`Lỗi kết nối máy chủ khi tạo phiên bản mới (HTTP ${response.status})`);
    networkErr.status = response.status;
    networkErr.errorCode = null;
    throw networkErr;
  }

  if (!response.ok || !jsonResult || jsonResult.success !== true) {
    const errorMsg = jsonResult?.message || jsonResult?.error || `Lỗi khi tạo phiên bản mới (${response.status})`;
    const structuredErr = new Error(errorMsg);
    structuredErr.status = response.status;
    structuredErr.errorCode = jsonResult?.error_code || null;
    throw structuredErr;
  }

  return jsonResult.data;
};

/**
 * Lấy chi tiết soạn thảo câu hỏi theo phiên bản cụ thể hoặc phiên bản hiện tại (Authoring Safe Detail)
 * @param {string} itemId UUID của câu hỏi
 * @param {string} [versionId] UUID của phiên bản cụ thể (tùy chọn)
 * @returns {Promise<{ projection: string, item: Object, version: Object, answer_key: Object }>}
 */
export const getQuestionAuthoringDetail = async (itemId, versionId) => {
  if (!itemId || typeof itemId !== 'string') {
    const err = new Error('ID câu hỏi không hợp lệ.');
    err.status = 400;
    err.errorCode = 'INVALID_INPUT';
    throw err;
  }

  const accessToken = await getOldAccessToken();
  const searchParams = new URLSearchParams();
  if (versionId && typeof versionId === 'string' && versionId.trim() !== '') {
    searchParams.append('version_id', versionId.trim());
  }

  const queryString = searchParams.toString();
  const requestUrl = `${getQuestionBankBaseUrl()}/qb/authoring/questions/${encodeURIComponent(itemId)}${queryString ? `?${queryString}` : ''}`;

  const response = await fetch(requestUrl, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Accept': 'application/json'
    },
    redirect: 'error'
  });

  let jsonResult;
  try {
    jsonResult = await response.json();
  } catch (_err) {
    const networkErr = new Error(`Lỗi kết nối máy chủ khi lấy chi tiết câu hỏi (HTTP ${response.status})`);
    networkErr.status = response.status;
    networkErr.errorCode = null;
    throw networkErr;
  }

  if (!response.ok || !jsonResult || jsonResult.success !== true) {
    const errorMsg = jsonResult?.message || jsonResult?.error || `Lỗi lấy chi tiết câu hỏi (${response.status})`;
    const structuredErr = new Error(errorMsg);
    structuredErr.status = response.status;
    structuredErr.errorCode = jsonResult?.error_code || null;
    throw structuredErr;
  }

  return jsonResult.data;
};

/**
 * Cập nhật chế độ hiển thị / chia sẻ của câu hỏi (Teacher Publish Sharing Hotfix V1)
 * @param {string} itemId UUID của câu hỏi
 * @param {'private' | 'public_template'} visibility Chế độ hiển thị cho phép
 * @returns {Promise<{ item_id: string, message: string }>}
 */
export const updateQuestionVisibility = async (itemId, visibility) => {
  if (!itemId || typeof itemId !== 'string') {
    const err = new Error('ID câu hỏi không hợp lệ.');
    err.status = 400;
    err.errorCode = 'INVALID_INPUT';
    throw err;
  }

  if (visibility !== 'private' && visibility !== 'public_template') {
    const err = new Error('Chế độ hiển thị không hợp lệ. Chỉ chấp nhận private hoặc public_template.');
    err.status = 400;
    err.errorCode = 'INVALID_INPUT';
    throw err;
  }

  const accessToken = await getOldAccessToken();
  const requestUrl = `${getQuestionBankBaseUrl()}/qb/questions/${encodeURIComponent(itemId)}/metadata`;

  const response = await fetch(requestUrl, {
    method: 'PATCH',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: JSON.stringify({ visibility }),
    redirect: 'error'
  });

  let jsonResult;
  try {
    jsonResult = await response.json();
  } catch (_err) {
    const networkErr = new Error(`Lỗi kết nối máy chủ khi cập nhật chế độ hiển thị (HTTP ${response.status})`);
    networkErr.status = response.status;
    networkErr.errorCode = null;
    throw networkErr;
  }

  if (!response.ok || !jsonResult || jsonResult.success !== true) {
    const errorMsg = jsonResult?.message || jsonResult?.error || `Lỗi khi cập nhật chế độ hiển thị (${response.status})`;
    const structuredErr = new Error(errorMsg);
    structuredErr.status = response.status;
    structuredErr.errorCode = jsonResult?.error_code || null;
    throw structuredErr;
  }

  return jsonResult.data;
};

/**
 * Sao chép / Fork câu hỏi công khai vào kho cá nhân (Teacher Fork / Clone UI V1)
 * @param {string} sourceVersionId UUID phiên bản câu hỏi nguồn (item.current_version_id)
 * @param {Object} [overrides] Tùy biến tiêu đề hoặc visibility (mặc định private)
 * @returns {Promise<{ item_id: string, version_id: string, code: string, forked_from_version_id: string }>}
 */
export const forkQuestion = async (sourceVersionId, overrides = {}) => {
  if (!sourceVersionId || typeof sourceVersionId !== 'string') {
    const err = new Error('ID phiên bản nguồn không hợp lệ.');
    err.status = 400;
    err.errorCode = 'INVALID_INPUT';
    throw err;
  }

  const accessToken = await getOldAccessToken();
  const requestUrl = `${getQuestionBankBaseUrl()}/qb/versions/${encodeURIComponent(sourceVersionId)}/fork`;

  const response = await fetch(requestUrl, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: JSON.stringify(overrides && typeof overrides === 'object' ? overrides : {}),
    redirect: 'error'
  });

  let jsonResult;
  try {
    jsonResult = await response.json();
  } catch (_err) {
    const networkErr = new Error(`Lỗi kết nối máy chủ khi sao chép câu hỏi (HTTP ${response.status})`);
    networkErr.status = response.status;
    networkErr.errorCode = null;
    throw networkErr;
  }

  if (!response.ok || !jsonResult || jsonResult.success !== true) {
    const errorMsg = jsonResult?.message || jsonResult?.error || `Lỗi khi sao chép câu hỏi (${response.status})`;
    const structuredErr = new Error(errorMsg);
    structuredErr.status = response.status;
    structuredErr.errorCode = jsonResult?.error_code || null;
    throw structuredErr;
  }

  return jsonResult.data;
};

const UUID_REGEX = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Xóa an toàn hoặc lưu trữ câu hỏi (Safe Delete or Archive)
 * Máy chủ sẽ tự động xóa vĩnh viễn nếu là bản nháp sạch chưa sử dụng,
 * hoặc chuyển sang lưu trữ nếu đã phát hành/có liên kết.
 * @param {string} itemId UUID của câu hỏi
 * @returns {Promise<{ item_id: string, action: 'deleted' | 'archived' | 'already_archived', archived_at?: string, message?: string }>}
 */
export const deleteQuestion = async (itemId) => {
  if (!itemId || typeof itemId !== 'string' || !UUID_REGEX.test(itemId.trim())) {
    const err = new Error('ID câu hỏi không đúng định dạng UUID.');
    err.status = 400;
    err.errorCode = 'INVALID_INPUT';
    throw err;
  }

  const accessToken = await getOldAccessToken();
  const requestUrl = `${getQuestionBankBaseUrl()}/qb/questions/${encodeURIComponent(itemId)}`;

  const response = await fetch(requestUrl, {
    method: 'DELETE',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Accept': 'application/json'
    },
    redirect: 'error'
  });

  let jsonResult;
  try {
    jsonResult = await response.json();
  } catch (_err) {
    const networkErr = new Error(`Lỗi kết nối máy chủ khi xóa câu hỏi (HTTP ${response.status})`);
    networkErr.status = response.status;
    networkErr.errorCode = null;
    throw networkErr;
  }

  if (!response.ok || !jsonResult || jsonResult.success !== true) {
    const errorMsg = jsonResult?.message || jsonResult?.error || `Lỗi xóa câu hỏi (${response.status})`;
    const structuredErr = new Error(errorMsg);
    structuredErr.status = response.status;
    structuredErr.errorCode = jsonResult?.error_code || null;
    throw structuredErr;
  }

  return jsonResult.data;
};

/**
 * Tạo phòng thi Đấu trường thông qua BFF khi có chứa câu hỏi public_template của tác giả khác.
 * Server tự hydrate đáp án đúng từ bản published_version_id trong RAM và gọi Core bằng JWT của Host.
 * Tuyệt đối KHÔNG tự retry nếu timeout/rớt mạng để tránh tạo trùng phòng thi.
 * @param {Object} sessionPayload
 * @param {Object} [options]
 * @param {number} [options.timeoutMs=25000]
 * @returns {Promise<{ success: boolean, data?: Object, error_code?: string, message?: string, isTimeoutOrNetworkDrop?: boolean }>}
 */
export const createCompetitionSessionWithBankTemplates = async (sessionPayload, options = {}) => {
  if (!sessionPayload || typeof sessionPayload !== 'object') {
    const err = new Error('Dữ liệu tạo phòng thi không hợp lệ.');
    err.status = 400;
    err.errorCode = 'INVALID_INPUT';
    throw err;
  }

  const accessToken = await getOldAccessToken();
  const requestUrl = `${getQuestionBankBaseUrl()}/qb/competition/create-session`;
  const timeoutMs = Number.isFinite(options?.timeoutMs) && options.timeoutMs > 0
    ? Number(options.timeoutMs)
    : 25000;

  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(requestUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(sessionPayload),
      redirect: 'error',
      signal: controller.signal
    });

    let jsonResult;
    try {
      jsonResult = await response.json();
    } catch (_err) {
      return {
        success: false,
        error_code: 'HTTP_ERROR',
        message: `Lỗi kết nối máy chủ khi tạo phòng thi (HTTP ${response.status}).`
      };
    }

    if (!response.ok || !jsonResult || jsonResult.success !== true) {
      return {
        success: false,
        error_code: jsonResult?.error_code || 'CREATE_SESSION_FAILED',
        message: jsonResult?.message || jsonResult?.error || `Không thể tạo phòng thi (${response.status}).`
      };
    }

    const sessionData = jsonResult.data || {};
    if (sessionData.session_id && !sessionData.session) {
      sessionData.session = {
        id: sessionData.session_id,
        room_code: sessionData.room_code,
        title: sessionData.title,
        mode: sessionData.mode,
        max_participants: sessionData.max_participants,
        question_count: sessionData.question_count,
        reward_enabled: sessionData.reward_enabled,
        review_enabled: sessionData.review_enabled
      };
    }

    return {
      success: true,
      data: sessionData
    };
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return {
      success: false,
      isTimeoutOrNetworkDrop: true,
      error_code: isTimeout ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
      message: isTimeout
        ? 'Quá thời gian chờ phản hồi khi tạo phòng thi. Vui lòng kiểm tra lại phòng vừa tạo trước khi thử lại để tránh tạo trùng.'
        : 'Kết nối bị gián đoạn khi tạo phòng thi. Vui lòng kiểm tra lại phòng vừa tạo trước khi thử lại để tránh tạo trùng.'
    };
  } finally {
    clearTimeout(timerId);
  }
};

export const questionBankService = {
  getOldAccessToken,
  listQuestions,
  createQuestion,
  archiveQuestion,
  restoreQuestion,
  publishQuestion,
  updateQuestionVisibility,
  listQuestionVersions,
  createQuestionVersion,
  getQuestionAuthoringDetail,
  forkQuestion,
  deleteQuestion,
  createCompetitionSessionWithBankTemplates
};

export default questionBankService;



