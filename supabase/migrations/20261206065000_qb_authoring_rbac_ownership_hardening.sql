-- ============================================================================
-- Migration: 20261206065000_qb_authoring_rbac_ownership_hardening.sql
-- Module: Question Bank Dual-Head V1/V2 - Authoring & Answer Key RBAC Hardening
-- Purpose: Ngăn chặn lỗ hổng BOLA/IDOR (Broken Object Level Authorization):
--          Chặn giáo viên đọc chi tiết authoring và answer_key của câu hỏi
--          không thuộc quyền sở hữu (bao gồm item private của Admin/GV khác).
--          Chỉ Admin hoặc chính tác giả (author_id = p_caller_id) được phép.
--          Public template vẫn xem được qua rpc_qb_list_questions và
--          rpc_qb_get_student_question (không lộ answer_key hay bản nháp).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.rpc_qb_get_authoring_detail(
    p_caller_id uuid,
    p_actor_role text,
    p_item_id uuid,
    p_version_id uuid DEFAULT NULL::uuid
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
  v_target_version_id uuid;
BEGIN
  -- 1. Chốt chặn danh tính và vai trò hợp lệ (Fail-closed)
  IF p_caller_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'UNAUTHORIZED_CALLER',
      'message', 'Caller ID is required'
    );
  END IF;

  IF p_actor_role IS NULL OR p_actor_role NOT IN ('admin', 'teacher') THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'UNAUTHORIZED_ROLE',
      'message', 'Access denied'
    );
  END IF;

  IF p_item_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_INPUT',
      'message', 'Item ID is required'
    );
  END IF;

  -- 2. Đọc thông tin câu hỏi gốc
  SELECT * INTO v_item
  FROM public.question_bank_items
  WHERE id = p_item_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'ITEM_NOT_FOUND',
      'message', 'Question not found'
    );
  END IF;

  -- 3. BOLA/IDOR Ownership Guard (Null-safe): Chỉ Admin hoặc chính tác giả
  IF p_actor_role <> 'admin' AND (v_item.author_id IS NULL OR v_item.author_id <> p_caller_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'FORBIDDEN',
      'message', 'You can only view authoring details of your own questions'
    );
  END IF;

  -- 4. Đọc đúng phiên bản thuộc chính item (chống Cross-item version binding)
  v_target_version_id := COALESCE(p_version_id, v_item.current_version_id);

  IF v_target_version_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'VERSION_NOT_FOUND',
      'message', 'Question version not found'
    );
  END IF;

  SELECT * INTO v_version
  FROM public.question_bank_versions
  WHERE id = v_target_version_id
    AND question_bank_item_id = p_item_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'VERSION_NOT_FOUND',
      'message', 'Question version not found'
    );
  END IF;

  -- 5. Đọc đáp án bí mật trong app_private cho chính chủ / Admin
  SELECT * INTO v_key
  FROM app_private.question_bank_answer_keys
  WHERE version_id = v_version.id;

  RETURN jsonb_build_object(
    'success', true,
    'projection', 'AUTHORING_SAFE',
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
      'message', 'An internal database error occurred while fetching authoring detail'
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.rpc_qb_get_authoring_detail(uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_qb_get_authoring_detail(uuid, text, uuid, uuid) TO service_role;


CREATE OR REPLACE FUNCTION public.rpc_qb_get_answer_key_server_only(
    p_caller_id uuid,
    p_actor_role text,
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
  -- 1. Chốt chặn danh tính và vai trò hợp lệ (Fail-closed)
  IF p_caller_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'UNAUTHORIZED_CALLER',
      'message', 'Caller ID is required'
    );
  END IF;

  IF p_actor_role IS NULL OR p_actor_role NOT IN ('admin', 'teacher') THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'UNAUTHORIZED_ROLE',
      'message', 'Access denied'
    );
  END IF;

  IF p_item_id IS NULL OR p_version_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'INVALID_INPUT',
      'message', 'Item ID and Version ID are required'
    );
  END IF;

  -- 2. Kiểm tra tồn tại item và quyền sở hữu (Null-safe)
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

  IF p_actor_role <> 'admin' AND (v_item.author_id IS NULL OR v_item.author_id <> p_caller_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'FORBIDDEN',
      'message', 'You can only access answer keys of your own questions'
    );
  END IF;

  -- 3. Kiểm tra phiên bản thuộc đúng item
  SELECT * INTO v_version
  FROM public.question_bank_versions
  WHERE id = p_version_id
    AND question_bank_item_id = p_item_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'VERSION_NOT_FOUND',
      'message', 'Question version not found'
    );
  END IF;

  -- 4. Đọc đáp án bí mật
  SELECT * INTO v_key
  FROM app_private.question_bank_answer_keys
  WHERE version_id = v_version.id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'KEY_NOT_FOUND',
      'message', 'Answer key not found'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'correct_answers', v_key.correct_answers,
    'grading_config', v_key.grading_config
  );

EXCEPTION
  WHEN OTHERS THEN
    RETURN jsonb_build_object(
      'success', false,
      'error_code', 'DATABASE_ERROR',
      'message', 'An internal database error occurred while fetching answer key'
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.rpc_qb_get_answer_key_server_only(uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_qb_get_answer_key_server_only(uuid, text, uuid, uuid) TO service_role;
