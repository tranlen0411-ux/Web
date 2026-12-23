// supabase/functions/_shared/examRuntime.test.ts
// Comprehensive Unit Test Suite for Exam Runtime Two-Project vs Single-Project Resolution

import { assertEquals, assertNotEquals } from 'https://deno.land/std@0.168.0/testing/asserts.ts';
import {
  resolveRuntimeConfig,
  validateProjectUrl,
  APPROVED_STAGING_HOSTNAME,
} from './examRuntime.ts';

Deno.test('1. Two-Project Mode (Production): Hợp lệ khi đủ cả 5 biến môi trường định danh', () => {
  const env: Record<string, string> = {
    CORE_SUPABASE_URL: 'https://nddimmxpymipalpxlops.supabase.co',
    CORE_SUPABASE_ANON_KEY: 'core-anon-key-secret',
    CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service-key-secret',
    EXAM_SUPABASE_URL: 'https://szptvqkoiphrhlionfoh.supabase.co',
    EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service-key-secret',
  };

  const cfg = resolveRuntimeConfig((k) => env[k]);
  assertNotEquals(cfg, null);
  assertEquals(cfg?.mode, 'two-project');
  assertEquals(cfg?.coreUrl, 'https://nddimmxpymipalpxlops.supabase.co');
  assertEquals(cfg?.coreAnonKey, 'core-anon-key-secret');
  assertEquals(cfg?.coreServiceKey, 'core-service-key-secret');
  assertEquals(cfg?.examUrl, 'https://szptvqkoiphrhlionfoh.supabase.co');
  assertEquals(cfg?.examServiceKey, 'exam-service-key-secret');
});

Deno.test('2. Two-Project Mode (Production): Hỗ trợ alias NEW_SUPABASE_URL và NEW_SUPABASE_SERVICE_ROLE_KEY', () => {
  const env: Record<string, string> = {
    CORE_SUPABASE_URL: 'https://nddimmxpymipalpxlops.supabase.co',
    CORE_SUPABASE_ANON_KEY: 'core-anon-key-secret',
    CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service-key-secret',
    NEW_SUPABASE_URL: 'https://szptvqkoiphrhlionfoh.supabase.co',
    NEW_SUPABASE_SERVICE_ROLE_KEY: 'new-service-key-secret',
  };

  const cfg = resolveRuntimeConfig((k) => env[k]);
  assertNotEquals(cfg, null);
  assertEquals(cfg?.mode, 'two-project');
  assertEquals(cfg?.examUrl, 'https://szptvqkoiphrhlionfoh.supabase.co');
  assertEquals(cfg?.examServiceKey, 'new-service-key-secret');
});

Deno.test('3. Two-Project Mode (Production): FAIL-CLOSED khi thiếu bất kỳ biến nào trong cấu hình', () => {
  // Chỉ có CORE_SUPABASE_URL, thiếu key và exam
  const envA: Record<string, string> = {
    CORE_SUPABASE_URL: 'https://nddimmxpymipalpxlops.supabase.co',
  };
  assertEquals(resolveRuntimeConfig((k) => envA[k]), null);

  // Chỉ có EXAM_SUPABASE_URL, thiếu CORE
  const envB: Record<string, string> = {
    EXAM_SUPABASE_URL: 'https://szptvqkoiphrhlionfoh.supabase.co',
    EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service-key-secret',
  };
  assertEquals(resolveRuntimeConfig((k) => envB[k]), null);

  // Có CORE nhưng thiếu EXAM Service Role Key
  const envC: Record<string, string> = {
    CORE_SUPABASE_URL: 'https://nddimmxpymipalpxlops.supabase.co',
    CORE_SUPABASE_ANON_KEY: 'core-anon',
    CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service',
    EXAM_SUPABASE_URL: 'https://szptvqkoiphrhlionfoh.supabase.co',
  };
  assertEquals(resolveRuntimeConfig((k) => envC[k]), null);
});

Deno.test('4. Two-Project Mode (Production): Từ chối URL không an toàn (HTTP thay vì HTTPS)', () => {
  const env: Record<string, string> = {
    CORE_SUPABASE_URL: 'http://nddimmxpymipalpxlops.supabase.co', // HTTP
    CORE_SUPABASE_ANON_KEY: 'core-anon',
    CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service',
    EXAM_SUPABASE_URL: 'https://szptvqkoiphrhlionfoh.supabase.co',
    EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service',
  };
  assertEquals(resolveRuntimeConfig((k) => env[k]), null);
});

