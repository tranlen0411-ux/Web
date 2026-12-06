// supabase/functions/wise-bee-assistant/index.ts
// Wise Bee Gemini V1 (Phase 1) — Supabase Edge Function Entrypoint
// Connects PostgreSQL RPC Quota Store + Real Gemini REST Adapter behind strict Fail-Closed gates.
// STATUS: LOCAL IMPLEMENTATION ONLY — DO NOT DEPLOY WITHOUT EXPLICIT APPROVAL.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import type {
  CallerAuthVerificationClient,
  ProfileRow,
  ServerProfileDirectory,
} from './auth.ts';
import { buildRuntimeConfigFromDbRow } from './contracts.ts';
import type { WiseBeeAssistantConfig } from './contracts.ts';
import { GeminiApiWiseBeeProvider } from './geminiProvider.ts';
import {
  evaluateCorsPolicy,
  handleWiseBeeAssistantRequest,
  parseAllowedOrigins,
} from './handler.ts';
import type { OperationalTelemetryLogEntry } from './handler.ts';
import { DeterministicMockWiseBeeProvider } from './mockProvider.ts';
import type { WiseBeeAiProvider } from './mockProvider.ts';
import {
  PostgresRpcWiseBeeQuotaStore,
} from './stateMachine.ts';
import type { WiseBeeRpcClient, WiseBeeRpcName } from './stateMachine.ts';

function readEnvFlag(name: string, defaultValue = false): boolean {
  try {
    if (typeof Deno !== 'undefined' && typeof Deno.env?.get === 'function') {
      const val = Deno.env.get(name);
      if (val && val.trim().toLowerCase() === 'true') {
        return true;
      }
    }
  } catch (_err) {
    // Fail-closed
  }
  return defaultValue;
}

function readEnvString(name: string): string {
  try {
    if (typeof Deno !== 'undefined' && typeof Deno.env?.get === 'function') {
      return (Deno.env.get(name) ?? '').trim();
    }
  } catch (_err) {
    // Fail-closed
  }
  return '';
}

