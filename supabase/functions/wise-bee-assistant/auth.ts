// supabase/functions/wise-bee-assistant/auth.ts
// Wise Bee Gemini V1 (R2-B1) — Zero-Trust Server-Side Authentication & Role Authorization
// Pure TypeScript module (zero remote URL imports) for both Deno Edge Runtime and Node.js Contract Tests.

import type {
  VerifiedCallerContext,
  WiseBeeAssistantConfig,
  WiseBeeErrorCode,
} from './contracts.ts';

export interface AuthUserLookupResult {
  data: {
    user: {
      id: string;
      role?: string;
      is_anonymous?: boolean;
    } | null;
  } | null;
  error: unknown;
}

export interface CallerAuthVerificationClient {
  auth: {
    getUser(jwt?: string): Promise<AuthUserLookupResult>;
  };
}

export interface ProfileRow {
  id: string;
  role: string | null;
  is_disabled: boolean | null;
}

export interface ServerProfileDirectory {
  getProfileById(userId: string): Promise<{ data: ProfileRow | null; error: unknown }>;
}

export interface AuthVerificationSuccess {
  ok: true;
  context: VerifiedCallerContext;
}

export interface AuthVerificationFailure {
  ok: false;
  httpStatus: 401 | 403 | 500;
  errorCode: WiseBeeErrorCode;
  message: string;
}

export type AuthVerificationResult = AuthVerificationSuccess | AuthVerificationFailure;

export const MIN_JWT_TOKEN_LENGTH = 20;
export const MAX_BEARER_TOKEN_LENGTH = 8192;

const JWT_COMPACT_REGEX = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const FORBIDDEN_API_KEY_PREFIXES = ['sb_publishable_', 'sb_secret_'] as const;

export interface BearerPreAuthOptions {
  requireStrictJwtStructure?: boolean;
}

export type BearerPreAuthResult =
  | {
      ok: true;
      token: string;
    }
  | AuthVerificationFailure;

export type JwtOnlyVerificationResult =
  | {
      ok: true;
      callerId: string;
    }
  | AuthVerificationFailure;

function decodeBase64UrlJsonObject(segment: string): Record<string, unknown> | null {
  try {
    const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const base64 = padded + '='.repeat(padLen);
    if (typeof atob !== 'function') {
      return null;
    }
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const decodedText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const parsed = JSON.parse(decodedText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.get('Authorization') || req.headers.get('authorization');
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+([^\s]+)$/i);
  if (!match || !match[1]) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

/**
 * Performs zero-I/O pre-authentication filtering on the Authorization Bearer header.
 *
 * SECURITY INVARIANT:
 * - Unverified JWT decoding here is ONLY a negative pre-filter to reject malformed tokens,
 *   publishable/secret API keys, alg=none, and legacy `anon` JWTs BEFORE touching Supabase Auth
 *   or any `service_role` database query.
 * - Unverified decoded claims are NEVER trusted as proof of caller identity or role.
 */
export function inspectBearerTokenPreAuth(
  req: Request,
  options: BearerPreAuthOptions = {}
): BearerPreAuthResult {
  const token = extractBearerToken(req);
  if (!token || token.toLowerCase() === 'anon' || token.toLowerCase() === 'anonymous') {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'AUTH_REQUIRED',
      message: 'Yêu cầu đăng nhập hợp lệ để sử dụng trợ lý Ong Thông Thái.',
    };
  }

  if (token.length > MAX_BEARER_TOKEN_LENGTH) {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'INVALID_TOKEN',
      message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.',
    };
  }

  const lowerToken = token.toLowerCase();
  for (const prefix of FORBIDDEN_API_KEY_PREFIXES) {
    if (lowerToken.startsWith(prefix)) {
      return {
        ok: false,
        httpStatus: 401,
        errorCode: 'INVALID_TOKEN',
        message: 'Không chấp nhận API key làm mã xác thực người dùng.',
      };
    }
  }

  const isCompactJwt = JWT_COMPACT_REGEX.test(token);
  if (options.requireStrictJwtStructure === true) {
    if (token.length < MIN_JWT_TOKEN_LENGTH || !isCompactJwt) {
      return {
        ok: false,
        httpStatus: 401,
        errorCode: 'INVALID_TOKEN',
        message: 'Phiên đăng nhập không đúng định dạng JWT hợp lệ.',
      };
    }
  }

  // If token has 3-part JWT structure, apply fail-closed negative pre-filtering only
  if (isCompactJwt) {
    const parts = token.split('.');
    const header = decodeBase64UrlJsonObject(parts[0]);
    const payload = decodeBase64UrlJsonObject(parts[1]);

    if (!header || !payload) {
      return {
        ok: false,
        httpStatus: 401,
        errorCode: 'INVALID_TOKEN',
        message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.',
      };
    }

    const alg = typeof header.alg === 'string' ? header.alg.trim().toUpperCase() : '';
    if (!alg || alg === 'NONE') {
      return {
        ok: false,
        httpStatus: 401,
        errorCode: 'INVALID_TOKEN',
        message: 'Thuật toán chữ ký phiên đăng nhập không được hỗ trợ.',
      };
    }

    const rawRole = typeof payload.role === 'string' ? payload.role.trim().toLowerCase() : '';
    if (rawRole === 'anon' || payload.is_anonymous === true) {
      return {
        ok: false,
        httpStatus: 401,
        errorCode: 'AUTH_REQUIRED',
        message: 'Tài khoản khách (anonymous) hoặc anon key không được phép sử dụng trợ lý AI.',
      };
    }

    if (typeof payload.sub !== 'string' || payload.sub.trim() === '') {
      return {
        ok: false,
        httpStatus: 401,
        errorCode: 'INVALID_TOKEN',
        message: 'Mã phiên đăng nhập thiếu định danh người dùng hợp lệ.',
      };
    }
  }

  return {
    ok: true,
    token,
  };
}

