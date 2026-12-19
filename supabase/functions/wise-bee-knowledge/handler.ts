// supabase/functions/wise-bee-knowledge/handler.ts
// Wise Bee Offline Knowledge Assistant V1 (Phase 4) — Pure Testable HTTP Service Handler
// * Strict Fail-Closed CORS, <= 16 KB Streaming Raw Body Cap, Explicit Bearer Pre-Auth & JWT Verification
// * Server-Only RPC Architecture: Client NEVER invokes rpc_wbk_* directly; Edge Function passes verified `p_actor_id`
// * Authoritative role/profile lookup in DB (NEVER trusts client-supplied role, userId, classId, gradeLevel)
// * Phase 4 Student Hard Block: Student access denied by default (`allowStudentPilot = false`)
// * Zero external AI APIs, zero Gemini/OpenAI SDKs, zero raw chat logging

import { MAX_OFFLINE_RAW_BODY_BYTES as MAX_RAW_BODY_BYTES, validateOfflineInput } from './guardrails.ts';
import type { OfflineUserRole } from './guardrails.ts';
import { answerOfflineKnowledgeQuery } from './knowledgeMatcher.ts';
import type { KnowledgeEntry } from './knowledgeMatcher.ts';

export const ALLOWED_KNOWLEDGE_SUBJECTS = Object.freeze([
  'toan',
  'tieng-viet',
  'ky-nang-hoc-tap',
  'huong-dan-web',
  'khac',
] as const);

export const ALLOWED_SERVICE_ACTIONS = Object.freeze([
  'query',
  'list_manageable',
  'upsert_draft',
  'transition_status',
  'get_revisions',
  'admin_set_teacher_scope',
  'admin_set_config',
] as const);

export type KnowledgeServiceAction = (typeof ALLOWED_SERVICE_ACTIONS)[number];

export type KnowledgeServerRpcName =
  | 'rpc_wbk_acquire_query_lease'
  | 'rpc_wbk_release_query_lease'
  | 'rpc_wbk_fetch_published_knowledge'
  | 'rpc_wbk_list_manageable_entries'
  | 'rpc_wbk_upsert_draft'
  | 'rpc_wbk_transition_status'
  | 'rpc_wbk_get_entry_revisions'
  | 'rpc_wbk_admin_set_teacher_scope'
  | 'rpc_wbk_admin_set_config';

export interface KnowledgeAuthVerificationClient {
  auth: {
    getUser(jwt?: string): Promise<{
      data: { user: { id?: string } | null } | null;
      error: unknown;
    }>;
  };
}

export interface KnowledgeProfileRow {
  id: string;
  role: string;
  is_disabled?: boolean | null;
  grade_level?: number | null;
}

export interface KnowledgeProfileDirectory {
  getProfileById(userId: string): Promise<{
    data: KnowledgeProfileRow | null;
    error: unknown;
  }>;
}

export interface KnowledgeServerRpcClient {
  rpc(
    fnName: KnowledgeServerRpcName,
    args: Record<string, unknown>
  ): Promise<{ data: unknown; error: unknown }>;
}

export interface KnowledgeTelemetryEntry {
  service: 'wise-bee-knowledge';
  action: string | null;
  actorRole: string | null;
  httpStatus: number;
  matchTier: string | null;
  errorCode: string | null;
  leaseId: string | null;
  durationMs: number;
}

export interface KnowledgeRuntimeHandlerDeps {
  allowedOrigins: readonly string[];
  authClient: KnowledgeAuthVerificationClient;
  profileDirectory: KnowledgeProfileDirectory;
  rpcClient: KnowledgeServerRpcClient;
  envOfflineEnabled: boolean;
  allowStudentPilot?: boolean; // Phase 4 hard default: FALSE
  telemetryLogger?: (entry: KnowledgeTelemetryEntry) => void;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BASE64URL_PART_REGEX = /^[A-Za-z0-9_-]+$/;
const ALLOWED_JWT_ALGS = new Set(['ES256', 'HS256', 'RS256', 'EdDSA']);

export function parseAllowedOrigins(raw: string | undefined | null): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const results: string[] = [];
  for (const part of raw.split(',')) {
    const clean = part.trim().replace(/\/+$/, '');
    if (!clean || clean === '*') continue;
    try {
      const parsed = new URL(clean);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        results.push(parsed.origin);
      }
    } catch {
      // Ignore malformed origins fail-closed
    }
  }
  return Array.from(new Set(results));
}

