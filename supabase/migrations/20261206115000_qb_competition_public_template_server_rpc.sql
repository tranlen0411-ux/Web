-- ============================================================================
-- Migration: 20261206115000_qb_competition_public_template_server_rpc.sql
-- Module: Question Bank -> Competition Server-Side Public Template Resolution
-- Purpose: Cho phép BFF server (question-bank-api qua service_role) đọc duy nhất
--          phiên bản ĐÃ XUẤT BẢN (published_version_id) của câu hỏi
--          public_template để hydrate trực tiếp vào phòng Đấu trường phía server,
--          tuyệt đối không trả answer_key về trình duyệt client và giữ nguyên
--          100% chốt chặn RBAC V12 của rpc_qb_get_authoring_detail /
--          rpc_qb_get_answer_key_server_only.
-- Security:
--   - SECURITY DEFINER + pinned SET search_path TO 'pg_catalog', 'public', 'pg_temp'
--   - REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT EXECUTE TO service_role
--   - Chỉ chấp nhận status = 'published', visibility IN ('public_template', 'public'),
--     published_version_id IS NOT NULL, p_version_id = v_item.published_version_id,
--     và question_bank_item_id = p_item_id (chống cross-item / draft leak)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.rpc_qb_get_public_template_for_competition_server(
    p_item_id uuid,
    p_version_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_item public.question_bank_items%ROWTYPE;
  v_version public.question_bank_versions%ROWTYPE;
  v_key app_private.question_bank_answer_keys%ROWTYPE;
BEGIN
  IF p_item_id IS NULL OR p_version_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_INPUT',
      'message', 'Item ID and Version ID are required'
    );
  END IF;

  SELECT * INTO v_item
  FROM public.question_bank_items
  WHERE id = p_item_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'ITEM_NOT_FOUND',
      'message', 'Question item not found'
    );
  END IF;

  IF v_item.status <> 'published' OR v_item.published_version_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'FORBIDDEN',
      'message', 'Question is not published'
    );
  END IF;

  IF v_item.visibility IS NULL OR v_item.visibility NOT IN ('public_template', 'public') THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'FORBIDDEN',
      'message', 'Only published public_template questions can be imported'
    );
  END IF;

  IF p_version_id <> v_item.published_version_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'FORBIDDEN_VERSION',
      'message', 'Only official published version can be imported'
    );
  END IF;

  SELECT * INTO v_version
  FROM public.question_bank_versions
  WHERE id = p_version_id
    AND question_bank_item_id = p_item_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'VERSION_NOT_FOUND',
      'message', 'Published question version not found'
    );
  END IF;

  SELECT * INTO v_key
  FROM app_private.question_bank_answer_keys
  WHERE version_id = v_version.id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'MISSING_ANSWER_KEY',
      'message', 'Answer key not found for published question version'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'item', row_to_json(v_item),
    'version', row_to_json(v_version),
    'answer_key', jsonb_build_object(
      'correct_answers', v_key.correct_answers,
      'grading_config', v_key.grading_config
    )
  );

EXCEPTION
  WHEN OTHERS THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'DATABASE_ERROR',
      'message', 'An internal database error occurred while loading public template'
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.rpc_qb_get_public_template_for_competition_server(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_qb_get_public_template_for_competition_server(uuid, uuid) TO service_role;

-- ============================================================================
-- ROLLBACK PLAN (chỉ chạy nếu cần gỡ bỏ RPC server-side mới):
-- DROP FUNCTION IF EXISTS public.rpc_qb_get_public_template_for_competition_server(uuid, uuid);
-- ============================================================================