/**
 * Verifies caller identity strictly via Supabase Auth (`getUser(token)` using ANON key,
 * supporting both ES256 and HS256 sessions) WITHOUT touching any `service_role` database table.
 */
export async function verifyCallerJwtOnly(
  req: Request,
  authClient: CallerAuthVerificationClient,
  options: BearerPreAuthOptions = {}
): Promise<JwtOnlyVerificationResult> {
  const preAuth = inspectBearerTokenPreAuth(req, options);
  if (!preAuth.ok) {
    return preAuth;
  }

  let userLookup: AuthUserLookupResult;
  try {
    userLookup = await authClient.auth.getUser(preAuth.token);
  } catch (_err) {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'INVALID_TOKEN',
      message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.',
    };
  }

  const user = userLookup?.data?.user;
  if (userLookup?.error || !user || typeof user.id !== 'string' || user.id.trim() === '') {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'INVALID_TOKEN',
      message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.',
    };
  }

  if (user.is_anonymous === true || user.role === 'anon') {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'AUTH_REQUIRED',
      message: 'Tài khoản khách (anonymous) không được phép sử dụng trợ lý AI.',
    };
  }

  return {
    ok: true,
    callerId: user.id.trim(),
  };
}

/**
 * Authorizes an ALREADY-VERIFIED caller ID against server-side `public.profiles`
 * (`role`, `is_disabled`) and detects explicit client spoofing attempts.
 */
