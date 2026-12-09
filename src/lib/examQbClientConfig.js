// src/lib/examQbClientConfig.js
// Centralized Fail-Closed Environment & Endpoint Isolation Config for Exam Builder & Question Bank
// Guarantees:
// 1. Production may ONLY connect to Production Exam Builder project ref (szptvqkoiphrhlionfoh).
// 2. Preview & Development may NEVER connect to Production Exam Builder; they may ONLY connect
//    to Staging (rcqgxmcqolxbrahhyxji) AND ONLY for endpoints explicitly listed as verified.
// 3. Missing, malformed, unknown-environment, or unverified endpoints fail closed BEFORE
//    fetching any JWT/session or issuing any network request.
// 4. Zero hardcoded Production URLs and zero secrets in frontend code.

import { detectEnvironment, extractProjectRef } from './supabase.js';

export const STAGING_EXAM_QB_PROJECT_REF = 'rcqgxmcqolxbrahhyxji';
export const PROD_EXAM_QB_PROJECT_REF = 'szptvqkoiphrhlionfoh';

export const ALLOWED_EXAM_QB_ENDPOINTS = Object.freeze(
  new Set([
    'question-bank-api',
    'exam-management-api',
    'exam-grade-manual-attempt',
    'exam-update-graded-feedback',
    'exam-record-integrity-event',
    'exam-start-attempt',
    'exam-save-answer',
    'exam-submit-attempt',
    'exam-get-attempt-questions',
    'exam-list-student-assignments',
    'exam-get-student-attempt-result',
  ])
);

export const PREVIEW_ISOLATION_MESSAGES = Object.freeze({
  PREVIEW_PROD_BLOCKED:
    'Chức năng Đề thi / Ngân hàng câu hỏi đang được cách ly an toàn trên môi trường Preview để bảo vệ dữ liệu Production.',
  PREVIEW_CONFIG_MISSING:
    'Chức năng Đề thi / Ngân hàng câu hỏi đang được cách ly trên môi trường Preview (chưa cấu hình endpoint Staging).',
  PREVIEW_REF_MISMATCH:
    'Chức năng Đề thi / Ngân hàng câu hỏi trên môi trường Preview chỉ được phép kết nối Supabase Staging hợp lệ.',
  STAGING_ENDPOINT_UNVERIFIED:
    'Chức năng Đề thi / Ngân hàng câu hỏi này chưa được triển khai và xác minh trên Staging nên đang được cách ly an toàn trên Preview.',
  PROD_CONFIG_MISSING:
    'Dịch vụ Đề thi / Ngân hàng câu hỏi tạm thời chưa được cấu hình trên Production. Vui lòng liên hệ quản trị viên.',
  PROD_CONFIG_INVALID:
    'Cấu hình dịch vụ Đề thi / Ngân hàng câu hỏi trên Production không hợp lệ và đã bị chặn an toàn.',
  UNKNOWN_ENVIRONMENT:
    'Chức năng Đề thi / Ngân hàng câu hỏi tạm khóa do môi trường chạy chưa được xác minh an toàn.',
  INVALID_ENDPOINT:
    'Endpoint dịch vụ Đề thi / Ngân hàng câu hỏi không hợp lệ.',
});

function resolveEnv(key) {
  if (typeof import.meta !== 'undefined' && import.meta?.env && Object.prototype.hasOwnProperty.call(import.meta.env, key)) {
    const val = import.meta.env[key];
    if (typeof val === 'string') return val;
  }
  if (typeof process !== 'undefined' && process?.env && Object.prototype.hasOwnProperty.call(process.env, key)) {
    const val = process.env[key];
    if (typeof val === 'string') return val;
  }
  return undefined;
}

/**
 * Parses comma-separated allowlist of Exam/QB Edge Function names verified on Staging.
 * Defaults to an empty Set (strict fail-closed).
 */
export function parseVerifiedStagingEndpoints(rawValue) {
  const result = new Set();
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    return result;
  }
  const parts = rawValue.split(',');
  for (const part of parts) {
    const normalized = part.trim();
    if (normalized && ALLOWED_EXAM_QB_ENDPOINTS.has(normalized)) {
      result.add(normalized);
    }
  }
  return result;
}

