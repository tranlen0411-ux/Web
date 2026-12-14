// supabase/functions/_shared/examRuntime.ts
// Secure Runtime Configuration & Fallback Resolution for Two-Project Architecture
// Supports:
// 1. Two-Project Mode (Production): Strict requirement of Core and Exam variables with Production Hostname Pinning.
// 2. Single-Project Mode (Staging): Fallback with Strict Identity Pinning to Staging hostname and Production Exclusion Guard.

export interface RuntimeConfig {
  coreUrl: string;
  coreAnonKey: string;
  coreServiceKey: string;
  examUrl: string;
  examServiceKey: string;
  mode?: 'two-project' | 'single-project';
}

export const APPROVED_STAGING_HOSTNAME = 'rcqgxmcqolxbrahhyxji.supabase.co';
export const APPROVED_PRODUCTION_CORE_HOSTNAME = 'nddimmxpymipalpxlops.supabase.co';
export const APPROVED_PRODUCTION_EXAM_HOSTNAME = 'szptvqkoiphrhlionfoh.supabase.co';

export interface ResolveRuntimeConfigOptions {
  allowedStagingHostname?: string;
  allowedCoreHostname?: string;
  allowedExamHostname?: string;
  enforceProductionHostnames?: boolean;
  requireExplicitStagingMode?: boolean;
}

export function validateProjectUrl(
  rawUrl: string,
  varName: string,
  options?: { requireHttps?: boolean; allowedHostname?: string }
): { ok: boolean; url?: string; hostname?: string; error?: string } {
  try {
    const parsed = new URL(rawUrl.trim());
    if (options?.requireHttps !== false) {
      if (parsed.protocol !== 'https:') {
        return { ok: false, error: `${varName}: Giao thức không an toàn. Bắt buộc sử dụng HTTPS.` };
      }
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: `${varName}: Chứa thông tin đăng nhập trong URL.` };
    }
    if (parsed.port && parsed.port !== '443' && parsed.port !== '') {
      return { ok: false, error: `${varName}: Cổng tùy chỉnh "${parsed.port}" không được phép.` };
    }
    if (parsed.search || parsed.hash) {
      return { ok: false, error: `${varName}: Chứa query hoặc hash fragment.` };
    }
    if (parsed.pathname !== '/' && parsed.pathname !== '') {
      return { ok: false, error: `${varName}: Base URL không được chứa đường dẫn: "${parsed.pathname}".` };
    }
    if (options?.allowedHostname && parsed.hostname !== options.allowedHostname) {
      return {
        ok: false,
        error: `${varName}: Hostname "${parsed.hostname}" không được phép trong cấu hình này. Chỉ chấp nhận ${options.allowedHostname}.`,
      };
    }
    return { ok: true, url: parsed.origin, hostname: parsed.hostname };
  } catch (_) {
    return { ok: false, error: `${varName}: URL không đúng định dạng.` };
  }
}

function parseSecretKeys(rawSecretKeys?: string): string | undefined {
  if (!rawSecretKeys) return undefined;
  try {
    const parsed = JSON.parse(rawSecretKeys);
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof parsed.default === 'string' &&
      parsed.default.trim() !== ''
    ) {
      return parsed.default.trim();
    }
  } catch (_) {
    // Fail-closed
  }
  return undefined;
}

