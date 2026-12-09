import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const STAGING_REF = 'rcqgxmcqolxbrahhyxji';
const PROD_REF = 'nddimmxpymipalpxlops';
const EXAM_QB_PROD_REF = 'szptvqkoiphrhlionfoh';
const ALLOWED_EXAM_QB_ENDPOINTS = new Set([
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
]);

/**
 * Strictly extract and validate project ref from Supabase URL:
 * - Protocol MUST be strictly 'https:'
 * - Zero userinfo, custom ports, paths, query, or hash
 * - Hostname MUST strictly match '<project-ref>.supabase.co'
 */
function getProjectRef(url) {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  // Reject quotes explicitly (strict validation - malformed input must be blocked, not auto-stripped)
  if (trimmed.includes('"') || trimmed.includes("'")) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '443') return null;
    if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
    if (parsed.search || parsed.hash) return null;
    const match = parsed.hostname.match(/^([a-z0-9]+)\.supabase\.co$/i);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/**
 * Build-time verification plugin:
 * Guarantees that Preview builds only accept Staging Supabase,
 * and Production builds only accept Production Supabase.
 * Strictly verifies both URL and ANON_KEY without logging secret values.
 * Any attempt to bundle Production Supabase outside verified Production environment is rejected.
 */
function supabaseBuildGuardPlugin() {
  return {
    name: 'supabase-build-guard',
    buildStart() {
      const vercelEnv = process.env.VERCEL_ENV || process.env.VITE_VERCEL_ENV;
      const supabaseUrl = process.env.VITE_SUPABASE_URL;
      const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY;
      const ref = getProjectRef(supabaseUrl);
      const isKeyValid = typeof supabaseAnonKey === 'string' &&
                         supabaseAnonKey.trim().length > 0 &&
                         !supabaseAnonKey.includes('"') &&
                         !supabaseAnonKey.includes("'");

      // On Vercel Preview builds:
      if (vercelEnv === 'preview') {
        if (!supabaseUrl || ref !== STAGING_REF) {
          throw new Error(
            `[SECURITY BUILD GUARD] Preview build rejected! ` +
            `Preview must strictly use Staging Supabase project (${STAGING_REF}). ` +
            `Detected ref: ${ref || 'MISSING'}.`
          );
        }
        if (!isKeyValid) {
          throw new Error(
            `[SECURITY BUILD GUARD] Preview build rejected! ` +
            `Preview must strictly have a valid non-empty VITE_SUPABASE_ANON_KEY.`
          );
        }
      }

      // On Vercel Production builds:
      if (vercelEnv === 'production') {
        if (!supabaseUrl || ref !== PROD_REF) {
          throw new Error(
            `[SECURITY BUILD GUARD] Production build rejected! ` +
            `Production must strictly use Production Supabase project (${PROD_REF}). ` +
            `Detected ref: ${ref || 'MISSING'}.`
          );
        }
        if (!isKeyValid) {
          throw new Error(
            `[SECURITY BUILD GUARD] Production build rejected! ` +
            `Production must strictly have a valid non-empty VITE_SUPABASE_ANON_KEY.`
          );
        }
      }

      // Reject any attempt to bundle Production ref outside official Vercel Production:
      if (ref === PROD_REF && vercelEnv !== 'production') {
        throw new Error(
          `[SECURITY BUILD GUARD] Production Supabase project (${PROD_REF}) cannot be bundled outside official Vercel Production environment!`
        );
      }

      // Exam Builder & Question Bank isolation build guard:
      const examQbUrl = process.env.VITE_EXAM_QB_SUPABASE_URL;
      const hasExamQbUrl = typeof examQbUrl === 'string' && examQbUrl.trim().length > 0;
      const examQbRef = hasExamQbUrl ? getProjectRef(examQbUrl) : null;

      if (hasExamQbUrl && !examQbRef) {
        throw new Error(
          `[SECURITY BUILD GUARD] Invalid or malformed VITE_EXAM_QB_SUPABASE_URL! Must strictly match https://<project-ref>.supabase.co with no quotes, path, or query.`
        );
      }

      if (examQbRef === EXAM_QB_PROD_REF && vercelEnv !== 'production') {
        throw new Error(
          `[SECURITY BUILD GUARD] Production Exam Builder project (${EXAM_QB_PROD_REF}) cannot be bundled outside official Vercel Production environment!`
        );
      }

      if (examQbRef === PROD_REF) {
        throw new Error(
          `[SECURITY BUILD GUARD] VITE_EXAM_QB_SUPABASE_URL cannot target Core Production project (${PROD_REF}).`
        );
      }

      if (vercelEnv === 'preview' && hasExamQbUrl && examQbRef !== STAGING_REF) {
        throw new Error(
          `[SECURITY BUILD GUARD] Preview VITE_EXAM_QB_SUPABASE_URL must strictly use Staging project (${STAGING_REF}). Detected ref: ${examQbRef}.`
        );
      }

      if (vercelEnv === 'production') {
        if (!hasExamQbUrl) {
          throw new Error(
            `[SECURITY BUILD GUARD] Production build rejected! ` +
            `Production requires explicit VITE_EXAM_QB_SUPABASE_URL targeting Production Exam Builder (${EXAM_QB_PROD_REF}).`
          );
        }
        if (examQbRef !== EXAM_QB_PROD_REF) {
          throw new Error(
            `[SECURITY BUILD GUARD] Production VITE_EXAM_QB_SUPABASE_URL must strictly use Production Exam Builder project (${EXAM_QB_PROD_REF}). Detected ref: ${examQbRef}.`
          );
        }
      }

      const rawVerifiedEndpoints = process.env.VITE_EXAM_QB_STAGING_VERIFIED_ENDPOINTS;
      if (typeof rawVerifiedEndpoints === 'string' && rawVerifiedEndpoints.trim().length > 0) {
        const invalidEndpoints = rawVerifiedEndpoints
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item && !ALLOWED_EXAM_QB_ENDPOINTS.has(item));
        if (invalidEndpoints.length > 0) {
          throw new Error(
            `[SECURITY BUILD GUARD] VITE_EXAM_QB_STAGING_VERIFIED_ENDPOINTS contains unsupported endpoint names: ${invalidEndpoints.join(', ')}.`
          );
        }
      }
    }
  };
}

export default defineConfig({
  plugins: [react(), supabaseBuildGuardPlugin()],
  define: {
    'import.meta.env.VITE_ENABLE_BULK_CREATE': JSON.stringify(process.env.VITE_ENABLE_BULK_CREATE || 'true'),
    'import.meta.env.VITE_VERCEL_ENV': JSON.stringify(process.env.VERCEL_ENV || process.env.VITE_VERCEL_ENV || ''),
    'import.meta.env.VITE_ENABLE_WISE_BEE_LIVE': JSON.stringify(
      process.env.VITE_ENABLE_WISE_BEE_LIVE === 'true' ? 'true' : 'false'
    ),
    'import.meta.env.VITE_ENABLE_WISE_BEE_MOCK': JSON.stringify(
      process.env.VITE_ENABLE_WISE_BEE_MOCK === 'true' ? 'true' : 'false'
    ),
  },
  server: {
    port: 3000,
    host: true
  }
});
