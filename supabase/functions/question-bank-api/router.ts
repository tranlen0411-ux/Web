// supabase/functions/question-bank-api/router.ts
// Question Bank User-Facing BFF REST Router Dispatcher V1 (Pure Dispatch Module - Zero Side Effects)

import {
  corsHeaders,
  createErrorResponse,
  createSuccessResponse,
  mapCreateQuestionSuccess,
  mapCreateVersionSuccess,
  mapGetStudentQuestionSuccess,
  mapGetAuthoringDetailSuccess,
  mapListQuestionsSuccess,
  mapForkQuestionSuccess,
  mapUpdateMetadataSuccess,
  mapArchiveQuestionSuccess,
  mapRestoreQuestionSuccess,
  mapPublishQuestionSuccess,
  mapListVersionsSuccess,
  mapSafeDeleteQuestionSuccess,
  normalizeRpcError,
} from './errors.ts';
import {
  type AuthDependencies,
  type InjectedAuthDependencies,
  type RpcClient,
  type UserFacingQuestionBankRpc,
  verifyAuthAndDeriveContext,
} from './authMiddleware.ts';
import {
  isPlainObject,
  isValidUUID,
  validateCreateQuestionPayload,
  validateCreateVersionPayload,
  validateForkQuestionPayload,
  validateUpdateMetadataPayload,
  validateStudentQueryParams,
  validateAuthoringQueryParams,
  validateListFilters,
} from './validation.ts';
import { handleCreateCompetitionSession } from './competitionSession.ts';

export type { UserFacingQuestionBankRpc, InjectedAuthDependencies };

export type RouterDependencies =
  | { mode?: 'production' }
  | {
      mode: 'injected';
      authDeps: InjectedAuthDependencies;
      rpcClient: RpcClient;
    };