Deno.test('5. Single-Project Mode (Staging): Kích hoạt thành công khi trỏ đúng Staging rcqgxmcqolxbrahhyxji và có EXAM_RUNTIME_MODE=staging', () => {
  const env: Record<string, string> = {
    EXAM_RUNTIME_MODE: 'staging',
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service-role-key',
  };

  const cfg = resolveRuntimeConfig((k) => env[k]);
  assertNotEquals(cfg, null);
  assertEquals(cfg?.mode, 'single-project');
  assertEquals(cfg?.coreUrl, 'https://rcqgxmcqolxbrahhyxji.supabase.co');
  assertEquals(cfg?.coreAnonKey, 'staging-anon-key');
  assertEquals(cfg?.coreServiceKey, 'staging-service-role-key');
  assertEquals(cfg?.examUrl, 'https://rcqgxmcqolxbrahhyxji.supabase.co');
  assertEquals(cfg?.examServiceKey, 'staging-service-role-key');
});

Deno.test('6. Single-Project Mode (Staging): Hỗ trợ SUPABASE_SECRET_KEYS json fallback', () => {
  const env: Record<string, string> = {
    EXAM_RUNTIME_MODE: 'staging',
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon-key',
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'staging-secret-from-json' }),
  };

  const cfg = resolveRuntimeConfig((k) => env[k]);
  assertNotEquals(cfg, null);
  assertEquals(cfg?.mode, 'single-project');
  assertEquals(cfg?.examServiceKey, 'staging-secret-from-json');
});

Deno.test('7. Production Defense: CHẶN TUYỆT ĐỐI fallback trên Production Exam host (szptvqkoiphrhlionfoh)', () => {
  // Tình huống nguy hiểm: Edge function chạy trên Production Exam nhưng thiếu biến CORE_
  // Tuyệt đối KHÔNG được fallback Single-Project trên host này!
  const env: Record<string, string> = {
    EXAM_RUNTIME_MODE: 'staging',
    SUPABASE_URL: 'https://szptvqkoiphrhlionfoh.supabase.co',
    SUPABASE_ANON_KEY: 'prod-exam-anon',
    SUPABASE_SERVICE_ROLE_KEY: 'prod-exam-service',
  };

  const cfg = resolveRuntimeConfig((k) => env[k]);
  assertEquals(cfg, null, 'Phải fail-closed vì hostname không khớp APPROVED_STAGING_HOSTNAME');
});

Deno.test('8. Production Defense: CHẶN TUYỆT ĐỐI fallback trên Production Core host (nddimmxpymipalpxlops)', () => {
  const env: Record<string, string> = {
    EXAM_RUNTIME_MODE: 'staging',
    SUPABASE_URL: 'https://nddimmxpymipalpxlops.supabase.co',
    SUPABASE_ANON_KEY: 'prod-core-anon',
    SUPABASE_SERVICE_ROLE_KEY: 'prod-core-service',
  };

  const cfg = resolveRuntimeConfig((k) => env[k]);
  assertEquals(cfg, null, 'Phải fail-closed vì hostname không khớp APPROVED_STAGING_HOSTNAME');
});

Deno.test('9. Security Guard: Chặn URL chứa credentials hoặc query/hash injection', () => {
  const envA: Record<string, string> = {
    EXAM_RUNTIME_MODE: 'staging',
    SUPABASE_URL: 'https://admin:pass@rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'anon',
    SUPABASE_SERVICE_ROLE_KEY: 'service',
  };
  assertEquals(resolveRuntimeConfig((k) => envA[k]), null);

  const envB: Record<string, string> = {
    EXAM_RUNTIME_MODE: 'staging',
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co?token=evil',
    SUPABASE_ANON_KEY: 'anon',
    SUPABASE_SERVICE_ROLE_KEY: 'service',
  };
  assertEquals(resolveRuntimeConfig((k) => envB[k]), null);
});

Deno.test('10. Môi trường rỗng: Trả về null an toàn', () => {
  assertEquals(resolveRuntimeConfig(() => undefined), null);
});