export function resolveRuntimeConfig(
  envGetter?: (key: string) => string | undefined,
  options?: ResolveRuntimeConfigOptions
): RuntimeConfig | null {
  const getEnv = (key: string): string | undefined => {
    try {
      if (envGetter) {
        const val = envGetter(key);
        if (typeof val === 'string') return val.trim();
      }
      if (typeof Deno !== 'undefined' && typeof Deno.env?.get === 'function') {
        const val = Deno.env.get(key);
        if (typeof val === 'string') return val.trim();
      }
      return undefined;
    } catch (_) {
      return undefined;
    }
  };

  const coreUrl = getEnv('CORE_SUPABASE_URL');
  const coreAnonKey = getEnv('CORE_SUPABASE_ANON_KEY');
  const coreServiceKey = getEnv('CORE_SUPABASE_SERVICE_ROLE_KEY');

  const examUrlRaw = getEnv('EXAM_SUPABASE_URL') || getEnv('NEW_SUPABASE_URL');
  const examServiceKeyRaw = getEnv('EXAM_SUPABASE_SERVICE_ROLE_KEY') || getEnv('NEW_SUPABASE_SERVICE_ROLE_KEY');

  const hasAnyTwoProjectVar = Boolean(
    coreUrl || coreAnonKey || coreServiceKey || examUrlRaw || examServiceKeyRaw
  );

  // Mode 1: Two-Project Mode (Production)
  if (hasAnyTwoProjectVar) {
    const examUrl = examUrlRaw || getEnv('SUPABASE_URL');
    let examServiceKey = examServiceKeyRaw || getEnv('SUPABASE_SERVICE_ROLE_KEY');
    if (!examServiceKey) {
      examServiceKey = parseSecretKeys(getEnv('SUPABASE_SECRET_KEYS'));
    }

    if (!coreUrl || !coreAnonKey || !coreServiceKey || !examUrl || !examServiceKey) {
      return null;
    }

    const targetCoreHostname = options?.allowedCoreHostname || APPROVED_PRODUCTION_CORE_HOSTNAME;
    const targetExamHostname = options?.allowedExamHostname || APPROVED_PRODUCTION_EXAM_HOSTNAME;

    const validatedCore = validateProjectUrl(coreUrl, 'CORE_SUPABASE_URL', {
      requireHttps: true,
      allowedHostname: options?.enforceProductionHostnames === false ? undefined : targetCoreHostname,
    });
    if (!validatedCore.ok || !validatedCore.url) return null;

    const validatedExam = validateProjectUrl(examUrl, 'EXAM_SUPABASE_URL', {
      requireHttps: true,
      allowedHostname: options?.enforceProductionHostnames === false ? undefined : targetExamHostname,
    });
    if (!validatedExam.ok || !validatedExam.url) return null;

    // Core và Exam bắt buộc là 2 host riêng biệt
    if (validatedCore.hostname === validatedExam.hostname) {
      return null;
    }

    return {
      coreUrl: validatedCore.url,
      coreAnonKey,
      coreServiceKey,
      examUrl: validatedExam.url,
      examServiceKey,
      mode: 'two-project',
    };
  }

  // Guard 1: Independent Production Environment Exclusion
  // Kiểm tra độc lập tất cả các biến môi trường: ENVIRONMENT, APP_ENV, NODE_ENV, DENO_ENV.
  // Nếu BẤT KỲ biến nào có giá trị 'production', TUYỆT ĐỐI không cho phép Single-Project fallback.
  const productionIndicators = [
    getEnv('ENVIRONMENT'),
    getEnv('APP_ENV'),
    getEnv('NODE_ENV'),
    getEnv('DENO_ENV'),
  ];
  const hasAnyProductionEnv = productionIndicators.some(
    (val) => typeof val === 'string' && val.trim().toLowerCase() === 'production'
  );
  if (hasAnyProductionEnv) {
    return null; // Bất kỳ biến nào là production -> Chặn đứng Single-Project
  }

  const runtimeMode = getEnv('EXAM_RUNTIME_MODE')?.toLowerCase();
  const isExplicitTwoProject = runtimeMode === 'two-project';
  if (isExplicitTwoProject) {
    return null; // Yêu cầu Two-Project nhưng thiếu biến -> Fail-closed
  }

  // Guard 2: Explicit Staging Mode Closure
  // Mặc định bắt buộc EXAM_RUNTIME_MODE phải là 'staging' để kích hoạt Single-Project.
  // Nếu thiếu mode (undefined) hoặc sai mode -> Fail-closed ngay lập tức.
  const requireExplicitMode = options?.requireExplicitStagingMode ?? true;
  if (requireExplicitMode) {
    if (runtimeMode !== 'staging') {
      return null;
    }
  } else {
    if (runtimeMode && runtimeMode !== 'staging') {
      return null;
    }
  }

  // Mode 2: Single-Project Unified Mode (Staging) with Strict Identity Pinning
  const platformUrl = getEnv('SUPABASE_URL');
  const platformAnonKey = getEnv('SUPABASE_ANON_KEY');
  let platformServiceKey = getEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!platformServiceKey) {
    platformServiceKey = parseSecretKeys(getEnv('SUPABASE_SECRET_KEYS'));
  }

  if (platformUrl && platformAnonKey && platformServiceKey) {
    const targetHostname = options?.allowedStagingHostname || APPROVED_STAGING_HOSTNAME;
    const validatedPlatform = validateProjectUrl(platformUrl, 'SUPABASE_URL', {
      requireHttps: true,
      allowedHostname: targetHostname,
    });

    if (!validatedPlatform.ok || !validatedPlatform.url) {
      return null; // Hostname mismatch or insecure -> Fail-closed
    }

    return {
      coreUrl: validatedPlatform.url,
      coreAnonKey: platformAnonKey,
      coreServiceKey: platformServiceKey,
      examUrl: validatedPlatform.url,
      examServiceKey: platformServiceKey,
      mode: 'single-project',
    };
  }

  return null;
}