export async function handleQuestionBankRequest(
  req: Request,
  deps?: RouterDependencies
): Promise<Response> {
  // 1. CORS Preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const url = new URL(req.url);
    const pathname = url.pathname.replace(/\/+$/, ''); // Bỏ trailing slash
    const method = req.method.toUpperCase();

    // Phân giải dependency mode: All-or-Nothing
    let authDeps: AuthDependencies;
    let injectedRpcClient: RpcClient | undefined;

    if (deps?.mode === 'injected') {
      if (
        !deps.authDeps ||
        deps.authDeps.mode !== 'injected' ||
        !deps.authDeps.callerAuthClient ||
        !deps.authDeps.profileQueryClient ||
        !deps.rpcClient
      ) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Cấu hình router mock dependencies không đầy đủ.'
        );
      }
      authDeps = deps.authDeps;
      injectedRpcClient = deps.rpcClient;
    } else {
      authDeps = { mode: 'production' };
    }

    // 2. Xác thực và trích xuất Trusted Context
    const authResult = await verifyAuthAndDeriveContext(req, authDeps);
    if (!authResult.ok || !authResult.context) {
      return (
        authResult.response ||
        createErrorResponse(401, 'UNAUTHORIZED', 'Xác thực không thành công.')
      );
    }

    const { context } = authResult;
    const { callerId, actorRole } = context;

    // Chọn RPC client phù hợp
    const rpcClient: RpcClient | undefined =
      deps?.mode === 'injected' ? injectedRpcClient : authResult.adminClient;

    if (!rpcClient) {
      return createErrorResponse(
        500,
        'INTERNAL_ERROR',
        'Cấu hình RPC client không hợp lệ.'
      );
    }

    // ------------------------------------------------------------------------
    // ROUTE 1: POST /qb/questions -> rpc_qb_create_question
    // ------------------------------------------------------------------------
    if (method === 'POST' && pathname.endsWith('/qb/questions')) {
      if (actorRole !== 'admin' && actorRole !== 'teacher') {
        return createErrorResponse(
          403,
          'FORBIDDEN',
          'Chỉ giáo viên hoặc quản trị viên mới có quyền tạo câu hỏi.'
        );
      }

      let body: unknown;
      try {
        body = await req.json();
      } catch (_) {
        return createErrorResponse(400, 'INVALID_INPUT', 'JSON body không hợp lệ.');
      }

      const validation = validateCreateQuestionPayload(body);
      if (!validation.valid || !validation.sanitizedData) {
        return createErrorResponse(
          validation.errorCode === 'SCHOOL_CONTEXT_NOT_AVAILABLE' ? 409 : 400,
          validation.errorCode || 'INVALID_INPUT',
          validation.errorMessage || 'Dữ liệu câu hỏi không hợp lệ.'
        );
      }

      // Gọi RPC 1
      const { data: rpcRes, error: rpcError } = await rpcClient.rpc(
        'rpc_qb_create_question',
        {
          p_caller_id: callerId,
          p_actor_role: actorRole,
          p_payload: validation.sanitizedData,
        }
      );

      const rpcPayload = isPlainObject(rpcRes) ? rpcRes : null;
      if (rpcError || !rpcPayload || rpcPayload.success !== true) {
        const err = normalizeRpcError(rpcError, rpcPayload);
        return createErrorResponse(err.status, err.errorCode, err.message);
      }

      const mapped = mapCreateQuestionSuccess(rpcPayload);
      if (!mapped.ok) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Phản hồi máy chủ không hợp lệ.'
        );
      }

      return createSuccessResponse(mapped.data, 201);
    }

    // ------------------------------------------------------------------------
    // ROUTE 2: POST /qb/questions/:id/versions -> rpc_qb_create_version
    // ------------------------------------------------------------------------
    const versionMatch = pathname.match(/\/qb\/questions\/([^\/]+)\/versions$/);
    if (method === 'POST' && versionMatch) {
      const itemId = versionMatch[1];
      if (!isValidUUID(itemId)) {
        return createErrorResponse(
          400,
          'INVALID_INPUT',
          'ID câu hỏi không đúng định dạng UUID.'
        );
      }

      if (actorRole !== 'admin' && actorRole !== 'teacher') {
        return createErrorResponse(
          403,
          'FORBIDDEN',
          'Chỉ giáo viên hoặc quản trị viên mới có quyền tạo phiên bản.'
        );
      }

      let body: unknown;
      try {
        body = await req.json();
      } catch (_) {
        return createErrorResponse(400, 'INVALID_INPUT', 'JSON body không hợp lệ.');
      }

      const validation = validateCreateVersionPayload(body);
      if (!validation.valid || !validation.sanitizedData) {
        return createErrorResponse(
          400,
          validation.errorCode || 'INVALID_INPUT',
          validation.errorMessage || 'Dữ liệu phiên bản không hợp lệ.'
        );
      }

      // Gọi RPC 2
      const { data: rpcRes, error: rpcError } = await rpcClient.rpc(
        'rpc_qb_create_version',
        {
          p_caller_id: callerId,
          p_actor_role: actorRole,
          p_item_id: itemId,
          p_payload: validation.sanitizedData,
        }
      );

      const rpcPayload = isPlainObject(rpcRes) ? rpcRes : null;
      if (rpcError || !rpcPayload || rpcPayload.success !== true) {
        const err = normalizeRpcError(rpcError, rpcPayload);
        return createErrorResponse(err.status, err.errorCode, err.message);
      }

      const mapped = mapCreateVersionSuccess(rpcPayload);
      if (!mapped.ok) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Phản hồi máy chủ không hợp lệ.'
        );
      }

      return createSuccessResponse(mapped.data, 201);
    }

    // ------------------------------------------------------------------------
    // ROUTE 2B: GET /qb/questions/:id/versions -> rpc_qb_list_versions
    // ------------------------------------------------------------------------
    if (method === 'GET' && versionMatch) {
      const itemId = versionMatch[1];
      if (!isValidUUID(itemId)) {
        return createErrorResponse(
          400,
          'INVALID_INPUT',
          'ID câu hỏi không đúng định dạng UUID.'
        );
      }

      if (actorRole !== 'admin' && actorRole !== 'teacher') {
        return createErrorResponse(
          403,
          'FORBIDDEN',
          'Chỉ giáo viên và quản trị viên mới có quyền xem lịch sử phiên bản.'
        );
      }

      // Gọi RPC rpc_qb_list_versions
      const { data: rpcRes, error: rpcError } = await rpcClient.rpc(
        'rpc_qb_list_versions',
        {
          p_caller_id: callerId,
          p_actor_role: actorRole,
          p_item_id: itemId,
        }
      );

      const rpcPayload = isPlainObject(rpcRes) ? rpcRes : null;
      if (rpcError || !rpcPayload || rpcPayload.success !== true) {
        const err = normalizeRpcError(rpcError, rpcPayload);
        return createErrorResponse(err.status, err.errorCode, err.message);
      }

      const mapped = mapListVersionsSuccess(rpcPayload);
      if (!mapped.ok) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Phản hồi máy chủ không hợp lệ.'
        );
      }

      return createSuccessResponse(mapped.data, 200);
    }

    // ------------------------------------------------------------------------
    // ROUTE 3: GET /qb/student/questions/:id -> rpc_qb_get_student_question
    // ------------------------------------------------------------------------
    const studentMatch = pathname.match(/\/qb\/student\/questions\/([^\/]+)$/);
    if (method === 'GET' && studentMatch) {
      if (actorRole !== 'admin' && actorRole !== 'teacher') {
        return createErrorResponse(
          403,
          'FORBIDDEN',
          'Học sinh không có quyền truy cập trực tiếp vào Ngân hàng câu hỏi. Vui lòng truy cập thông qua bài tập hoặc đề kiểm tra được giao.'
        );
      }

      const itemId = studentMatch[1];
      if (!isValidUUID(itemId)) {
        return createErrorResponse(
          400,
          'INVALID_INPUT',
          'ID câu hỏi không đúng định dạng UUID.'
        );
      }

      const queryValidation = validateStudentQueryParams(url.searchParams);
      if (!queryValidation.valid || !queryValidation.sanitizedData) {
        return createErrorResponse(
          400,
          queryValidation.errorCode || 'INVALID_REQUEST_FIELD',
          queryValidation.errorMessage || 'Tham số query không hợp lệ.'
        );
      }

      // Gọi RPC 3
      const { data: rpcRes, error: rpcError } = await rpcClient.rpc(
        'rpc_qb_get_student_question',
        {
          p_caller_id: callerId,
          p_item_id: itemId,
          p_version_id: queryValidation.sanitizedData.versionId || null,
        }
      );

      const rpcPayload = isPlainObject(rpcRes) ? rpcRes : null;
      if (rpcError || !rpcPayload || rpcPayload.success !== true) {
        const err = normalizeRpcError(rpcError, rpcPayload);
        return createErrorResponse(err.status, err.errorCode, err.message);
      }

      const mapped = mapGetStudentQuestionSuccess(rpcPayload);
      if (!mapped.ok) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Phản hồi máy chủ không hợp lệ.'
        );
      }

      return createSuccessResponse(mapped.data, 200);
    }

    // ------------------------------------------------------------------------
    // ROUTE 4: GET /qb/authoring/questions/:id -> rpc_qb_get_authoring_detail
    // ------------------------------------------------------------------------
    const authoringMatch = pathname.match(/\/qb\/authoring\/questions\/([^\/]+)$/);
    if (method === 'GET' && authoringMatch) {
      if (actorRole !== 'admin' && actorRole !== 'teacher') {
        return createErrorResponse(
          403,
          'FORBIDDEN',
          'Học sinh không có quyền xem chi tiết soạn thảo câu hỏi.'
        );
      }

      const itemId = authoringMatch[1];
      if (!isValidUUID(itemId)) {
        return createErrorResponse(
          400,
          'INVALID_INPUT',
          'ID câu hỏi không đúng định dạng UUID.'
        );
      }

      const queryValidation = validateAuthoringQueryParams(url.searchParams);
      if (!queryValidation.valid || !queryValidation.sanitizedData) {
        return createErrorResponse(
          400,
          queryValidation.errorCode || 'INVALID_REQUEST_FIELD',
          queryValidation.errorMessage || 'Tham số query không hợp lệ.'
        );
      }

      // Gọi RPC 4
      const { data: rpcRes, error: rpcError } = await rpcClient.rpc(
        'rpc_qb_get_authoring_detail',
        {
          p_caller_id: callerId,
          p_actor_role: actorRole,
          p_item_id: itemId,
          p_version_id: queryValidation.sanitizedData.versionId || null,
        }
      );

      const rpcPayload = isPlainObject(rpcRes) ? rpcRes : null;
      if (rpcError || !rpcPayload || rpcPayload.success !== true) {
        const err = normalizeRpcError(rpcError, rpcPayload);
        return createErrorResponse(err.status, err.errorCode, err.message);
      }

      const mapped = mapGetAuthoringDetailSuccess(rpcPayload);
      if (!mapped.ok) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Phản hồi máy chủ không hợp lệ.'
        );
      }

      // Defense-in-Depth BOLA/IDOR Guard: Giáo viên chỉ được đọc chi tiết soạn thảo của chính mình
      if (actorRole !== 'admin') {
        const itemAuthorId = typeof mapped.data.item.author_id === 'string'
          ? mapped.data.item.author_id.trim()
          : '';
        if (!itemAuthorId || itemAuthorId !== callerId) {
          return createErrorResponse(
            403,
            'FORBIDDEN',
            'Bạn không có quyền xem chi tiết soạn thảo câu hỏi của người khác.'
          );
        }
      }

      return createSuccessResponse(mapped.data, 200);
    }

    // ------------------------------------------------------------------------
    // ROUTE 5: GET /qb/questions -> rpc_qb_list_questions
    // ------------------------------------------------------------------------
    if (method === 'GET' && pathname.endsWith('/qb/questions')) {
      if (actorRole !== 'admin' && actorRole !== 'teacher') {
        return createErrorResponse(
          403,
          'FORBIDDEN',
          'Chỉ giáo viên và quản trị viên mới có quyền duyệt danh sách ngân hàng câu hỏi.'
        );
      }

      const filterValidation = validateListFilters(url.searchParams);
      if (!filterValidation.valid || !filterValidation.sanitizedData) {
        return createErrorResponse(
          filterValidation.errorCode === 'SCHOOL_CONTEXT_NOT_AVAILABLE' ? 409 : 400,
          filterValidation.errorCode || 'INVALID_INPUT',
          filterValidation.errorMessage || 'Bộ lọc không hợp lệ.'
        );
      }

      // Gọi RPC 5
      const { data: rpcRes, error: rpcError } = await rpcClient.rpc(
        'rpc_qb_list_questions',
        {
          p_caller_id: callerId,
          p_actor_role: actorRole,
          p_filters: filterValidation.sanitizedData,
        }
      );

      const rpcPayload = isPlainObject(rpcRes) ? rpcRes : null;
      if (rpcError || !rpcPayload || rpcPayload.success !== true) {
        const err = normalizeRpcError(rpcError, rpcPayload);
        return createErrorResponse(err.status, err.errorCode, err.message);
      }

      const mapped = mapListQuestionsSuccess(rpcPayload);
      if (!mapped.ok) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Phản hồi máy chủ không hợp lệ.'
        );
      }

      return createSuccessResponse(mapped.data, 200);
    }

    // ------------------------------------------------------------------------
    // ROUTE 6: POST /qb/versions/:versionId/fork -> rpc_qb_fork_question
    // ------------------------------------------------------------------------
    const forkMatch = pathname.match(/\/qb\/versions\/([^\/]+)\/fork$/);
    if (method === 'POST' && forkMatch) {
      if (actorRole !== 'admin' && actorRole !== 'teacher') {
        return createErrorResponse(
          403,
          'FORBIDDEN',
          'Chỉ giáo viên và quản trị viên mới có quyền sao chép câu hỏi.'
        );
      }

      const sourceVersionId = forkMatch[1];
      if (!isValidUUID(sourceVersionId)) {
        return createErrorResponse(
          400,
          'INVALID_INPUT',
          'ID phiên bản nguồn (versionId) không đúng định dạng UUID.'
        );
      }

      let body: unknown = {};
      try {
        const text = await req.text();
        if (text && text.trim().length > 0) {
          body = JSON.parse(text);
        }
      } catch (_) {
        return createErrorResponse(400, 'INVALID_INPUT', 'JSON body không hợp lệ.');
      }

      const validation = validateForkQuestionPayload(body);
      if (!validation.valid || !validation.sanitizedData) {
        return createErrorResponse(
          validation.errorCode === 'SCHOOL_CONTEXT_NOT_AVAILABLE' ? 409 : 400,
          validation.errorCode || 'INVALID_INPUT',
          validation.errorMessage || 'Dữ liệu fork không hợp lệ.'
        );
      }

      // Gọi RPC 6 (Zero direct table read)
      const { data: rpcRes, error: rpcError } = await rpcClient.rpc(
        'rpc_qb_fork_question',
        {
          p_caller_id: callerId,
          p_actor_role: actorRole,
          p_source_version_id: sourceVersionId,
          p_overrides: validation.sanitizedData,
        }
      );

      const rpcPayload = isPlainObject(rpcRes) ? rpcRes : null;
      if (rpcError || !rpcPayload || rpcPayload.success !== true) {
        const err = normalizeRpcError(rpcError, rpcPayload);
        return createErrorResponse(err.status, err.errorCode, err.message);
      }

      const isStaging = authResult.backendConfig?.mode === 'single-project';
      const mapped = mapForkQuestionSuccess(rpcPayload, { isStaging });
      if (!mapped.ok) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Phản hồi máy chủ không hợp lệ.'
        );
      }

      return createSuccessResponse(mapped.data, 201);
    }

    // ------------------------------------------------------------------------
    // ROUTE 7: PATCH /qb/questions/:id/metadata -> rpc_qb_update_item_metadata
    // ------------------------------------------------------------------------
    const metaMatch = pathname.match(/\/qb\/questions\/([^\/]+)\/metadata$/);
    if (method === 'PATCH' && metaMatch) {
      if (actorRole !== 'admin' && actorRole !== 'teacher') {
        return createErrorResponse(
          403,
          'FORBIDDEN',
          'Chỉ giáo viên và quản trị viên mới có quyền cập nhật metadata.'
        );
      }

      const itemId = metaMatch[1];
      if (!isValidUUID(itemId)) {
        return createErrorResponse(
          400,
          'INVALID_INPUT',
          'ID câu hỏi không đúng định dạng UUID.'
        );
      }

      let body: unknown;
      try {
        body = await req.json();
      } catch (_) {
        return createErrorResponse(400, 'INVALID_INPUT', 'JSON body không hợp lệ.');
      }

      const validation = validateUpdateMetadataPayload(body);
      if (!validation.valid || !validation.sanitizedData) {
        return createErrorResponse(
          validation.errorCode === 'SCHOOL_CONTEXT_NOT_AVAILABLE' ? 409 : 400,
          validation.errorCode || 'INVALID_INPUT',
          validation.errorMessage || 'Dữ liệu metadata không hợp lệ.'
        );
      }

      let sanitizedPayload = validation.sanitizedData;
      const isStaging = authResult.backendConfig?.mode === 'single-project';
      if (isStaging) {
        if (sanitizedPayload.visibility === 'public_template') {
          sanitizedPayload = { ...sanitizedPayload, visibility: 'public' };
        } else if (sanitizedPayload.visibility === 'school_shared') {
          sanitizedPayload = { ...sanitizedPayload, visibility: 'school' };
        }
      }

      // Gọi RPC 7
      const { data: rpcRes, error: rpcError } = await rpcClient.rpc(
        'rpc_qb_update_item_metadata',
        {
          p_caller_id: callerId,
          p_actor_role: actorRole,
          p_item_id: itemId,
          p_payload: sanitizedPayload,
        }
      );

      const rpcPayload = isPlainObject(rpcRes) ? rpcRes : null;
      if (rpcError || !rpcPayload || rpcPayload.success !== true) {
        const err = normalizeRpcError(rpcError, rpcPayload);
        return createErrorResponse(err.status, err.errorCode, err.message);
      }

      const mapped = mapUpdateMetadataSuccess(rpcPayload);
      if (!mapped.ok) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Phản hồi máy chủ không hợp lệ.'
        );
      }

      return createSuccessResponse(mapped.data, 200);
    }

    // ------------------------------------------------------------------------
    // ROUTE 8: PATCH /qb/questions/:id/archive -> rpc_qb_update_item_metadata (status: 'archived')
    // ------------------------------------------------------------------------
    const archiveMatch = pathname.match(/\/qb\/questions\/([^\/]+)\/archive$/);
    if (method === 'PATCH' && archiveMatch) {
      if (actorRole !== 'admin' && actorRole !== 'teacher') {
        return createErrorResponse(
          403,
          'FORBIDDEN',
          'Chỉ giáo viên và quản trị viên mới có quyền ẩn câu hỏi.'
        );
      }

      const itemId = archiveMatch[1];
      if (!isValidUUID(itemId)) {
        return createErrorResponse(
          400,
          'INVALID_INPUT',
          'ID câu hỏi không đúng định dạng UUID.'
        );
      }

      // Gọi RPC với payload { status: 'archived' }
      const { data: rpcRes, error: rpcError } = await rpcClient.rpc(
        'rpc_qb_update_item_metadata',
        {
          p_caller_id: callerId,
          p_actor_role: actorRole,
          p_item_id: itemId,
          p_payload: { status: 'archived' },
        }
      );

      const rpcPayload = isPlainObject(rpcRes) ? rpcRes : null;
      if (rpcError || !rpcPayload || rpcPayload.success !== true) {
        const err = normalizeRpcError(rpcError, rpcPayload);
        return createErrorResponse(err.status, err.errorCode, err.message);
      }

      const mapped = mapArchiveQuestionSuccess(rpcPayload);
      if (!mapped.ok) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Phản hồi máy chủ không hợp lệ.'
        );
      }

      return createSuccessResponse(mapped.data, 200);
    }

    // ------------------------------------------------------------------------
    // ROUTE 9: PATCH /qb/questions/:id/restore -> rpc_qb_update_item_metadata (status: 'draft')
    // ------------------------------------------------------------------------
    const restoreMatch = pathname.match(/\/qb\/questions\/([^\/]+)\/restore$/);
    if (method === 'PATCH' && restoreMatch) {
      if (actorRole !== 'admin' && actorRole !== 'teacher') {
        return createErrorResponse(
          403,
          'FORBIDDEN',
          'Chỉ giáo viên và quản trị viên mới có quyền khôi phục câu hỏi.'
        );
      }

      const itemId = restoreMatch[1];
      if (!isValidUUID(itemId)) {
        return createErrorResponse(
          400,
          'INVALID_INPUT',
          'ID câu hỏi không đúng định dạng UUID.'
        );
      }

      // Gọi RPC với payload { status: 'draft' }
      const { data: rpcRes, error: rpcError } = await rpcClient.rpc(
        'rpc_qb_update_item_metadata',
        {
          p_caller_id: callerId,
          p_actor_role: actorRole,
          p_item_id: itemId,
          p_payload: { status: 'draft' },
        }
      );

      const rpcPayload = isPlainObject(rpcRes) ? rpcRes : null;
      if (rpcError || !rpcPayload || rpcPayload.success !== true) {
        const err = normalizeRpcError(rpcError, rpcPayload);
        return createErrorResponse(err.status, err.errorCode, err.message);
      }

      const mapped = mapRestoreQuestionSuccess(rpcPayload);
      if (!mapped.ok) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Phản hồi máy chủ không hợp lệ.'
        );
      }

      return createSuccessResponse(mapped.data, 200);
    }

    // ------------------------------------------------------------------------
    // ROUTE 10: PATCH /qb/questions/:id/publish -> rpc_qb_update_item_metadata (status: 'published')
    // ------------------------------------------------------------------------
    const publishMatch = pathname.match(/\/qb\/questions\/([^\/]+)\/publish$/);
    if (method === 'PATCH' && publishMatch) {
      if (actorRole !== 'admin' && actorRole !== 'teacher') {
        return createErrorResponse(
          403,
          'FORBIDDEN',
          'Chỉ giáo viên và quản trị viên mới có quyền xuất bản câu hỏi.'
        );
      }

      const itemId = publishMatch[1];
      if (!isValidUUID(itemId)) {
        return createErrorResponse(
          400,
          'INVALID_INPUT',
          'ID câu hỏi không đúng định dạng UUID.'
        );
      }

      // Yêu cầu bắt buộc Content-Type application/json và JSON body chứa expected_version_id
      if (!req.headers.get('content-type')?.includes('application/json')) {
        return createErrorResponse(
          400,
          'INVALID_INPUT',
          'Yêu cầu xuất bản bắt buộc gửi JSON payload chứa expected_version_id.'
        );
      }

      const isStaging = authResult.backendConfig?.mode === 'single-project';
      let requestedVisibility: string | undefined;
      let expectedVersionId: string;

      try {
        const body = await req.json();
        if (!isPlainObject(body)) {
          return createErrorResponse(400, 'INVALID_INPUT', 'JSON body phải là một object.');
        }

        // Bắt buộc expected_version_id (chống race condition xuất bản nhầm phiên bản)
        if (!body.expected_version_id || typeof body.expected_version_id !== 'string' || !isValidUUID(body.expected_version_id)) {
          return createErrorResponse(
            400,
            'INVALID_INPUT',
            'Tham số expected_version_id là bắt buộc và phải là UUID hợp lệ của phiên bản cần xuất bản.'
          );
        }
        expectedVersionId = body.expected_version_id.trim();

        if (typeof body.visibility === 'string') {
          const rawVis = body.visibility.trim();
          if (['private', 'school', 'school_shared', 'public', 'public_template'].includes(rawVis)) {
            requestedVisibility = rawVis;
          } else {
            return createErrorResponse(
              400,
              'INVALID_INPUT',
              'Giá trị visibility không hợp lệ. Chỉ chấp nhận private, school hoặc public_template.'
            );
          }
        }
      } catch (_) {
        return createErrorResponse(400, 'INVALID_INPUT', 'JSON body không hợp lệ.');
      }

      // Chuẩn hóa visibility gửi tới RPC tùy theo môi trường
      let rpcVisibility: string | undefined;
      if (requestedVisibility) {
        if (isStaging) {
          if (requestedVisibility === 'public_template') rpcVisibility = 'public';
          else if (requestedVisibility === 'school_shared') rpcVisibility = 'school';
          else rpcVisibility = requestedVisibility;
        } else {
          if (requestedVisibility === 'public') rpcVisibility = 'public_template';
          else if (requestedVisibility === 'school') rpcVisibility = 'school_shared';
          else rpcVisibility = requestedVisibility;
        }
      }

      const updatePayload: Record<string, unknown> = {
        status: 'published',
        expected_version_id: expectedVersionId,
        ...(rpcVisibility ? { visibility: rpcVisibility } : {}),
      };

      // Gọi RPC nguyên tử
      const { data: rpcRes, error: rpcError } = await rpcClient.rpc(
        'rpc_qb_update_item_metadata',
        {
          p_caller_id: callerId,
          p_actor_role: actorRole,
          p_item_id: itemId,
          p_payload: updatePayload,
        }
      );

      const rpcPayload = isPlainObject(rpcRes) ? rpcRes : null;
      if (rpcError || !rpcPayload || rpcPayload.success !== true) {
        const err = normalizeRpcError(rpcError, rpcPayload);
        return createErrorResponse(err.status, err.errorCode, err.message);
      }

      const mapped = mapPublishQuestionSuccess(rpcPayload);
      if (!mapped.ok) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Phản hồi máy chủ không hợp lệ.'
        );
      }

      // Chỉ sử dụng visibility thực tế do RPC trả về từ database, TUYỆT ĐỐI không dùng request payload làm giá trị dự phòng
      const actualDbVis = mapped.data.visibility;

      // Xác minh chặt chẽ: RPC bắt buộc phải xác nhận đúng phạm vi yêu cầu sau chuẩn hóa
      if (requestedVisibility) {
        const isMatched = (
          (requestedVisibility === 'private' && actualDbVis === 'private') ||
          ((requestedVisibility === 'school' || requestedVisibility === 'school_shared') && (actualDbVis === 'school' || actualDbVis === 'school_shared')) ||
          ((requestedVisibility === 'public' || requestedVisibility === 'public_template') && (actualDbVis === 'public' || actualDbVis === 'public_template'))
        );

        if (!actualDbVis || !isMatched) {
          return createErrorResponse(
            500,
            'VISIBILITY_PERSISTENCE_FAILED',
            'Không thể cập nhật phạm vi chia sẻ trên cơ sở dữ liệu.'
          );
        }
      }

      let normalizedVis = actualDbVis;
      if (actualDbVis === 'public') normalizedVis = 'public_template';
      if (actualDbVis === 'school') normalizedVis = 'school_shared';

      const responseData = {
        ...mapped.data,
        ...(normalizedVis ? { visibility: normalizedVis } : {}),
      };

      return createSuccessResponse(responseData, 200);
    }

    // ------------------------------------------------------------------------
    // ROUTE 11: DELETE /qb/questions/:id -> rpc_qb_safe_delete_or_archive_question
    // ------------------------------------------------------------------------
    const deleteMatch = pathname.match(/\/qb\/questions\/([^\/]+)$/);
    if (method === 'DELETE' && deleteMatch) {
      if (actorRole !== 'admin' && actorRole !== 'teacher') {
        return createErrorResponse(
          403,
          'FORBIDDEN',
          'Chỉ giáo viên và quản trị viên mới có quyền xóa câu hỏi.'
        );
      }

      const itemId = deleteMatch[1];
      if (!isValidUUID(itemId)) {
        return createErrorResponse(
          400,
          'INVALID_INPUT',
          'ID câu hỏi không đúng định dạng UUID.'
        );
      }

      // Gọi RPC rpc_qb_safe_delete_or_archive_question
      const { data: rpcRes, error: rpcError } = await rpcClient.rpc(
        'rpc_qb_safe_delete_or_archive_question',
        {
          p_caller_id: callerId,
          p_actor_role: actorRole,
          p_item_id: itemId,
        }
      );

      const rpcPayload = isPlainObject(rpcRes) ? rpcRes : null;
      if (rpcError || !rpcPayload || rpcPayload.success !== true) {
        const err = normalizeRpcError(rpcError, rpcPayload);
        return createErrorResponse(err.status, err.errorCode, err.message);
      }

      const mapped = mapSafeDeleteQuestionSuccess(rpcPayload);
      if (!mapped.ok) {
        return createErrorResponse(
          500,
          'INTERNAL_ERROR',
          'Phản hồi máy chủ không hợp lệ.'
        );
      }

      return createSuccessResponse(mapped.data, 200);
    }

    // ------------------------------------------------------------------------
    // ROUTE 12: POST /qb/competition/create-session -> Server-Side Public Template Hydration + Core Host RPC
    // ------------------------------------------------------------------------
    if (method === 'POST' && pathname.endsWith('/qb/competition/create-session')) {
      return await handleCreateCompetitionSession({
        req,
        actorRole,
        qbRpcClient: rpcClient,
        coreRpcClient: deps?.mode === 'injected' ? deps.authDeps.coreRpcClient : authResult.coreRpcClient,
      });
    }

    // 404 Route Not Found
    return createErrorResponse(404, 'NOT_FOUND', 'Đường dẫn API không tồn tại.');
  } catch (_) {
    return createErrorResponse(500, 'INTERNAL_ERROR', 'Đã xảy ra lỗi máy chủ nội bộ.');
  }
}