Deno.test('11. Production Defense: Kiểm tra độc lập từng biến ENVIRONMENT, APP_ENV, NODE_ENV, DENO_ENV khi là production', () => {
  // 11a: ENVIRONMENT=production
  const env1: Record<string, string> = {
    ENVIRONMENT: 'production',
    EXAM_RUNTIME_MODE: 'staging',
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service',
  };
  assertEquals(resolveRuntimeConfig((k) => env1[k]), null, 'Bắt buộc fail-closed vì ENVIRONMENT=production');

  // 11b: APP_ENV=production
  const env2: Record<string, string> = {
    APP_ENV: 'production',
    EXAM_RUNTIME_MODE: 'staging',
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service',
  };
  assertEquals(resolveRuntimeConfig((k) => env2[k]), null, 'Bắt buộc fail-closed vì APP_ENV=production');

  // 11c: NODE_ENV=production
  const env3: Record<string, string> = {
    NODE_ENV: 'production',
    EXAM_RUNTIME_MODE: 'staging',
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service',
  };
  assertEquals(resolveRuntimeConfig((k) => env3[k]), null, 'Bắt buộc fail-closed vì NODE_ENV=production');

  // 11d: DENO_ENV=production
  const env4: Record<string, string> = {
    DENO_ENV: 'production',
    EXAM_RUNTIME_MODE: 'staging',
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service',
  };
  assertEquals(resolveRuntimeConfig((k) => env4[k]), null, 'Bắt buộc fail-closed vì DENO_ENV=production');
});

Deno.test('12. Production Two-Project: CORE_SUPABASE_URL trỏ nhầm sang Staging -> FAIL-CLOSED', () => {
  const env: Record<string, string> = {
    CORE_SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co', // Trỏ nhầm sang Staging!
    CORE_SUPABASE_ANON_KEY: 'core-anon',
    CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service',
    EXAM_SUPABASE_URL: 'https://szptvqkoiphrhlionfoh.supabase.co',
    EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service',
  };
  assertEquals(resolveRuntimeConfig((k) => env[k]), null, 'Phải fail-closed vì CORE trỏ nhầm sang Staging');
});

Deno.test('13. Production Two-Project: EXAM_SUPABASE_URL trỏ nhầm sang Staging -> FAIL-CLOSED', () => {
  const env: Record<string, string> = {
    CORE_SUPABASE_URL: 'https://nddimmxpymipalpxlops.supabase.co',
    CORE_SUPABASE_ANON_KEY: 'core-anon',
    CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service',
    EXAM_SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co', // Trỏ nhầm sang Staging!
    EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service',
  };
  assertEquals(resolveRuntimeConfig((k) => env[k]), null, 'Phải fail-closed vì EXAM trỏ nhầm sang Staging');
});

Deno.test('14. Production Two-Project: CORE_SUPABASE_URL trỏ sang dự án lạ bên ngoài -> FAIL-CLOSED', () => {
  const env: Record<string, string> = {
    CORE_SUPABASE_URL: 'https://attacker-project.supabase.co', // Host lạ!
    CORE_SUPABASE_ANON_KEY: 'core-anon',
    CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service',
    EXAM_SUPABASE_URL: 'https://szptvqkoiphrhlionfoh.supabase.co',
    EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service',
  };
  assertEquals(resolveRuntimeConfig((k) => env[k]), null, 'Phải fail-closed vì CORE host không được phép');
});

Deno.test('15. Production Two-Project: EXAM_SUPABASE_URL trỏ sang dự án lạ bên ngoài -> FAIL-CLOSED', () => {
  const env: Record<string, string> = {
    CORE_SUPABASE_URL: 'https://nddimmxpymipalpxlops.supabase.co',
    CORE_SUPABASE_ANON_KEY: 'core-anon',
    CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service',
    EXAM_SUPABASE_URL: 'https://attacker-project.supabase.co', // Host lạ!
    EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service',
  };
  assertEquals(resolveRuntimeConfig((k) => env[k]), null, 'Phải fail-closed vì EXAM host không được phép');
});

Deno.test('16. Production Two-Project: CORE và EXAM trỏ trùng cùng một dự án -> FAIL-CLOSED', () => {
  const env: Record<string, string> = {
    CORE_SUPABASE_URL: 'https://nddimmxpymipalpxlops.supabase.co',
    CORE_SUPABASE_ANON_KEY: 'core-anon',
    CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service',
    EXAM_SUPABASE_URL: 'https://nddimmxpymipalpxlops.supabase.co', // Trùng với CORE!
    EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service',
  };
  assertEquals(
    resolveRuntimeConfig((k) => env[k], {
      allowedCoreHostname: 'nddimmxpymipalpxlops.supabase.co',
      allowedExamHostname: 'nddimmxpymipalpxlops.supabase.co',
    }),
    null,
    'Phải fail-closed vì 2 host bị trùng nhau'
  );
});

Deno.test('17. Single-Project Mode: Hỗ trợ nhận diện tường minh qua EXAM_RUNTIME_MODE=staging', () => {
  const env: Record<string, string> = {
    EXAM_RUNTIME_MODE: 'staging',
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service-role-key',
  };
  const cfg = resolveRuntimeConfig((k) => env[k]);
  assertNotEquals(cfg, null);
  assertEquals(cfg?.mode, 'single-project');
});