export function evaluateCorsPolicy(
  originHeader: string | null,
  allowedOrigins: readonly string[],
  options: { isPreflight?: boolean; requireOriginHeader?: boolean } = {}
): { allowed: boolean; headers: Record<string, string> } {
  const cleanOrigin = typeof originHeader === 'string' ? originHeader.trim() : '';
  const baseHeaders: Record<string, string> = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Max-Age': '600',
  };

  if (!cleanOrigin) {
    if (options.requireOriginHeader !== false) {
      return { allowed: false, headers: baseHeaders };
    }
    return { allowed: true, headers: baseHeaders };
  }

  if (allowedOrigins.includes(cleanOrigin)) {
    return {
      allowed: true,
      headers: {
        ...baseHeaders,
        'Access-Control-Allow-Origin': cleanOrigin,
      },
    };
  }

  return { allowed: false, headers: baseHeaders };
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (segment.length % 4)) % 4);
    const decoded = atob(padded);
    const parsed = JSON.parse(decoded);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function preValidateBearerJwt(authHeader: string | null): {
  ok: true;
  jwt: string;
} | {
  ok: false;
  errorCode: 'AUTH_REQUIRED' | 'INVALID_TOKEN';
} {
  if (typeof authHeader !== 'string' || !authHeader.trim()) {
    return { ok: false, errorCode: 'AUTH_REQUIRED' };
  }
  const match = authHeader.trim().match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return { ok: false, errorCode: 'AUTH_REQUIRED' };
  }
  const token = match[1].trim();
  if (!token || token.startsWith('sb_publishable_') || token.startsWith('sb_secret_')) {
    return { ok: false, errorCode: 'INVALID_TOKEN' };
  }
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every((p) => p.length > 0 && BASE64URL_PART_REGEX.test(p))) {
    return { ok: false, errorCode: 'INVALID_TOKEN' };
  }
  const header = decodeBase64UrlJson(parts[0]);
  const payload = decodeBase64UrlJson(parts[1]);
  if (!header || !payload) {
    return { ok: false, errorCode: 'INVALID_TOKEN' };
  }
  const alg = typeof header.alg === 'string' ? header.alg : '';
  if (!ALLOWED_JWT_ALGS.has(alg)) {
    return { ok: false, errorCode: 'INVALID_TOKEN' };
  }
  // Reject legacy anon/service JWTs that have no valid UUID `sub`
  const sub = typeof payload.sub === 'string' ? payload.sub : '';
  const roleClaim = typeof payload.role === 'string' ? payload.role : '';
  if (!UUID_REGEX.test(sub) || roleClaim === 'anon') {
    return { ok: false, errorCode: 'INVALID_TOKEN' };
  }
  return { ok: true, jwt: token };
}

export async function readLimitedJsonBody(
  req: Request,
  maxBytes = MAX_RAW_BODY_BYTES
): Promise<
  | { ok: true; rawBytes: number; body: Record<string, unknown> }
  | { ok: false; httpStatus: 400 | 413; errorCode: 'PAYLOAD_BYTES_EXCEEDED' | 'INVALID_JSON_BODY' }
> {
  const contentType = (req.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return { ok: false, httpStatus: 400, errorCode: 'INVALID_JSON_BODY' };
  }

  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const parsedLen = Number(contentLengthHeader);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      return { ok: false, httpStatus: 413, errorCode: 'PAYLOAD_BYTES_EXCEEDED' };
    }
  }

  let totalBytes = 0;
  const chunks: Uint8Array[] = [];
  if (req.body) {
    const reader = req.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            try {
              await reader.cancel();
            } catch {
              // Ignore cancel errors
            }
            return { ok: false, httpStatus: 413, errorCode: 'PAYLOAD_BYTES_EXCEEDED' };
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const rawText = new TextDecoder('utf-8').decode(merged);
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, httpStatus: 400, errorCode: 'INVALID_JSON_BODY' };
    }
    return { ok: true, rawBytes: totalBytes, body: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, httpStatus: 400, errorCode: 'INVALID_JSON_BODY' };
  }
}

