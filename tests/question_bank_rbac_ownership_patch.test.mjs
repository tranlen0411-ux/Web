// tests/question_bank_rbac_ownership_patch.test.mjs
// ============================================================================
// QB-V2 — PGlite Regression Suite for Authoring & Answer-Key RBAC Patch
// Verifies SQL migration 20261206065000_qb_authoring_rbac_ownership_hardening.sql
// against PostgreSQL behavior, ACLs, SECURITY DEFINER, and V1/V2 flow safety.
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

const RBAC_MIGRATION_PATH = path.join(
  ROOT_DIR,
  'supabase/migrations/20261206065000_qb_authoring_rbac_ownership_hardening.sql'
);
const STUDENT_MIGRATION_PATH = path.join(
  ROOT_DIR,
  'supabase/migrations/20261121235500_qb_student_access_hardening.sql'
);

assert.ok(fs.existsSync(RBAC_MIGRATION_PATH), 'RBAC migration SQL must exist');
assert.ok(fs.existsSync(STUDENT_MIGRATION_PATH), 'Student hardening migration SQL must exist');

const rbacMigrationSql = fs.readFileSync(RBAC_MIGRATION_PATH, 'utf8');
const studentMigrationSql = fs.readFileSync(STUDENT_MIGRATION_PATH, 'utf8');

const ADMIN_ID = 'ff453349-2315-4440-bd6a-87a17c734bfe';
const TEACHER_B_ID = '0ad12fe7-5e26-42f3-a977-ea2cc76f0236';
const STUDENT_ID = '99999999-9999-4999-8999-999999999999';