export async function authorizeVerifiedCallerProfile(
  req: Request,
  rawBodyRecord: Record<string, unknown> | null,
  verifiedCallerId: string,
  profileDirectory: ServerProfileDirectory,
  config: Pick<WiseBeeAssistantConfig, 'allowAdmin' | 'allowTeacher' | 'allowStudent'>
): Promise<AuthVerificationResult> {
  // Server-side profile lookup (source of truth for role and is_disabled)
  let profileResult: { data: ProfileRow | null; error: unknown };
  try {
    profileResult = await profileDirectory.getProfileById(verifiedCallerId);
  } catch (_err) {
    return {
      ok: false,
      httpStatus: 500,
      errorCode: 'INTERNAL_ERROR',
      message: 'Không thể xác minh hồ sơ người dùng trên máy chủ.',
    };
  }

  if (profileResult.error) {
    return {
      ok: false,
      httpStatus: 500,
      errorCode: 'INTERNAL_ERROR',
      message: 'Không thể xác minh hồ sơ người dùng trên máy chủ.',
    };
  }

  const profile = profileResult.data;
  if (!profile || profile.id !== verifiedCallerId) {
    return {
      ok: false,
      httpStatus: 403,
      errorCode: 'PROFILE_NOT_FOUND',
      message: 'Hồ sơ người dùng không tồn tại trong hệ thống.',
    };
  }

  // Detect explicit client spoofing attempts in request body or custom headers
  const spoofedHeaderRole = req.headers.get('x-user-role') || req.headers.get('x-wise-bee-role');
  const spoofedHeaderUserId = req.headers.get('x-user-id') || req.headers.get('x-wise-bee-user-id');
  const bodyUserId = rawBodyRecord?.userId ?? rawBodyRecord?.user_id;
  const bodyRole = rawBodyRecord?.role ?? rawBodyRecord?.callerRole ?? rawBodyRecord?.user_role;

  if (
    (typeof spoofedHeaderUserId === 'string' && spoofedHeaderUserId.trim() !== verifiedCallerId) ||
    (typeof bodyUserId === 'string' && bodyUserId.trim() !== verifiedCallerId) ||
    (typeof spoofedHeaderRole === 'string' && spoofedHeaderRole.trim() !== profile.role) ||
    (typeof bodyRole === 'string' && bodyRole.trim() !== profile.role)
  ) {
    return {
      ok: false,
      httpStatus: 403,
      errorCode: 'ROLE_SPOOFING_DETECTED',
      message: 'Phát hiện thông tin định danh hoặc vai trò gửi từ trình duyệt không khớp với máy chủ.',
    };
  }

  if (profile.is_disabled === true) {
    return {
      ok: false,
      httpStatus: 403,
      errorCode: 'ACCOUNT_DISABLED',
      message: 'Tài khoản của bạn đã bị vô hiệu hóa.',
    };
  }

  if (profile.role === 'student') {
    if (!config.allowStudent) {
      return {
        ok: false,
        httpStatus: 403,
        errorCode: 'STUDENT_PILOT_DISABLED',
        message: 'Trợ lý Ong Thông Thái hiện đang tắt đối với tài khoản Học sinh trong giai đoạn Pilot.',
      };
    }

    return {
      ok: true,
      context: {
        callerId: verifiedCallerId,
        callerRole: 'student',
        isDisabled: false,
      },
    };
  }

  if (profile.role !== 'admin' && profile.role !== 'teacher') {
    return {
      ok: false,
      httpStatus: 403,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Tài khoản không có quyền sử dụng trợ lý Ong Thông Thái.',
    };
  }

  if (profile.role === 'admin' && !config.allowAdmin) {
    return {
      ok: false,
      httpStatus: 403,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Quyền sử dụng trợ lý cho Quản trị viên hiện đang tạm khóa.',
    };
  }

  if (profile.role === 'teacher' && !config.allowTeacher) {
    return {
      ok: false,
      httpStatus: 403,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Quyền sử dụng trợ lý cho Giáo viên hiện đang tạm khóa.',
    };
  }

  return {
    ok: true,
    context: {
      callerId: verifiedCallerId,
      callerRole: profile.role,
      isDisabled: false,
    },
  };
}

/**
 * Verifies the caller's identity strictly via Supabase Auth (`getUser`) and derives
 * `role` + `is_disabled` exclusively from server-side `public.profiles`.
 *
 * Security Invariants:
 * 1. Never trusts `userId` or `role` supplied in the client request body or headers.
 * 2. Actively detects and blocks explicit client spoofing attempts (`ROLE_SPOOFING_DETECTED`).
 * 3. Rejects anonymous users (`401 AUTH_REQUIRED` / `INVALID_TOKEN`).
 * 4. Rejects disabled users (`403 ACCOUNT_DISABLED`).
 * 5. Enforces student pilot/feature toggle (`config.allowStudent`) before allowing `student`.
 * 6. Allows only active `admin`, `teacher`, and `student` accounts when enabled in `config`.
 */
export async function verifyCallerAndAuthorizeRole(
  req: Request,
  rawBodyRecord: Record<string, unknown> | null,
  authClient: CallerAuthVerificationClient,
  profileDirectory: ServerProfileDirectory,
  config: Pick<WiseBeeAssistantConfig, 'allowAdmin' | 'allowTeacher' | 'allowStudent'>,
  options: BearerPreAuthOptions = {}
): Promise<AuthVerificationResult> {
  const jwtResult = await verifyCallerJwtOnly(req, authClient, options);
  if (!jwtResult.ok) {
    return jwtResult;
  }
  return authorizeVerifiedCallerProfile(
    req,
    rawBodyRecord,
    jwtResult.callerId,
    profileDirectory,
    config
  );
}