Deno.test('18. Single-Project Mode: Bị từ chối nếu EXAM_RUNTIME_MODE=two-project hoặc giá trị không hợp lệ', () => {
  const envTwoProject: Record<string, string> = {
    EXAM_RUNTIME_MODE: 'two-project',
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service-role-key',
  };
  assertEquals(resolveRuntimeConfig((k) => envTwoProject[k]), null, 'Phải fail-closed khi EXAM_RUNTIME_MODE=two-project nhưng thiếu vars');

  const envInvalid: Record<string, string> = {
    EXAM_RUNTIME_MODE: 'invalid_mode',
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service-role-key',
  };
  assertEquals(resolveRuntimeConfig((k) => envInvalid[k]), null, 'Phải fail-closed khi EXAM_RUNTIME_MODE không hợp lệ');
});

Deno.test('19. Single-Project Mode: Thiếu mode (EXAM_RUNTIME_MODE undefined) -> FAIL-CLOSED theo mặc định', () => {
  const envNoMode: Record<string, string> = {
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service-role-key',
  };
  assertEquals(
    resolveRuntimeConfig((k) => envNoMode[k]),
    null,
    'Phải fail-closed khi thiếu EXAM_RUNTIME_MODE do requireExplicitStagingMode mặc định là true'
  );
});

Deno.test('20. Single-Project Mode: Kích hoạt khi tắt requireExplicitStagingMode thủ công', () => {
  const envNoMode: Record<string, string> = {
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service-role-key',
  };
  const cfg = resolveRuntimeConfig((k) => envNoMode[k], { requireExplicitStagingMode: false });
  assertNotEquals(cfg, null);
  assertEquals(cfg?.mode, 'single-project');
});

Deno.test('21. Môi trường mâu thuẫn: EXAM_RUNTIME_MODE=staging nhưng NODE_ENV=production -> FAIL-CLOSED', () => {
  const env: Record<string, string> = {
    EXAM_RUNTIME_MODE: 'staging',
    ENVIRONMENT: 'development',
    NODE_ENV: 'production', // Mâu thuẫn!
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service-role-key',
  };
  assertEquals(resolveRuntimeConfig((k) => env[k]), null, 'Phải fail-closed vì có NODE_ENV=production');
});

Deno.test('22. Môi trường mâu thuẫn: EXAM_RUNTIME_MODE=staging nhưng APP_ENV=production -> FAIL-CLOSED', () => {
  const env: Record<string, string> = {
    EXAM_RUNTIME_MODE: 'staging',
    APP_ENV: 'production', // Mâu thuẫn!
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service-role-key',
  };
  assertEquals(resolveRuntimeConfig((k) => env[k]), null, 'Phải fail-closed vì có APP_ENV=production');
});

Deno.test('23. Môi trường mâu thuẫn: EXAM_RUNTIME_MODE=staging nhưng DENO_ENV=production -> FAIL-CLOSED', () => {
  const env: Record<string, string> = {
    EXAM_RUNTIME_MODE: 'staging',
    DENO_ENV: 'production', // Mâu thuẫn!
    SUPABASE_URL: 'https://rcqgxmcqolxbrahhyxji.supabase.co',
    SUPABASE_ANON_KEY: 'staging-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'staging-service-role-key',
  };
  assertEquals(resolveRuntimeConfig((k) => env[k]), null, 'Phải fail-closed vì có DENO_ENV=production');
});

Deno.test('24. Chế độ Production hợp lệ: Có ENVIRONMENT=production và đủ 5 biến Two-Project -> PASS', () => {
  const env: Record<string, string> = {
    ENVIRONMENT: 'production',
    EXAM_RUNTIME_MODE: 'two-project',
    CORE_SUPABASE_URL: 'https://nddimmxpymipalpxlops.supabase.co',
    CORE_SUPABASE_ANON_KEY: 'core-anon-key',
    CORE_SUPABASE_SERVICE_ROLE_KEY: 'core-service-key',
    EXAM_SUPABASE_URL: 'https://szptvqkoiphrhlionfoh.supabase.co',
    EXAM_SUPABASE_SERVICE_ROLE_KEY: 'exam-service-key',
  };
  const cfg = resolveRuntimeConfig((k) => env[k]);
  assertNotEquals(cfg, null);
  assertEquals(cfg?.mode, 'two-project');
  assertEquals(cfg?.coreUrl, 'https://nddimmxpymipalpxlops.supabase.co');
  assertEquals(cfg?.examUrl, 'https://szptvqkoiphrhlionfoh.supabase.co');
});