async function setupDb() {
  const db = new PGlite();

  await db.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'postgres') THEN CREATE ROLE postgres; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
    END $$;

    CREATE SCHEMA IF NOT EXISTS app_private;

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
      rubric JSONB DEFAULT '{}'::jsonb,
      metadata JSONB DEFAULT '{}'::jsonb,
      change_log TEXT,
      created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ DEFAULT now(),
      forked_from_version_id UUID
    );

    CREATE TABLE app_private.question_bank_answer_keys (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      version_id UUID NOT NULL UNIQUE REFERENCES public.question_bank_versions(id) ON DELETE CASCADE,
      correct_answers JSONB NOT NULL,
      scoring_guide TEXT,
      grading_config JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    );

    INSERT INTO public.profiles (id, role) VALUES
      ('${ADMIN_ID}', 'admin'),
      ('${TEACHER_B_ID}', 'teacher'),
      ('${STUDENT_ID}', 'student');
  `);

  // Apply both migrations cleanly
  await db.exec(studentMigrationSql);
  await db.exec(rbacMigrationSql);

  return db;
}

async function seedQuestion(db, { itemId, v1Id, v2Id = null, authorId, status, visibility, title }) {
  await db.query(
    `INSERT INTO public.question_bank_items (id, author_id, title, status, visibility, version_count)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6)`,
    [itemId, authorId, title, status, visibility, v2Id ? 2 : 1]
  );

  await db.query(
    `INSERT INTO public.question_bank_versions (id, question_bank_item_id, version_number, prompt, options, created_by)
     VALUES ($1::uuid, $2::uuid, 1, $3, $4::jsonb, $5::uuid)`,
    [
      v1Id,
      itemId,
      `${title} V1 Published Prompt`,
      JSON.stringify([
        { id: 'opt_1', text: '4' },
        { id: 'opt_2', text: '5' },
      ]),
      authorId,
    ]
  );

  await db.query(
    `INSERT INTO app_private.question_bank_answer_keys (version_id, correct_answers, grading_config)
     VALUES ($1::uuid, $2::jsonb, '{}'::jsonb)`,
    [v1Id, JSON.stringify({ correct_option_id: 'opt_2' })]
  );

  let curId = v1Id;
  if (v2Id) {
    await db.query(
      `INSERT INTO public.question_bank_versions (id, question_bank_item_id, version_number, prompt, options, created_by)
       VALUES ($1::uuid, $2::uuid, 2, $3, $4::jsonb, $5::uuid)`,
      [
        v2Id,
        itemId,
        `${title} V2 Draft Secret Prompt`,
        JSON.stringify([
          { id: 'opt_1', text: '4' },
          { id: 'opt_2', text: '5' },
        ]),
        authorId,
      ]
    );
    await db.query(
      `INSERT INTO app_private.question_bank_answer_keys (version_id, correct_answers, grading_config)
       VALUES ($1::uuid, $2::jsonb, '{}'::jsonb)`,
      [v2Id, JSON.stringify({ correct_option_id: 'opt_1' })]
    );
    curId = v2Id;
  }

  await db.query(
    `UPDATE public.question_bank_items
     SET current_version_id = $1::uuid,
         published_version_id = $2::uuid
     WHERE id = $3::uuid`,
    [curId, status === 'published' ? v1Id : null, itemId]
  );
}

test('QB-RBAC-SQL — Hardened RPCs enforce strict ownership while preserving public_template and security invariants', async () => {
  const db = await setupDb();

  const ADMIN_PRIVATE_ITEM = '2762d1a0-a1b4-461a-8f67-1b739e65f832';
  const ADMIN_PRIVATE_V1 = 'fb128236-7ea3-46e7-9d95-f3b3656c83b1';

  const TEACHER_OWN_ITEM = '58748443-c8a4-47b6-a1f4-5f5bd8569f0b';
  const TEACHER_OWN_V1 = 'e5b494bf-9269-4a4d-85f9-e60408874af9';

  const PUBLIC_TMPL_ITEM = '33333333-3333-4333-8333-333333333333';
  const PUBLIC_TMPL_V1 = '44444444-4444-4444-8444-444444444444';
  const PUBLIC_TMPL_V2_DRAFT = '55555555-5555-4555-8555-555555555555';

  await seedQuestion(db, {
    itemId: ADMIN_PRIVATE_ITEM,
    v1Id: ADMIN_PRIVATE_V1,
    authorId: ADMIN_ID,
    status: 'published',
    visibility: 'private',
    title: 'Admin Private Item',
  });

  await seedQuestion(db, {
    itemId: TEACHER_OWN_ITEM,
    v1Id: TEACHER_OWN_V1,
    authorId: TEACHER_B_ID,
    status: 'draft',
    visibility: 'private',
    title: 'Teacher B Own Draft',
  });

  await seedQuestion(db, {
    itemId: PUBLIC_TMPL_ITEM,
    v1Id: PUBLIC_TMPL_V1,
    v2Id: PUBLIC_TMPL_V2_DRAFT,
    authorId: ADMIN_ID,
    status: 'published',
    visibility: 'public',
    title: 'Public Template Item',
  });

  // 1. Teacher B -> Admin private item authoring -> FORBIDDEN & zero leakage
  const res1 = await db.query(
    `SELECT public.rpc_qb_get_authoring_detail($1::uuid, 'teacher', $2::uuid) AS r`,
    [TEACHER_B_ID, ADMIN_PRIVATE_ITEM]
  );
  const r1 = res1.rows[0].r;
  assert.equal(r1.success, false);
  assert.equal(r1.error_code, 'FORBIDDEN');
  assert.equal('item' in r1, false);
  assert.equal('version' in r1, false);
  assert.equal('answer_key' in r1, false);

  // 2. Teacher B -> own item -> 200 success with answer_key
  const res2 = await db.query(
    `SELECT public.rpc_qb_get_authoring_detail($1::uuid, 'teacher', $2::uuid) AS r`,
    [TEACHER_B_ID, TEACHER_OWN_ITEM]
  );
  const r2 = res2.rows[0].r;
  assert.equal(r2.success, true);
  assert.equal(r2.projection, 'AUTHORING_SAFE');
  assert.equal(r2.item.id, TEACHER_OWN_ITEM);
  assert.equal(r2.answer_key.correct_answers.correct_option_id, 'opt_2');

  // 3. Admin -> managed item (including Teacher B's item) -> 200 success
  const res3 = await db.query(
    `SELECT public.rpc_qb_get_authoring_detail($1::uuid, 'admin', $2::uuid) AS r`,
    [ADMIN_ID, TEACHER_OWN_ITEM]
  );
  assert.equal(res3.rows[0].r.success, true);

  const res3b = await db.query(
    `SELECT public.rpc_qb_get_authoring_detail($1::uuid, 'admin', $2::uuid) AS r`,
    [ADMIN_ID, ADMIN_PRIVATE_ITEM]
  );
  assert.equal(res3b.rows[0].r.success, true);

  // 4. Student -> authoring & answer key -> UNAUTHORIZED_ROLE
  const res4a = await db.query(
    `SELECT public.rpc_qb_get_authoring_detail($1::uuid, 'student', $2::uuid) AS r`,
    [STUDENT_ID, ADMIN_PRIVATE_ITEM]
  );
  assert.equal(res4a.rows[0].r.success, false);
  assert.equal(res4a.rows[0].r.error_code, 'UNAUTHORIZED_ROLE');

  const res4b = await db.query(
    `SELECT public.rpc_qb_get_answer_key_server_only($1::uuid, 'student', $2::uuid, $3::uuid) AS r`,
    [STUDENT_ID, ADMIN_PRIVATE_ITEM, ADMIN_PRIVATE_V1]
  );
  assert.equal(res4b.rows[0].r.success, false);
  assert.equal(res4b.rows[0].r.error_code, 'UNAUTHORIZED_ROLE');

  // 5. Public template: Teacher B cannot read authoring/draft/answer_key,
  //    but CAN view published version safely via rpc_qb_get_student_question
  const res5a = await db.query(
    `SELECT public.rpc_qb_get_authoring_detail($1::uuid, 'teacher', $2::uuid) AS r`,
    [TEACHER_B_ID, PUBLIC_TMPL_ITEM]
  );
  assert.equal(res5a.rows[0].r.success, false);
  assert.equal(res5a.rows[0].r.error_code, 'FORBIDDEN');

  const res5b = await db.query(
    `SELECT public.rpc_qb_get_student_question($1::uuid, $2::uuid, NULL) AS r`,
    [TEACHER_B_ID, PUBLIC_TMPL_ITEM]
  );
  const r5b = res5b.rows[0].r;
  assert.equal(r5b.success, true);
  assert.equal(r5b.version_id, PUBLIC_TMPL_V1); // Strictly published V1, NOT V2 draft
  assert.equal(r5b.prompt, 'Public Template Item V1 Published Prompt');
  assert.equal('answer_key' in r5b, false);
  assert.equal('correct_answers' in r5b, false);

  // Teacher B requesting unpublished V2 draft of public_template via student RPC -> FORBIDDEN_VERSION
  const res5c = await db.query(
    `SELECT public.rpc_qb_get_student_question($1::uuid, $2::uuid, $3::uuid) AS r`,
    [TEACHER_B_ID, PUBLIC_TMPL_ITEM, PUBLIC_TMPL_V2_DRAFT]
  );
  assert.equal(res5c.rows[0].r.success, false);
  assert.equal(res5c.rows[0].r.error_code, 'FORBIDDEN_VERSION');

  // 6. Answer-key RPC: Teacher B blocked from Admin item (private & public), allowed on own item
  const res6a = await db.query(
    `SELECT public.rpc_qb_get_answer_key_server_only($1::uuid, 'teacher', $2::uuid, $3::uuid) AS r`,
    [TEACHER_B_ID, ADMIN_PRIVATE_ITEM, ADMIN_PRIVATE_V1]
  );
  assert.equal(res6a.rows[0].r.success, false);
  assert.equal(res6a.rows[0].r.error_code, 'FORBIDDEN');

  const res6b = await db.query(
    `SELECT public.rpc_qb_get_answer_key_server_only($1::uuid, 'teacher', $2::uuid, $3::uuid) AS r`,
    [TEACHER_B_ID, TEACHER_OWN_ITEM, TEACHER_OWN_V1]
  );
  assert.equal(res6b.rows[0].r.success, true);
  assert.equal(res6b.rows[0].r.correct_answers.correct_option_id, 'opt_2');

  const res6c = await db.query(
    `SELECT public.rpc_qb_get_answer_key_server_only($1::uuid, 'admin', $2::uuid, $3::uuid) AS r`,
    [ADMIN_ID, TEACHER_OWN_ITEM, TEACHER_OWN_V1]
  );
  assert.equal(res6c.rows[0].r.success, true);

  // 7. Verify SECURITY DEFINER, search_path, and Least-Privilege ACLs
  const metaRes = await db.query(`
    SELECT
      p.proname,
      p.prosecdef,
      array_to_string(p.proconfig, ',') AS config_str,
      has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
      has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc_exec
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('rpc_qb_get_authoring_detail', 'rpc_qb_get_answer_key_server_only')
    ORDER BY p.proname
  `);
  assert.equal(metaRes.rows.length, 2);
  for (const row of metaRes.rows) {
    assert.equal(row.prosecdef, true, `${row.proname} must be SECURITY DEFINER`);
    assert.ok(row.config_str.includes('search_path=pg_catalog, public, pg_temp'), `${row.proname} search_path mismatch: ${row.config_str}`);
    assert.equal(row.anon_exec, false, `${row.proname} must revoke anon`);
    assert.equal(row.auth_exec, false, `${row.proname} must revoke authenticated`);
    assert.equal(row.svc_exec, true, `${row.proname} must grant service_role`);
  }
});