function jsonFailClosedResponse(
  status: number,
  errorCode: string,
  message: string,
  corsHeaders: Record<string, string>
): Response {
  return new Response(
    JSON.stringify({
      ok: false,
      requestId: null,
      errorCode,
      message,
      retryable: false,
    }),
    {
      status,
      headers: {
        ...corsHeaders,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    }
  );
}

serve(async (req: Request): Promise<Response> => {
  // Strict Allowlist CORS (Fail-Closed: requires WISE_BEE_ALLOWED_ORIGINS or ALLOWED_ORIGINS)
  const rawAllowedOrigins =
    readEnvString('WISE_BEE_ALLOWED_ORIGINS') || readEnvString('ALLOWED_ORIGINS');
  const allowedOrigins = parseAllowedOrigins(rawAllowedOrigins);
  const corsDecision = evaluateCorsPolicy(req.headers.get('origin'), allowedOrigins, {
    isPreflight: req.method === 'OPTIONS',
    requireOriginHeader: true,
  });

  if (!corsDecision.allowed) {
    return jsonFailClosedResponse(
      403,
      'CORS_ORIGIN_FORBIDDEN',
      'Nguồn truy cập (Origin) không thuộc danh sách được phép (Fail-Closed).',
      corsDecision.headers
    );
  }

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsDecision.headers });
  }

  const supabaseUrl = readEnvString('SUPABASE_URL');
  const supabaseAnonKey = readEnvString('SUPABASE_ANON_KEY');
  const supabaseServiceKey = readEnvString('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceKey) {
    return jsonFailClosedResponse(
      500,
      'INTERNAL_ERROR',
      'Cấu hình máy chủ Supabase chưa sẵn sàng (Fail-Closed).',
      corsDecision.headers
    );
  }

  const envWiseBeeEnabled = readEnvFlag('WISE_BEE_ENABLED', false);
  const envPilotGateEnabled = readEnvFlag('WISE_BEE_PILOT_GATE_ENABLED', false);
  const providerMode = (readEnvString('WISE_BEE_PROVIDER_MODE') || 'mock').toLowerCase();
  const geminiApiKey = readEnvString('GEMINI_API_KEY');

  // Fail-Closed immediately if live Gemini mode is requested without a server-side API key
  if (providerMode === 'gemini' && !geminiApiKey) {
    return jsonFailClosedResponse(
      503,
      'FEATURE_DISABLED',
      'Thiếu khóa kết nối Gemini trên máy chủ Edge Function (Fail-Closed).',
      corsDecision.headers
    );
  }

  // Client 1: Verify Caller JWT using Anon Key (Never uses service_role to verify user token)
  const authClient: CallerAuthVerificationClient = {
    auth: {
      async getUser(jwt?: string) {
        const callerClient = createClient(supabaseUrl, supabaseAnonKey, {
          global: { headers: jwt ? { Authorization: `Bearer ${jwt}` } : {} },
          auth: { persistSession: false },
        });
        const { data, error } = await callerClient.auth.getUser();
        return {
          data: data ? { user: data.user } : null,
          error,
        };
      },
    },
  };

  // Client 2: Server-side isolated Service Role client for reading `public.profiles` and invoking Wise Bee RPCs
  const adminClient = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false },
  });

  const rpcClient: WiseBeeRpcClient = {
    async rpc(fnName: WiseBeeRpcName, args: Record<string, unknown>) {
      const { data, error } = await adminClient.rpc(fnName, args);
      return { data, error };
    },
  };

  // Load authoritative DB configuration before request evaluation (Fail-Closed on missing/error RPC)
  let runtimeConfig: WiseBeeAssistantConfig;
  try {
    const cfgRes = await rpcClient.rpc('rpc_wise_bee_get_runtime_config', {});
    if (
      cfgRes.error ||
      !cfgRes.data ||
      typeof cfgRes.data !== 'object' ||
      Array.isArray(cfgRes.data)
    ) {
      return jsonFailClosedResponse(
        503,
        'FEATURE_DISABLED',
        'Không thể xác minh cấu hình vận hành Ong Thông Thái từ cơ sở dữ liệu (Fail-Closed).',
        corsDecision.headers
      );
    }
    runtimeConfig = buildRuntimeConfigFromDbRow(
      cfgRes.data as Record<string, unknown>,
      envWiseBeeEnabled,
      envPilotGateEnabled
    );
  } catch (_cfgErr) {
    return jsonFailClosedResponse(
      503,
      'FEATURE_DISABLED',
      'Lỗi kết nối khi nạp cấu hình vận hành Ong Thông Thái (Fail-Closed).',
      corsDecision.headers
    );
  }

  const quotaStore = new PostgresRpcWiseBeeQuotaStore(rpcClient, runtimeConfig);
  const aiProvider: WiseBeeAiProvider =
    providerMode === 'gemini'
      ? new GeminiApiWiseBeeProvider({ apiKey: geminiApiKey })
      : new DeterministicMockWiseBeeProvider('normal');

  const profileDirectory: ServerProfileDirectory = {
    async getProfileById(userId: string) {
      const { data, error } = await adminClient
        .from('profiles')
        .select('id, role, is_disabled')
        .eq('id', userId)
        .maybeSingle();
      return {
        data: (data as ProfileRow | null) ?? null,
        error,
      };
    },
  };

  // Emit ONLY operational telemetry metadata (zero prompt/reply content)
  const telemetryLogger = (entry: OperationalTelemetryLogEntry) => {
    console.info(JSON.stringify(entry));
  };

  return handleWiseBeeAssistantRequest(req, {
    authClient,
    profileDirectory,
    quotaStore,
    aiProvider,
    allowedOrigins,
    requireOriginHeader: true,
    telemetryLogger,
  });
});