function buildJsonResponse(
  status: number,
  payload: Record<string, unknown>,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function mapRpcErrorToHttpStatus(errorCode: string): number {
  switch (errorCode) {
    case 'AUTH_REQUIRED':
    case 'INVALID_TOKEN':
      return 401;
    case 'ACCOUNT_DISABLED':
    case 'FORBIDDEN':
    case 'ADMIN_REQUIRED':
    case 'ROLE_NOT_ALLOWED':
    case 'TEACHER_SCOPE_FORBIDDEN':
    case 'TEACHER_SCHOOL_SCOPE_FORBIDDEN':
    case 'TEACHER_PUBLISH_FORBIDDEN':
    case 'STUDENT_PILOT_NOT_ENABLED':
      return 403;
    case 'ENTRY_NOT_FOUND':
    case 'CLASS_NOT_FOUND':
    case 'LEASE_NOT_FOUND':
      return 404;
    case 'VERSION_CONFLICT':
    case 'DUPLICATE_REQUEST_ID':
    case 'INVALID_STATUS_TRANSITION':
    case 'ONLY_DRAFT_EDITABLE':
      return 409;
    case 'CONCURRENCY_LIMIT_EXCEEDED':
    case 'DAILY_LIMIT_EXCEEDED':
    case 'GLOBAL_DAILY_CAP_EXCEEDED':
      return 429;
    case 'OFFLINE_FEATURE_DISABLED':
      return 503;
    default:
      return 400;
  }
}

function friendlyErrorMessage(errorCode: string): string {
  switch (errorCode) {
    case 'OFFLINE_FEATURE_DISABLED':
      return 'Kho tri thức Ong Thông Thái hiện đang tạm tắt để bảo trì. Em hãy quay lại sau nhé!';
    case 'STUDENT_PILOT_NOT_ENABLED':
    case 'ROLE_NOT_ALLOWED':
      return 'Tính năng Ong Thông Thái (Kho tri thức nhà trường) hiện đang thử nghiệm nội bộ cho Thầy Cô, chưa mở cho tài khoản Học sinh.';
    case 'CONCURRENCY_LIMIT_EXCEEDED':
      return 'Ong đang xử lý câu hỏi trước của bạn. Vui lòng đợi vài giây rồi thử lại nhé!';
    case 'DAILY_LIMIT_EXCEEDED':
    case 'GLOBAL_DAILY_CAP_EXCEEDED':
      return 'Bạn đã đạt giới hạn lượt hỏi Ong Thông Thái trong hôm nay. Hãy tiếp tục vào ngày mai nhé!';
    case 'VERSION_CONFLICT':
      return 'Mục kiến thức vừa được người khác cập nhật (xung đột phiên bản). Vui lòng tải lại dữ liệu mới nhất trước khi lưu.';
    case 'TEACHER_SCHOOL_SCOPE_FORBIDDEN':
      return 'Giáo viên chỉ được tạo/chỉnh sửa kiến thức trong phạm vi lớp mình phụ trách, không được sửa hoặc xuất bản kiến thức toàn trường.';
    case 'TEACHER_PUBLISH_FORBIDDEN':
      return 'Bạn chưa được Quản trị viên cấp quyền tự xuất bản cho lớp này. Vui lòng gửi duyệt để Admin phê duyệt.';
    case 'TEACHER_SCOPE_FORBIDDEN':
      return 'Bạn không có quyền quản lý kho tri thức cho lớp hoặc môn học này (hoặc quyền đã bị thu hồi).';
    default:
      return 'Không thể xử lý yêu cầu lúc này. Vui lòng kiểm tra dữ liệu và thử lại.';
  }
}

function asOptionalString(v: unknown, maxLen = 4000): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null;
}

function asOptionalStringArray(v: unknown, maxItems = 30, maxItemLen = 200): string[] | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v)) return null;
  return v
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .slice(0, maxItems)
    .map((item) => item.trim().slice(0, maxItemLen));
}

function asOptionalInt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  return null;
}

function asOptionalBoolean(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null;
}

function asOptionalUuid(v: unknown): string | null {
  return typeof v === 'string' && UUID_REGEX.test(v.trim()) ? v.trim() : null;
}