/**
 * Extracts validated Supabase origin (`https://<ref>.supabase.co`) and project ref
 * from either a base URL or a full `/functions/v1/<fn>` endpoint URL.
 * Rejects non-HTTPS, quotes, userinfo, custom ports, query/hash, or non-supabase hostnames.
 */
export function parseSupabaseOriginAndRef(urlStr, expectedFunctionName = null) {
  if (typeof urlStr !== 'string') {
    return { valid: false, origin: '', ref: null };
  }
  const trimmed = urlStr.trim();
  if (!trimmed || trimmed.includes('"') || trimmed.includes("'")) {
    return { valid: false, origin: '', ref: null };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, origin: '', ref: null };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, origin: '', ref: null };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, origin: '', ref: null };
  }
  if (parsed.port && parsed.port !== '443') {
    return { valid: false, origin: '', ref: null };
  }
  if (parsed.search || parsed.hash) {
    return { valid: false, origin: '', ref: null };
  }

  const origin = `${parsed.protocol}//${parsed.hostname}`;
  const ref = extractProjectRef(origin);
  if (!ref) {
    return { valid: false, origin: '', ref: null };
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath === '') {
    return { valid: true, origin, ref };
  }
  if (expectedFunctionName && cleanPath === `/functions/v1/${expectedFunctionName}`) {
    return { valid: true, origin, ref };
  }

  return { valid: false, origin: '', ref: null };
}

/**
 * Fail-closed resolver for Exam Builder & Question Bank Edge Function endpoints.
 * Must be invoked BEFORE resolving any user JWT/session or calling fetch().
 * Strictly relies on verified environment detection and runtime env variables —
 * callers CANNOT spoof environment or bypass project ref / Staging allowlist guards.
 *
 * @param {string} functionName - One of ALLOWED_EXAM_QB_ENDPOINTS
 * @param {Object} [options]
 * @param {string} [options.overrideUrl] - Optional explicit URL (strictly validated against detected env rules)
 */
