// supabase/functions/wise-bee-knowledge/index.ts
// Wise Bee Offline Knowledge Assistant V1 (Phase 4) — Supabase Edge Function Entrypoint
// * Pure Offline School Knowledge Service: ZERO external AI APIs, ZERO Gemini/OpenAI SDKs
// * Verifies caller JWT via ANON client (`getUser(jwt)`), NEVER trusts client role/userId
// * Invokes server-only `rpc_wbk_*` via isolated `service_role` client ONLY AFTER Auth passes
// * Phase 4 Student Hard Block: `allowStudentPilot: false` (Student activation remains locked)
// STATUS: LOCAL IMPLEMENTATION ONLY — DO NOT DEPLOY WITHOUT EXPLICIT APPROVAL.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  createWiseBeeKnowledgeHandler,
  evaluateCorsPolicy,
  parseAllowedOrigins,
} from './handler.ts';
import type {
  KnowledgeAuthVerificationClient,
  KnowledgeProfileDirectory,
  KnowledgeProfileRow,
  KnowledgeServerRpcClient,
  KnowledgeServerRpcName,
  KnowledgeTelemetryEntry,
} from './handler.ts';

function readEnvFlag(name: string, defaultValue = false): boolean {
  try {
    if (typeof Deno !== 'undefined' && typeof Deno.env?.get === 'function') {
      const val = Deno.env.get(name);
      if (val && val.trim().toLowerCase() === 'true') {
        return true;
      }
    }
  } catch {
    // Fail-closed
  }
  return defaultValue;
}

function readEnvString(name: string): string {
  try {
    if (typeof Deno !== 'undefined' && typeof Deno.env?.get === 'function') {
      return (Deno.env.get(name) ?? '').trim();
    }
  } catch {
    // Fail-closed
  }
  return '';
}

serve(async (req: Request): Promise<Response> => {
  const rawAllowedOrigins =
    readEnvString('WISE_BEE_ALLOWED_ORIGINS') || readEnvString('ALLOWED_ORIGINS');
  const allowedOrigins = parseAllowedOrigins(rawAllowedOrigins);

  const corsCheck = evaluateCorsPolicy(req.headers.get('origin'), allowedOrigins, {
    isPreflight: req.method === 'OPTIONS',
    requireOriginHeader: true,
  });

  if (!corsCheck.allowed) {
    return new Response(
      JSON.stringify({
        ok: false,
        errorCode: 'CORS_ORIGIN_FORBIDDEN',
        message: 'Nguồn truy cập không thuộc danh sách được phép (Fail-Closed).',
      }),
      {
        status: 403,
        headers: {
          ...corsCheck.headers,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      }
    );
  }

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsCheck.headers });
  }

  const supabaseUrl = readEnvString('SUPABASE_URL');
  const supabaseAnonKey = readEnvString('SUPABASE_ANON_KEY');
  const supabaseServiceKey = readEnvString('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceKey) {
    return new Response(
      JSON.stringify({
        ok: false,
        errorCode: 'INTERNAL_ERROR',
        message: 'Cấu hình máy chủ Supabase chưa sẵn sàng (Fail-Closed).',
      }),
      {
        status: 500,
        headers: {
          ...corsCheck.headers,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      }
    );
  }

  // Independent Offline Knowledge ENV gate (defaults strictly to FALSE)
  const envOfflineEnabled = readEnvFlag('WISE_BEE_OFFLINE_ENABLED', false);

  // Client 1: Verify caller JWT via ANON key (`getUser(jwt)` supports ES256 & HS256)
  const authClient: KnowledgeAuthVerificationClient = {
    auth: {
      async getUser(jwt?: string) {
        if (!jwt) {
          return { data: { user: null }, error: new Error('MISSING_JWT') };
        }
        const callerClient = createClient(supabaseUrl, supabaseAnonKey, {
          auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
          },
        });
        const { data, error } = await callerClient.auth.getUser(jwt);
        return {
          data: data ? { user: data.user } : null,
          error,
        };
      },
    },
  };

  // Client 2: Server-side isolated service_role client (invoked ONLY AFTER JWT verification)
  const adminClient = createClient(supabaseUrl, supabaseServiceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const profileDirectory: KnowledgeProfileDirectory = {
    async getProfileById(userId: string) {
      const { data, error } = await adminClient
        .from('profiles')
        .select('id, role, is_disabled, grade_level')
        .eq('id', userId)
        .maybeSingle();
      return {
        data: (data as KnowledgeProfileRow | null) ?? null,
        error,
      };
    },
  };

  const rpcClient: KnowledgeServerRpcClient = {
    async rpc(fnName: KnowledgeServerRpcName, args: Record<string, unknown>) {
      const { data, error } = await adminClient.rpc(fnName, args);
      return { data, error };
    },
  };

  // Non-PII operational telemetry ONLY (zero question, answer, JWT, or secret content)
  const telemetryLogger = (entry: KnowledgeTelemetryEntry) => {
    console.info(JSON.stringify(entry));
  };

  const handler = createWiseBeeKnowledgeHandler({
    allowedOrigins,
    authClient,
    profileDirectory,
    rpcClient,
    envOfflineEnabled,
    allowStudentPilot: false, // Phase 4 hard lock: Student access stays OFF
    telemetryLogger,
  });

  return handler(req);
});
