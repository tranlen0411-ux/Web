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

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.get('Authorization') || req.headers.get('authorization');
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+([^\s]+)$/i);
  if (!match || !match[1]) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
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
  config: Pick<WiseBeeAssistantConfig, 'allowAdmin' | 'allowTeacher' | 'allowStudent'>
): Promise<AuthVerificationResult> {
  const token = extractBearerToken(req);
  if (!token || token === 'anon' || token === 'anonymous') {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'AUTH_REQUIRED',
      message: 'Yêu cầu đăng nhập hợp lệ để sử dụng trợ lý Ong Thông Thái.',
    };
  }

  let userLookup: AuthUserLookupResult;
  try {
    userLookup = await authClient.auth.getUser(token);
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

  const verifiedCallerId = user.id.trim();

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