export function resolveExamQbEndpoint(functionName, options = {}) {
  const fnName = typeof functionName === 'string' ? functionName.trim() : '';
  if (!ALLOWED_EXAM_QB_ENDPOINTS.has(fnName)) {
    return {
      allowed: false,
      isolated: true,
      environment: 'unknown',
      projectRef: null,
      baseUrl: '',
      endpointUrl: '',
      errorCode: 'INVALID_EXAM_QB_ENDPOINT',
      reason: `Unsupported Exam/QB endpoint: ${fnName || 'NONE'}.`,
      userMessage: PREVIEW_ISOLATION_MESSAGES.INVALID_ENDPOINT,
    };
  }

  const env = detectEnvironment();
  const hasExplicitOverride = typeof options.overrideUrl === 'string' && options.overrideUrl.trim() !== '';
  const rawUrl = hasExplicitOverride
    ? options.overrideUrl.trim()
    : (resolveEnv('VITE_EXAM_QB_SUPABASE_URL') || '').trim();

  if (env === 'unknown') {
    return {
      allowed: false,
      isolated: true,
      environment: env,
      projectRef: null,
      baseUrl: '',
      endpointUrl: '',
      errorCode: 'ENV_ISOLATION_BLOCKED',
      reason: 'Unknown or unverified environment cannot access Exam/QB endpoints (fail-closed).',
      userMessage: PREVIEW_ISOLATION_MESSAGES.UNKNOWN_ENVIRONMENT,
    };
  }

  if (!rawUrl) {
    const isNonProd = env === 'preview' || env === 'development';
    return {
      allowed: false,
      isolated: true,
      environment: env,
      projectRef: null,
      baseUrl: '',
      endpointUrl: '',
      errorCode: isNonProd ? 'ENV_ISOLATION_BLOCKED' : 'EXAM_QB_CONFIG_MISSING',
      reason: `VITE_EXAM_QB_SUPABASE_URL is missing in ${env} environment (fail-closed).`,
      userMessage: isNonProd
        ? PREVIEW_ISOLATION_MESSAGES.PREVIEW_CONFIG_MISSING
        : PREVIEW_ISOLATION_MESSAGES.PROD_CONFIG_MISSING,
    };
  }

  const parsed = parseSupabaseOriginAndRef(rawUrl, fnName);
  if (!parsed.valid || !parsed.ref) {
    const isNonProd = env === 'preview' || env === 'development';
    return {
      allowed: false,
      isolated: true,
      environment: env,
      projectRef: null,
      baseUrl: '',
      endpointUrl: '',
      errorCode: 'EXAM_QB_CONFIG_INVALID',
      reason: `Invalid or malformed Exam/QB Supabase URL in ${env} environment (fail-closed).`,
      userMessage: isNonProd
        ? PREVIEW_ISOLATION_MESSAGES.PREVIEW_REF_MISMATCH
        : PREVIEW_ISOLATION_MESSAGES.PROD_CONFIG_INVALID,
    };
  }

  if (env === 'production') {
    if (parsed.ref !== PROD_EXAM_QB_PROJECT_REF) {
      return {
        allowed: false,
        isolated: true,
        environment: env,
        projectRef: parsed.ref,
        baseUrl: '',
        endpointUrl: '',
        errorCode: 'ENV_ISOLATION_BLOCKED',
        reason: `Production Exam/QB endpoint must strictly target ${PROD_EXAM_QB_PROJECT_REF}. Detected: ${parsed.ref}.`,
        userMessage: PREVIEW_ISOLATION_MESSAGES.PROD_CONFIG_INVALID,
      };
    }

    return {
      allowed: true,
      isolated: false,
      environment: env,
      projectRef: parsed.ref,
      baseUrl: parsed.origin,
      endpointUrl: `${parsed.origin}/functions/v1/${fnName}`,
      errorCode: null,
      reason: '',
      userMessage: '',
    };
  }

  if (env === 'preview' || env === 'development') {
    if (parsed.ref === PROD_EXAM_QB_PROJECT_REF) {
      return {
        allowed: false,
        isolated: true,
        environment: env,
        projectRef: parsed.ref,
        baseUrl: '',
        endpointUrl: '',
        errorCode: 'ENV_ISOLATION_BLOCKED',
        reason: `${env} environment cannot connect to Production Exam Builder project (${PROD_EXAM_QB_PROJECT_REF}).`,
        userMessage: PREVIEW_ISOLATION_MESSAGES.PREVIEW_PROD_BLOCKED,
      };
    }

    if (parsed.ref !== STAGING_EXAM_QB_PROJECT_REF) {
      return {
        allowed: false,
        isolated: true,
        environment: env,
        projectRef: parsed.ref,
        baseUrl: '',
        endpointUrl: '',
        errorCode: 'ENV_ISOLATION_BLOCKED',
        reason: `${env} environment must strictly target Staging project (${STAGING_EXAM_QB_PROJECT_REF}). Detected: ${parsed.ref}.`,
        userMessage: PREVIEW_ISOLATION_MESSAGES.PREVIEW_REF_MISMATCH,
      };
    }

    const rawAllowlist = resolveEnv('VITE_EXAM_QB_STAGING_VERIFIED_ENDPOINTS');
    const verifiedSet = parseVerifiedStagingEndpoints(rawAllowlist);

    if (!verifiedSet.has(fnName)) {
      return {
        allowed: false,
        isolated: true,
        environment: env,
        projectRef: parsed.ref,
        baseUrl: '',
        endpointUrl: '',
        errorCode: 'STAGING_ENDPOINT_NOT_VERIFIED',
        reason: `Endpoint "${fnName}" is not verified as deployed on Staging (${STAGING_EXAM_QB_PROJECT_REF}).`,
        userMessage: PREVIEW_ISOLATION_MESSAGES.STAGING_ENDPOINT_UNVERIFIED,
      };
    }

    return {
      allowed: true,
      isolated: false,
      environment: env,
      projectRef: parsed.ref,
      baseUrl: parsed.origin,
      endpointUrl: `${parsed.origin}/functions/v1/${fnName}`,
      errorCode: null,
      reason: '',
      userMessage: '',
    };
  }

  return {
    allowed: false,
    isolated: true,
    environment: env,
    projectRef: null,
    baseUrl: '',
    endpointUrl: '',
    errorCode: 'ENV_ISOLATION_BLOCKED',
    reason: `Unrecognized environment "${env}" blocked (fail-closed).`,
    userMessage: PREVIEW_ISOLATION_MESSAGES.UNKNOWN_ENVIRONMENT,
  };
}
