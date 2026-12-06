// tests/question_bank_competition_public_template_patch.test.mjs
// ============================================================================
// PGlite End-to-End SQL, RBAC & RLS Regression Suite for:
//   - 20261206065000_qb_authoring_rbac_ownership_hardening.sql (V12 unchanged)
//   - 20261206115000_qb_competition_public_template_server_rpc.sql (new RPC)
//   - public.competition_host_create_session (Core SECURITY INVOKER + RLS)
// ============================================================================

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const RBAC_MIGRATION_SQL = fs.readFileSync(
  path.join(ROOT_DIR, 'supabase/migrations/20261206065000_qb_authoring_rbac_ownership_hardening.sql'),
  'utf8'
);
const COMP_TEMPLATE_RPC_SQL = fs.readFileSync(
  path.join(ROOT_DIR, 'supabase/migrations/20261206115000_qb_competition_public_template_server_rpc.sql'),
  'utf8'
);
const COMP_CREATE_SESSION_SQL = fs.readFileSync(
  path.join(ROOT_DIR, 'supabase/migrations/20261013000001_competition_v1_r18_reward_system.sql'),
  'utf8'
);

const ADMIN_ID = 'ff453349-2315-4440-bd6a-87a17c734bfe';
const TEACHER_B_ID = '0ad12fe7-5e26-42f3-a977-ea2cc76f0236';
const STUDENT_ID = '99999999-9999-4999-8999-999999999999';

function extractCreateSessionBlock(fullSql) {
  const start = fullSql.indexOf('CREATE OR REPLACE FUNCTION public.competition_host_create_session(');
  const endToken = 'GRANT EXECUTE ON FUNCTION public.competition_host_create_session(';
  const endStart = fullSql.indexOf(endToken, start);
  const endSemi = fullSql.indexOf(';', endStart);
  assert.ok(start !== -1 && endStart !== -1 && endSemi !== -1, 'Could not locate competition_host_create_session block');
  return fullSql.slice(start, endSemi + 1);
}