export function createWiseBeeKnowledgeHandler(deps: KnowledgeRuntimeHandlerDeps) {
  const allowStudentPilot = deps.allowStudentPilot === true;

  const emitTelemetry = (entry: KnowledgeTelemetryEntry) => {
    if (typeof deps.telemetryLogger === 'function') {
      try {
        deps.telemetryLogger(entry);
      } catch {
        // Never break request on telemetry failure
      }
    }
  };

  return async function handleWiseBeeKnowledgeRequest(req: Request): Promise<Response> {
    const startedAt = Date.now();
    let actionName: string | null = null;
    let actorRole: string | null = null;
    let leaseId: string | null = null;

    const finalizeResponse = (
      status: number,
      payload: Record<string, unknown>,
      corsHeaders: Record<string, string>,
      matchTier: string | null = null,
      errorCode: string | null = null
    ) => {
      emitTelemetry({
        service: 'wise-bee-knowledge',
        action: actionName,
        actorRole,
        httpStatus: status,
        matchTier,
        errorCode,
        leaseId,
        durationMs: Math.max(0, Date.now() - startedAt),
      });
      return buildJsonResponse(status, payload, corsHeaders);
    };

    // Gate 1: Fail-Closed CORS & HTTP Method
    const cors = evaluateCorsPolicy(req.headers.get('origin'), deps.allowedOrigins, {
      isPreflight: req.method === 'OPTIONS',
      requireOriginHeader: true,
    });
    if (!cors.allowed) {
      return finalizeResponse(
        403,
        { ok: false, errorCode: 'CORS_ORIGIN_FORBIDDEN', message: 'Nguồn truy cập không hợp lệ (Fail-Closed).' },
        cors.headers,
        null,
        'CORS_ORIGIN_FORBIDDEN'
      );
    }
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors.headers });
    }
    if (req.method !== 'POST') {
      return finalizeResponse(
        405,
        { ok: false, errorCode: 'METHOD_NOT_ALLOWED', message: 'Chỉ chấp nhận phương thức POST.' },
        cors.headers,
        null,
        'METHOD_NOT_ALLOWED'
      );
    }

    // Gate 2: Bearer Pre-Auth Structure Check (Zero Auth/DB calls on malformed token)
    const preAuth = preValidateBearerJwt(req.headers.get('authorization'));
    if (!preAuth.ok) {
      return finalizeResponse(
        401,
        { ok: false, errorCode: preAuth.errorCode, message: 'Vui lòng đăng nhập hợp lệ để tiếp tục.' },
        cors.headers,
        null,
        preAuth.errorCode
      );
    }

    // Gate 3: Raw Body Limit (<= 16 KB) & JSON Parsing
    const parsedBody = await readLimitedJsonBody(req, MAX_RAW_BODY_BYTES);
    if (!parsedBody.ok) {
      return finalizeResponse(
        parsedBody.httpStatus,
        { ok: false, errorCode: parsedBody.errorCode, message: 'Dữ liệu gửi lên không hợp lệ hoặc vượt quá giới hạn kích thước.' },
        cors.headers,
        null,
        parsedBody.errorCode
      );
    }

    const body = parsedBody.body;
    const rawAction = typeof body.action === 'string' ? body.action.trim() : 'query';
    if (!(ALLOWED_SERVICE_ACTIONS as readonly string[]).includes(rawAction)) {
      return finalizeResponse(
        400,
        { ok: false, errorCode: 'INVALID_ACTION', message: 'Hành động yêu cầu không được hỗ trợ.' },
        cors.headers,
        null,
        'INVALID_ACTION'
      );
    }
    actionName = rawAction;

    // Gate 4: Authoritative JWT Verification via Supabase Auth (`getUser(jwt)`)
    let verifiedUserId = '';
    try {
      const authRes = await deps.authClient.auth.getUser(preAuth.jwt);
      if (authRes.error || !authRes.data?.user?.id || !UUID_REGEX.test(authRes.data.user.id)) {
        return finalizeResponse(
          401,
          { ok: false, errorCode: 'INVALID_TOKEN', message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' },
          cors.headers,
          null,
          'INVALID_TOKEN'
        );
      }
      verifiedUserId = authRes.data.user.id;
    } catch {
      return finalizeResponse(
        401,
        { ok: false, errorCode: 'INVALID_TOKEN', message: 'Không thể xác thực phiên đăng nhập.' },
        cors.headers,
        null,
        'INVALID_TOKEN'
      );
    }

    // Gate 5: Authoritative Server Profile Lookup (NEVER trusts client role/class/grade)
    let profile: KnowledgeProfileRow | null = null;
    try {
      const profRes = await deps.profileDirectory.getProfileById(verifiedUserId);
      if (profRes.error || !profRes.data) {
        return finalizeResponse(
          403,
          { ok: false, errorCode: 'ACCOUNT_DISABLED', message: 'Không tìm thấy hồ sơ tài khoản hợp lệ.' },
          cors.headers,
          null,
          'ACCOUNT_DISABLED'
        );
      }
      profile = profRes.data;
    } catch {
      return finalizeResponse(
        503,
        { ok: false, errorCode: 'INTERNAL_ERROR', message: 'Không thể kiểm tra hồ sơ tài khoản lúc này.' },
        cors.headers,
        null,
        'INTERNAL_ERROR'
      );
    }

    if (profile.is_disabled === true) {
      return finalizeResponse(
        403,
        { ok: false, errorCode: 'ACCOUNT_DISABLED', message: 'Tài khoản hiện đang bị khóa.' },
        cors.headers,
        null,
        'ACCOUNT_DISABLED'
      );
    }

    if (profile.role !== 'admin' && profile.role !== 'teacher' && profile.role !== 'student') {
      return finalizeResponse(
        403,
        { ok: false, errorCode: 'FORBIDDEN', message: 'Vai trò tài khoản không hợp lệ.' },
        cors.headers,
        null,
        'FORBIDDEN'
      );
    }
    const verifiedRole: OfflineUserRole = profile.role;
    actorRole = verifiedRole;

    // Gate 6: Independent ENV Gate (must be explicitly enabled)
    // Exception: Admin may inspect/manage drafts or toggle DB config ONLY when ENV gate is ON (strict fail-closed).
    if (!deps.envOfflineEnabled) {
      return finalizeResponse(
        503,
        {
          ok: false,
          errorCode: 'OFFLINE_FEATURE_DISABLED',
          message: friendlyErrorMessage('OFFLINE_FEATURE_DISABLED'),
        },
        cors.headers,
        null,
        'OFFLINE_FEATURE_DISABLED'
      );
    }

    // Gate 7: Phase 4 Student Hard Block (Student activation remains strictly OFF outside fixture testing)
    if (verifiedRole === 'student' && !allowStudentPilot) {
      return finalizeResponse(
        403,
        {
          ok: false,
          errorCode: 'STUDENT_PILOT_NOT_ENABLED',
          message: friendlyErrorMessage('STUDENT_PILOT_NOT_ENABLED'),
        },
        cors.headers,
        null,
        'STUDENT_PILOT_NOT_ENABLED'
      );
    }

    // Gate 8: Dispatch strictly over fixed action allowlist using verifiedUserId ONLY
    if (rawAction === 'query') {
      // Run server-side input guardrails BEFORE acquiring DB lease or reading KB
      const inputCheck = validateOfflineInput(body.question, verifiedRole, {
        rawBodyByteLength: parsedBody.rawBytes,
      });
      if (!inputCheck.ok) {
        return finalizeResponse(
          inputCheck.httpStatus,
          {
            ok: false,
            mode: 'offline_knowledge_v1',
            matchTier: 'BLOCKED',
            errorCode: inputCheck.errorCode,
            message: inputCheck.userMessage,
            replyMarkdown: inputCheck.userMessage,
            retryable: false,
          },
          cors.headers,
          'BLOCKED',
          inputCheck.errorCode
        );
      }

      const requestId = asOptionalUuid(body.requestId) ?? crypto.randomUUID();
      const subjectFilter =
        typeof body.subject === 'string' && (ALLOWED_KNOWLEDGE_SUBJECTS as readonly string[]).includes(body.subject)
          ? body.subject
          : null;
      const lessonCode = asOptionalString(body.lessonCode, 80);

      // Step 8.1: Acquire rate-limit & concurrency lease via server-only RPC
      let leaseData: Record<string, unknown>;
      try {
        const leaseRes = await deps.rpcClient.rpc('rpc_wbk_acquire_query_lease', {
          p_actor_id: verifiedUserId,
          p_request_id: requestId,
        });
        if (leaseRes.error || !leaseRes.data || typeof leaseRes.data !== 'object') {
          return finalizeResponse(
            503,
            { ok: false, errorCode: 'INTERNAL_ERROR', message: 'Không thể khởi tạo phiên hỏi đáp lúc này.' },
            cors.headers,
            null,
            'INTERNAL_ERROR'
          );
        }
        leaseData = leaseRes.data as Record<string, unknown>;
      } catch {
        return finalizeResponse(
          503,
          { ok: false, errorCode: 'INTERNAL_ERROR', message: 'Lỗi kết nối dịch vụ kiểm soát lượt hỏi.' },
          cors.headers,
          null,
          'INTERNAL_ERROR'
        );
      }

      if (leaseData.ok !== true || typeof leaseData.leaseId !== 'string') {
        const errCode = typeof leaseData.errorCode === 'string' ? leaseData.errorCode : 'INTERNAL_ERROR';
        const status = mapRpcErrorToHttpStatus(errCode);
        return finalizeResponse(
          status,
          {
            ok: false,
            errorCode: errCode,
            message: friendlyErrorMessage(errCode),
            retryable: errCode === 'CONCURRENCY_LIMIT_EXCEEDED',
          },
          cors.headers,
          null,
          errCode
        );
      }

      leaseId = leaseData.leaseId;
      let released = false;
      const safeReleaseLease = async (
        outcome: 'COMPLETED' | 'RELEASED_ON_ERROR',
        matchTier: string | null,
        errorCode: string | null
      ) => {
        if (released || !leaseId) return;
        released = true;
        try {
          await deps.rpcClient.rpc('rpc_wbk_release_query_lease', {
            p_actor_id: verifiedUserId,
            p_lease_id: leaseId,
            p_outcome: outcome,
            p_match_tier: matchTier,
            p_error_code: errorCode,
          });
        } catch {
          // Lease will still auto-reclaim after request_lease_seconds in DB
        }
      };

      try {
        // Step 8.2: Fetch ONLY authorized PUBLISHED entries for verifiedUserId
        const kbRes = await deps.rpcClient.rpc('rpc_wbk_fetch_published_knowledge', {
          p_actor_id: verifiedUserId,
          p_subject: subjectFilter,
        });

        if (kbRes.error || !kbRes.data || typeof kbRes.data !== 'object') {
          await safeReleaseLease('RELEASED_ON_ERROR', null, 'KB_FETCH_ERROR');
          return finalizeResponse(
            503,
            { ok: false, errorCode: 'KB_FETCH_ERROR', message: 'Không thể tải kho tri thức nhà trường lúc này.', retryable: true },
            cors.headers,
            null,
            'KB_FETCH_ERROR'
          );
        }

        const kbPayload = kbRes.data as Record<string, unknown>;
        if (kbPayload.ok !== true) {
          const errCode = typeof kbPayload.errorCode === 'string' ? kbPayload.errorCode : 'KB_FETCH_ERROR';
          await safeReleaseLease('RELEASED_ON_ERROR', null, errCode);
          return finalizeResponse(
            mapRpcErrorToHttpStatus(errCode),
            { ok: false, errorCode: errCode, message: friendlyErrorMessage(errCode), retryable: false },
            cors.headers,
            null,
            errCode
          );
        }

        const entries = Array.isArray(kbPayload.entries) ? (kbPayload.entries as KnowledgeEntry[]) : [];
        const callerGradeLevel = typeof kbPayload.callerGradeLevel === 'number' ? kbPayload.callerGradeLevel : null;
        const callerClassId = typeof kbPayload.callerClassId === 'string' ? kbPayload.callerClassId : null;

        // Step 8.3: Pure deterministic Offline Engine evaluation (ZERO external AI calls)
        const answer = answerOfflineKnowledgeQuery(
          {
            question: inputCheck.sanitizedQuestion,
            role: verifiedRole,
            callerGradeLevel,
            callerClassId,
            lessonCode,
            rawBodyByteLength: parsedBody.rawBytes,
          },
          entries
        );

        await safeReleaseLease('COMPLETED', answer.matchTier, answer.errorCode);

        const dailyUsed = typeof leaseData.dailyUsed === 'number' ? leaseData.dailyUsed : 0;
        const dailyLimit = typeof leaseData.dailyLimit === 'number' ? leaseData.dailyLimit : 0;

        return finalizeResponse(
          answer.httpStatus,
          {
            ok: answer.ok,
            mode: 'offline_knowledge_v1',
            externalAiUsed: false,
            matchTier: answer.matchTier,
            matchedKnowledgeCode: answer.matchedKnowledgeCode,
            replyMarkdown: answer.replyMarkdown,
            studyHint: answer.studyHint,
            sourceCitation: answer.sourceCitation,
            clarificationSuggestions: answer.clarificationSuggestions,
            errorCode: answer.errorCode,
            message: answer.ok ? null : answer.replyMarkdown,
            quota: {
              dailyUsed,
              dailyLimit,
              dailyRemaining: Math.max(0, dailyLimit - dailyUsed),
            },
          },
          cors.headers,
          answer.matchTier,
          answer.errorCode
        );
      } catch {
        await safeReleaseLease('RELEASED_ON_ERROR', null, 'INTERNAL_ERROR');
        return finalizeResponse(
          500,
          { ok: false, errorCode: 'INTERNAL_ERROR', message: 'Đã xảy ra lỗi khi xử lý câu hỏi. Lượt hỏi của bạn đã được hoàn lại.', retryable: true },
          cors.headers,
          null,
          'INTERNAL_ERROR'
        );
      }
    }

    // Management actions require Admin or Teacher role
    if (verifiedRole !== 'admin' && verifiedRole !== 'teacher') {
      return finalizeResponse(
        403,
        { ok: false, errorCode: 'FORBIDDEN', message: 'Chức năng quản lý kho tri thức chỉ dành cho Quản trị viên và Giáo viên.' },
        cors.headers,
        null,
        'FORBIDDEN'
      );
    }

    const forwardRpc = async (fnName: KnowledgeServerRpcName, args: Record<string, unknown>) => {
      try {
        const res = await deps.rpcClient.rpc(fnName, args);
        if (res.error || !res.data || typeof res.data !== 'object') {
          return finalizeResponse(
            500,
            { ok: false, errorCode: 'INTERNAL_ERROR', message: 'Lỗi xử lý cơ sở dữ liệu kho tri thức.' },
            cors.headers,
            null,
            'INTERNAL_ERROR'
          );
        }
        const data = res.data as Record<string, unknown>;
        if (data.ok !== true) {
          const errCode = typeof data.errorCode === 'string' ? data.errorCode : 'BAD_REQUEST';
          return finalizeResponse(
            mapRpcErrorToHttpStatus(errCode),
            { ...data, ok: false, errorCode: errCode, message: friendlyErrorMessage(errCode) },
            cors.headers,
            null,
            errCode
          );
        }
        return finalizeResponse(200, data, cors.headers, null, null);
      } catch {
        return finalizeResponse(
          503,
          { ok: false, errorCode: 'INTERNAL_ERROR', message: 'Không thể kết nối kho tri thức lúc này.' },
          cors.headers,
          null,
          'INTERNAL_ERROR'
        );
      }
    };

    if (rawAction === 'list_manageable') {
      const statusFilter = asOptionalString(body.status, 24);
      const subjectFilter = asOptionalString(body.subject, 32);
      return forwardRpc('rpc_wbk_list_manageable_entries', {
        p_actor_id: verifiedUserId,
        p_status: statusFilter,
        p_subject: subjectFilter,
      });
    }

    if (rawAction === 'get_revisions') {
      const entryId = asOptionalUuid(body.entryId);
      if (!entryId) {
        return finalizeResponse(400, { ok: false, errorCode: 'INVALID_ENTRY_ID', message: 'Thiếu mã mục kiến thức hợp lệ.' }, cors.headers, null, 'INVALID_ENTRY_ID');
      }
      return forwardRpc('rpc_wbk_get_entry_revisions', {
        p_actor_id: verifiedUserId,
        p_entry_id: entryId,
      });
    }

    if (rawAction === 'upsert_draft') {
      return forwardRpc('rpc_wbk_upsert_draft', {
        p_actor_id: verifiedUserId,
        p_entry_id: asOptionalUuid(body.entryId),
        p_expected_version: asOptionalInt(body.expectedVersion),
        p_knowledge_code: asOptionalString(body.knowledgeCode, 64),
        p_subject: asOptionalString(body.subject, 32),
        p_grade_level: asOptionalInt(body.gradeLevel) ?? 0,
        p_topic: asOptionalString(body.topic, 160),
        p_lesson_code: asOptionalString(body.lessonCode, 80),
        p_scope_type: asOptionalString(body.scopeType, 16) ?? (verifiedRole === 'teacher' ? 'class' : 'school'),
        p_class_id: asOptionalUuid(body.classId),
        p_target_roles: asOptionalStringArray(body.targetRoles, 5, 16) ?? ['student', 'teacher', 'admin'],
        p_intent_type: asOptionalString(body.intentType, 24) ?? 'knowledge',
        p_canonical_question: asOptionalString(body.canonicalQuestion, 300),
        p_question_variants: asOptionalStringArray(body.questionVariants, 20, 200) ?? [],
        p_keywords: asOptionalStringArray(body.keywords, 30, 120) ?? [],
        p_answer_markdown: asOptionalString(body.answerMarkdown, 4000),
        p_study_hint: asOptionalString(body.studyHint, 500),
        p_source_citation: asOptionalString(body.sourceCitation, 300),
      });
    }

    if (rawAction === 'transition_status') {
      const entryId = asOptionalUuid(body.entryId);
      const expectedVersion = asOptionalInt(body.expectedVersion);
      const targetStatus = asOptionalString(body.targetStatus, 24);
      if (!entryId || !expectedVersion || !targetStatus) {
        return finalizeResponse(
          400,
          { ok: false, errorCode: 'INVALID_TRANSITION_PAYLOAD', message: 'Thiếu entryId, expectedVersion hoặc targetStatus hợp lệ.' },
          cors.headers,
          null,
          'INVALID_TRANSITION_PAYLOAD'
        );
      }
      return forwardRpc('rpc_wbk_transition_status', {
        p_actor_id: verifiedUserId,
        p_entry_id: entryId,
        p_expected_version: expectedVersion,
        p_target_status: targetStatus,
        p_review_note: asOptionalString(body.reviewNote, 500),
      });
    }

    if (verifiedRole !== 'admin') {
      return finalizeResponse(
        403,
        { ok: false, errorCode: 'ADMIN_REQUIRED', message: 'Chỉ Quản trị viên mới được thực hiện thao tác này.' },
        cors.headers,
        null,
        'ADMIN_REQUIRED'
      );
    }

    if (rawAction === 'admin_set_teacher_scope') {
      const teacherId = asOptionalUuid(body.teacherId);
      const classId = asOptionalUuid(body.classId);
      const subject = asOptionalString(body.subject, 32);
      const isActive = asOptionalBoolean(body.isActive);
      if (!teacherId || !classId || !subject || isActive === null) {
        return finalizeResponse(
          400,
          { ok: false, errorCode: 'INVALID_SCOPE_PAYLOAD', message: 'Thiếu thông tin phân quyền giáo viên hợp lệ.' },
          cors.headers,
          null,
          'INVALID_SCOPE_PAYLOAD'
        );
      }
      return forwardRpc('rpc_wbk_admin_set_teacher_scope', {
        p_actor_id: verifiedUserId,
        p_teacher_id: teacherId,
        p_class_id: classId,
        p_subject: subject,
        p_is_active: isActive,
        p_can_publish_class: asOptionalBoolean(body.canPublishClass) ?? false,
      });
    }

    // admin_set_config
    return forwardRpc('rpc_wbk_admin_set_config', {
      p_actor_id: verifiedUserId,
      p_offline_knowledge_enabled: asOptionalBoolean(body.offlineKnowledgeEnabled),
      p_allow_admin: asOptionalBoolean(body.allowAdmin),
      p_allow_teacher: asOptionalBoolean(body.allowTeacher),
      p_allow_student: asOptionalBoolean(body.allowStudent),
      p_admin_daily_limit: asOptionalInt(body.adminDailyLimit),
      p_teacher_daily_limit: asOptionalInt(body.teacherDailyLimit),
      p_student_daily_limit: asOptionalInt(body.studentDailyLimit),
      p_max_concurrent_per_user: asOptionalInt(body.maxConcurrentPerUser),
      p_request_lease_seconds: asOptionalInt(body.requestLeaseSeconds),
      p_daily_global_request_cap: asOptionalInt(body.dailyGlobalRequestCap),
    });
  };
}