async function setupUnifiedTestDb() {
  const db = new PGlite();

  await db.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'postgres') THEN CREATE ROLE postgres; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
    END $$;

    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS app_private;

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS uuid
    LANGUAGE sql
    STABLE
    AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    CREATE TABLE public.profiles (
      id UUID PRIMARY KEY,
      role TEXT NOT NULL CHECK (role IN ('admin', 'teacher', 'student'))
    );

    CREATE TABLE public.question_bank_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      code TEXT NOT NULL DEFAULT ('QB-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))),
      author_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
      school_id UUID,
      subject TEXT NOT NULL DEFAULT 'Toán',
      grade_level INTEGER NOT NULL DEFAULT 1,
      question_type TEXT NOT NULL DEFAULT 'single_choice',
      difficulty TEXT NOT NULL DEFAULT 'easy',
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
      visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'school_shared', 'public_template', 'public', 'school')),
      tags TEXT[] DEFAULT '{}'::text[],
      current_version_id UUID,
      published_version_id UUID,
      version_count INTEGER DEFAULT 1,
      metadata JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE public.question_bank_versions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      question_bank_item_id UUID NOT NULL REFERENCES public.question_bank_items(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      prompt TEXT NOT NULL,
      prompt_media JSONB DEFAULT '[]'::jsonb,
      media_urls JSONB DEFAULT '[]'::jsonb,
      question_type TEXT NOT NULL DEFAULT 'single_choice',
      options JSONB DEFAULT '[]'::jsonb,
      solution_explanation TEXT,
      explanation TEXT,
      rubric JSONB DEFAULT '{}'::jsonb,
      metadata JSONB DEFAULT '{}'::jsonb,
      change_log TEXT,
      forked_from_version_id UUID,
      created_by UUID REFERENCES public.profiles(id),
      created_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE app_private.question_bank_answer_keys (
      version_id UUID PRIMARY KEY REFERENCES public.question_bank_versions(id) ON DELETE CASCADE,
      correct_answers JSONB NOT NULL,
      grading_config JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE public.competition_sessions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      host_id UUID NOT NULL REFERENCES public.profiles(id),
      room_code VARCHAR(10) NOT NULL,
      title VARCHAR(255) NOT NULL,
      description TEXT NULL,
      mode VARCHAR(20) NOT NULL DEFAULT 'individual',
      status VARCHAR(20) NOT NULL DEFAULT 'waiting',
      max_participants INT NOT NULL DEFAULT 100,
      current_question_index INT NOT NULL DEFAULT 0,
      current_question_id UUID NULL,
      question_deadline TIMESTAMPTZ NULL,
      paused_remaining_ms INT NULL,
      reward_enabled BOOLEAN NOT NULL DEFAULT false,
      reward_config JSONB NOT NULL DEFAULT '{}'::jsonb,
      reward_status VARCHAR(20) NOT NULL DEFAULT 'not_applicable',
      review_enabled BOOLEAN NOT NULL DEFAULT false,
      started_at TIMESTAMPTZ NULL,
      ended_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE public.competition_questions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      session_id UUID NOT NULL REFERENCES public.competition_sessions(id) ON DELETE RESTRICT,
      question_order INT NOT NULL,
      question_text TEXT NOT NULL,
      question_type VARCHAR(30) NOT NULL DEFAULT 'single_choice',
      options JSONB NOT NULL DEFAULT '[]'::jsonb,
      correct_answer JSONB NOT NULL,
      points NUMERIC(6, 2) NOT NULL DEFAULT 10.00,
      time_limit_seconds INT NOT NULL DEFAULT 30,
      explanation TEXT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT unique_competition_session_question_order UNIQUE (session_id, question_order)
    );

    CREATE TABLE public.competition_teams (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      session_id UUID NOT NULL REFERENCES public.competition_sessions(id) ON DELETE RESTRICT,
      team_name VARCHAR(100) NOT NULL,
      team_color VARCHAR(30) NULL,
      score INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    ALTER TABLE public.competition_sessions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.competition_questions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.competition_teams ENABLE ROW LEVEL SECURITY;

    CREATE POLICY sessions_host_all ON public.competition_sessions FOR ALL TO authenticated
      USING (host_id = auth.uid()) WITH CHECK (host_id = auth.uid());
    CREATE POLICY questions_host_all ON public.competition_questions FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.competition_sessions s WHERE s.id = session_id AND s.host_id = auth.uid()))
      WITH CHECK (EXISTS (SELECT 1 FROM public.competition_sessions s WHERE s.id = session_id AND s.host_id = auth.uid()));
    CREATE POLICY teams_host_all ON public.competition_teams FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.competition_sessions s WHERE s.id = session_id AND s.host_id = auth.uid()))
      WITH CHECK (EXISTS (SELECT 1 FROM public.competition_sessions s WHERE s.id = session_id AND s.host_id = auth.uid()));

    GRANT SELECT, INSERT, UPDATE, DELETE ON public.competition_sessions, public.competition_questions, public.competition_teams TO authenticated;
    GRANT SELECT ON public.profiles TO authenticated;
  `);

  await db.exec(RBAC_MIGRATION_SQL);
  await db.exec(COMP_TEMPLATE_RPC_SQL);
  await db.exec(extractCreateSessionBlock(COMP_CREATE_SESSION_SQL));

  await db.query(
    `INSERT INTO public.profiles (id, role) VALUES ($1, 'admin'), ($2, 'teacher'), ($3, 'student');`,
    [ADMIN_ID, TEACHER_B_ID, STUDENT_ID]
  );

  // Fixture 1: Admin published public_template with V1 published + V2 unpublished draft
  const pubItemId = '11111111-1111-4111-8111-111111111111';
  const pubV1Id = '11111111-1111-4111-8111-1111111111a1';
  const pubV2DraftId = '11111111-1111-4111-8111-1111111111a2';

  // Fixture 2: Admin private published item
  const privItemId = '22222222-2222-4222-8222-222222222222';
  const privV1Id = '22222222-2222-4222-8222-2222222222a1';

  // Fixture 3: Admin draft public_template (not published yet)
  const draftItemId = '33333333-3333-4333-8333-333333333333';
  const draftV1Id = '33333333-3333-4333-8333-3333333333a1';

  await db.query(
    `INSERT INTO public.question_bank_items (id, author_id, status, visibility, title, question_type, current_version_id, published_version_id, version_count)
     VALUES
       ($1, $7, 'published', 'public_template', 'Public B=5 Template', 'single_choice', $3, $2, 2),
       ($4, $7, 'published', 'private', 'Admin Secret Private', 'single_choice', $5, $5, 1),
       ($6, $7, 'draft', 'public_template', 'Unpublished Template', 'single_choice', $8, NULL, 1);`,
    [pubItemId, pubV1Id, pubV2DraftId, privItemId, privV1Id, draftItemId, ADMIN_ID, draftV1Id]
  );

  const opts = JSON.stringify([
    { id: 'opt_1', text: '4' },
    { id: 'opt_2', text: '5' },
    { id: 'opt_3', text: '6' },
    { id: 'opt_4', text: '7' },
  ]);

  await db.query(
    `INSERT INTO public.question_bank_versions (id, question_bank_item_id, version_number, prompt, question_type, options)
     VALUES
       ($1, $2, 1, '2 + 3 = ? (Published V1)', 'single_choice', $3::jsonb),
       ($4, $2, 2, '2 + 3 = ? (Secret Draft V2)', 'single_choice', $3::jsonb),
       ($5, $6, 1, 'Admin secret prompt', 'single_choice', $3::jsonb),
       ($7, $8, 1, 'Unpublished draft prompt', 'single_choice', $3::jsonb);`,
    [pubV1Id, pubItemId, opts, pubV2DraftId, privV1Id, privItemId, draftV1Id, draftItemId]
  );

  await db.query(
    `INSERT INTO app_private.question_bank_answer_keys (version_id, correct_answers)
     VALUES
       ($1, '{"correct_option_id":"opt_2"}'::jsonb),
       ($2, '{"correct_option_id":"opt_3"}'::jsonb),
       ($3, '{"correct_option_id":"opt_1"}'::jsonb),
       ($4, '{"correct_option_id":"opt_4"}'::jsonb);`,
    [pubV1Id, pubV2DraftId, privV1Id, draftV1Id]
  );

  return { db, pubItemId, pubV1Id, pubV2DraftId, privItemId, privV1Id, draftItemId, draftV1Id };
}

test('PGlite QB-COMP-V2: Server-only public_template RPC + RBAC V12 intact + Host authenticated RLS create_session', async () => {
  const { db, pubItemId, pubV1Id, pubV2DraftId, privItemId, privV1Id, draftItemId, draftV1Id } = await setupUnifiedTestDb();

  // 1. Verify SECURITY DEFINER & strict EXECUTE grants (ONLY service_role, NOT PUBLIC/anon/authenticated)
  const aclRes = await db.query(`
    SELECT
      p.prosecdef,
      has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec,
      has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
      has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc_exec
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'rpc_qb_get_public_template_for_competition_server';
  `);
  assert.strictEqual(aclRes.rows.length, 1);
  assert.strictEqual(aclRes.rows[0].prosecdef, true);
  assert.strictEqual(aclRes.rows[0].pub_exec, false);
  assert.strictEqual(aclRes.rows[0].anon_exec, false);
  assert.strictEqual(aclRes.rows[0].auth_exec, false);
  assert.strictEqual(aclRes.rows[0].svc_exec, true);

  // 2. Verify RBAC V12 authoring RPC still blocks Teacher B even on Admin's public_template!
  const authoringDenied = await db.query(
    `SELECT public.rpc_qb_get_authoring_detail($1::uuid, 'teacher', $2::uuid, $3::uuid) AS res;`,
    [TEACHER_B_ID, pubItemId, pubV1Id]
  );
  assert.strictEqual(authoringDenied.rows[0].res.success, false);
  assert.strictEqual(authoringDenied.rows[0].res.error_code, 'FORBIDDEN');

  // 3. New server RPC rejects private item, unpublished draft item, V2 draft version, and cross-item version
  const resPriv = await db.query(
    `SELECT public.rpc_qb_get_public_template_for_competition_server($1::uuid, $2::uuid) AS res;`,
    [privItemId, privV1Id]
  );
  assert.strictEqual(resPriv.rows[0].res.success, false);
  assert.strictEqual(resPriv.rows[0].res.error_code, 'FORBIDDEN');

  const resUnpub = await db.query(
    `SELECT public.rpc_qb_get_public_template_for_competition_server($1::uuid, $2::uuid) AS res;`,
    [draftItemId, draftV1Id]
  );
  assert.strictEqual(resUnpub.rows[0].res.success, false);
  assert.strictEqual(resUnpub.rows[0].res.error_code, 'FORBIDDEN');

  const resDraftV2 = await db.query(
    `SELECT public.rpc_qb_get_public_template_for_competition_server($1::uuid, $2::uuid) AS res;`,
    [pubItemId, pubV2DraftId]
  );
  assert.strictEqual(resDraftV2.rows[0].res.success, false);
  assert.strictEqual(resDraftV2.rows[0].res.error_code, 'FORBIDDEN_VERSION');

  const resCrossItem = await db.query(
    `SELECT public.rpc_qb_get_public_template_for_competition_server($1::uuid, $2::uuid) AS res;`,
    [pubItemId, privV1Id]
  );
  assert.strictEqual(resCrossItem.rows[0].res.success, false);
  assert.strictEqual(resCrossItem.rows[0].res.error_code, 'FORBIDDEN_VERSION');

  // 4. Valid published public_template V1 returns published prompt & opt_2 answer_key for server hydration
  const resValid = await db.query(
    `SELECT public.rpc_qb_get_public_template_for_competition_server($1::uuid, $2::uuid) AS res;`,
    [pubItemId, pubV1Id]
  );
  const tpl = resValid.rows[0].res;
  assert.strictEqual(tpl.success, true);
  assert.strictEqual(tpl.version.id, pubV1Id);
  assert.strictEqual(tpl.version.prompt, '2 + 3 = ? (Published V1)');
  assert.strictEqual(tpl.answer_key.correct_answers.correct_option_id, 'opt_2');

  // 5. Execute competition_host_create_session as authenticated Teacher B (SECURITY INVOKER + RLS, NO service_role bypass)
  const itemsBefore = await db.query(`SELECT count(*)::int AS c FROM public.question_bank_items;`);
  const hydratedQuestions = [
    {
      question_order: 1,
      question_text: tpl.version.prompt,
      question_type: 'single_choice',
      points: 15,
      time_limit_seconds: 35,
      options: tpl.version.options,
      correct_answer: { option_id: tpl.answer_key.correct_answers.correct_option_id },
    },
  ];

  await db.exec(`SET LOCAL ROLE authenticated;`);
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false);`, [TEACHER_B_ID]);

  const sessionRes = await db.query(
    `SELECT public.competition_host_create_session('Arena From Public Template', NULL, 'individual', 30, $1::jsonb, '[]'::jsonb, false, '{}'::jsonb, true) AS res;`,
    [JSON.stringify(hydratedQuestions)]
  );
  await db.exec(`RESET ROLE;`);

  assert.strictEqual(sessionRes.rows[0].res.success, true);
  const sessionId = sessionRes.rows[0].res.session_id;
  assert.ok(sessionId);

  // Verify snapshot stored in competition_questions with host_id = TEACHER_B_ID & correct opt_2
  const savedSession = await db.query(`SELECT host_id, status, review_enabled FROM public.competition_sessions WHERE id = $1;`, [sessionId]);
  assert.strictEqual(savedSession.rows[0].host_id, TEACHER_B_ID);
  assert.strictEqual(savedSession.rows[0].status, 'waiting');
  assert.strictEqual(savedSession.rows[0].review_enabled, true);

  const savedQ = await db.query(`SELECT question_text, options, correct_answer FROM public.competition_questions WHERE session_id = $1;`, [sessionId]);
  assert.strictEqual(savedQ.rows.length, 1);
  assert.strictEqual(savedQ.rows[0].question_text, '2 + 3 = ? (Published V1)');
  assert.deepStrictEqual(savedQ.rows[0].correct_answer, { option_id: 'opt_2' });

  // Verify ZERO clones created in Question Bank
  const itemsAfter = await db.query(`SELECT count(*)::int AS c FROM public.question_bank_items;`);
  assert.strictEqual(itemsAfter.rows[0].c, itemsBefore.rows[0].c);

  // 6. Verify atomicity: invalid second question rolls back whole session creation
  const sessionsBeforeFail = await db.query(`SELECT count(*)::int AS c FROM public.competition_sessions;`);
  const badMix = [
    hydratedQuestions[0],
    {
      question_order: 2,
      question_text: 'Malformed bad question',
      question_type: 'single_choice',
      options: [{ id: 'opt_1', text: 'A' }, { id: 'opt_2', text: 'B' }],
      correct_answer: { option_id: 'opt_non_existent' },
    },
  ];
  await db.exec(`SET LOCAL ROLE authenticated;`);
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false);`, [TEACHER_B_ID]);
  const failedSessionRes = await db.query(
    `SELECT public.competition_host_create_session('Should Rollback', NULL, 'individual', 30, $1::jsonb, '[]'::jsonb, false, '{}'::jsonb, false) AS res;`,
    [JSON.stringify(badMix)]
  );
  await db.exec(`RESET ROLE;`);
  assert.strictEqual(failedSessionRes.rows[0].res.success, false);
  const sessionsAfterFail = await db.query(`SELECT count(*)::int AS c FROM public.competition_sessions;`);
  assert.strictEqual(sessionsAfterFail.rows[0].c, sessionsBeforeFail.rows[0].c);

  await db.close();
});
