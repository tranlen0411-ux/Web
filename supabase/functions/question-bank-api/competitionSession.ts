// supabase/functions/question-bank-api/competitionSession.ts
// Server-Side Competition Public Template Hydration & Session Creation Handler
// Zero answer_key leakage to browser client; enforces published public_template RBAC
// and executes Core competition_host_create_session strictly under Host caller JWT.

import {
  type CoreRpcClient,
  type RpcClient,
} from './authMiddleware.ts';
import {
  createErrorResponse,
  createSuccessResponse,
  normalizeRpcError,
} from './errors.ts';
import {
  checkForbiddenSecurityFields,
  isPlainObject,
  isValidUUID,
  validateAllowlist,
} from './validation.ts';

const MAX_COMPETITION_QUESTIONS = 20;

const EXTRA_COMPETITION_FORBIDDEN_FIELDS = new Set([
  'host_id',
  'p_host_id',
  'coreurl',
  'coreanonkey',
  'coreservicekey',
  'core_url',
  'core_service_key',
  'qburl',
  'qbservicekey',
  'qb_url',
  'qb_service_key',
  'endpoint',
  'supabase_url',
]);

const CREATE_SESSION_ALLOWED_KEYS = new Set([
  'title',
  'description',
  'mode',
  'max_participants',
  'teams',
  'reward_enabled',
  'reward_config',
  'review_enabled',
  'questions',
]);

const BANK_TEMPLATE_ALLOWED_KEYS = new Set([
  'source_type',
  'question_order',
  'item_id',
  'version_id',
  'points',
  'time_limit_seconds',
]);

const INLINE_QUESTION_ALLOWED_KEYS = new Set([
  'source_type',
  'question_order',
  'question_text',
  'question_type',
  'options',
  'correct_answer',
  'points',
  'time_limit_seconds',
  'explanation',
]);

type CanonicalCompetitionQuestion = {
  question_order: number;
  question_text: string;
  question_type: 'single_choice' | 'multiple_choice' | 'true_false' | 'short_answer' | 'matching';
  points: number;
  time_limit_seconds: number;
  options: Array<Record<string, unknown>>;
  correct_answer: Record<string, unknown>;
  explanation?: string;
};

type ValidatedPublicTemplateRef = {
  source_type: 'public_template';
  question_order: number;
  item_id: string;
  version_id: string;
  points: number;
  time_limit_seconds: number;
};

type ValidatedInlineQuestion = CanonicalCompetitionQuestion & {
  source_type: 'inline';
};

type ValidatedQuestionEntry = ValidatedPublicTemplateRef | ValidatedInlineQuestion;

interface ValidatedSessionPayload {
  title: string;
  description: string | null;
  mode: 'individual' | 'team';
  max_participants: number;
  teams: Array<Record<string, unknown>>;
  reward_enabled: boolean;
  reward_config: Record<string, unknown>;
  review_enabled: boolean;
  questions: ValidatedQuestionEntry[];
}

function hasForbiddenCompetitionField(obj: Record<string, unknown>): string | null {
  const baseCheck = checkForbiddenSecurityFields(obj);
  if (baseCheck.hasForbidden && baseCheck.fieldName) {
    return baseCheck.fieldName;
  }
  for (const key of Object.keys(obj)) {
    if (EXTRA_COMPETITION_FORBIDDEN_FIELDS.has(key.toLowerCase().trim())) {
      return key;
    }
  }
  return null;
}

function parsePointsAndTime(q: Record<string, unknown>, orderLabel: string): {
  ok: true;
  points: number;
  time_limit_seconds: number;
} | { ok: false; message: string } {
  const rawPoints = q.points === undefined ? 10 : Number(q.points);
  if (!Number.isFinite(rawPoints) || rawPoints < 0) {
    return { ok: false, message: `Điểm số của câu hỏi #${orderLabel} không hợp lệ.` };
  }
  const rawTime = q.time_limit_seconds === undefined ? 30 : Number(q.time_limit_seconds);
  if (!Number.isInteger(rawTime) || rawTime < 5 || rawTime > 600) {
    return { ok: false, message: `Thời gian câu hỏi #${orderLabel} phải từ 5 đến 600 giây.` };
  }
  return {
    ok: true,
    points: Math.round(rawPoints * 100) / 100,
    time_limit_seconds: rawTime,
  };
}

function validateSessionBody(body: unknown):
  | { ok: true; data: ValidatedSessionPayload }
  | { ok: false; errorCode: 'INVALID_INPUT' | 'INVALID_REQUEST_FIELD'; message: string } {
  if (!isPlainObject(body)) {
    return { ok: false, errorCode: 'INVALID_INPUT', message: 'Payload tạo phòng phải là JSON object.' };
  }

  const forbiddenTop = hasForbiddenCompetitionField(body);
  if (forbiddenTop) {
    return { ok: false, errorCode: 'INVALID_REQUEST_FIELD', message: `Trường dữ liệu bị cấm: ${forbiddenTop}` };
  }

  const topAllow = validateAllowlist(body, CREATE_SESSION_ALLOWED_KEYS);
  if (!topAllow.valid) {
    return {
      ok: false,
      errorCode: 'INVALID_REQUEST_FIELD',
      message: `Trường không nằm trong danh sách cho phép: ${topAllow.unexpectedField}`,
    };
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 255) {
    return { ok: false, errorCode: 'INVALID_INPUT', message: 'Tiêu đề phòng thi không hợp lệ (1-255 ký tự).' };
  }

  const description = typeof body.description === 'string' && body.description.trim()
    ? body.description.trim()
    : null;

  const modeRaw = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : 'individual';
  if (modeRaw !== 'individual' && modeRaw !== 'team') {
    return { ok: false, errorCode: 'INVALID_INPUT', message: 'Chế độ phòng thi chỉ chấp nhận individual hoặc team.' };
  }

  const maxParticipants = body.max_participants === undefined ? 100 : Number(body.max_participants);
  if (!Number.isInteger(maxParticipants) || maxParticipants < 1 || maxParticipants > 1000) {
    return { ok: false, errorCode: 'INVALID_INPUT', message: 'Số lượng người tham gia tối đa phải từ 1 đến 1000.' };
  }

  const teams = Array.isArray(body.teams) ? body.teams.filter(isPlainObject) : [];
  if (body.teams !== undefined && (!Array.isArray(body.teams) || teams.length !== body.teams.length)) {
    return { ok: false, errorCode: 'INVALID_INPUT', message: 'Danh sách đội thi không hợp lệ.' };
  }

  const rewardEnabled = Boolean(body.reward_enabled);
  if (body.reward_config !== undefined && !isPlainObject(body.reward_config)) {
    return { ok: false, errorCode: 'INVALID_INPUT', message: 'reward_config không hợp lệ.' };
  }
  const rewardConfig = isPlainObject(body.reward_config) ? body.reward_config : {};
  const reviewEnabled = Boolean(body.review_enabled);

  if (!Array.isArray(body.questions) || body.questions.length === 0 || body.questions.length > MAX_COMPETITION_QUESTIONS) {
    return {
      ok: false,
      errorCode: 'INVALID_INPUT',
      message: `Phòng thi phải có từ 1 đến ${MAX_COMPETITION_QUESTIONS} câu hỏi.`,
    };
  }

  const seenOrders = new Set<number>();
  const validatedQuestions: ValidatedQuestionEntry[] = [];

  for (let i = 0; i < body.questions.length; i += 1) {
    const rawQ = body.questions[i];
    if (!isPlainObject(rawQ)) {
      return { ok: false, errorCode: 'INVALID_INPUT', message: `Câu hỏi thứ ${i + 1} phải là object hợp lệ.` };
    }

    const forbiddenQ = hasForbiddenCompetitionField(rawQ);
    if (forbiddenQ) {
      return { ok: false, errorCode: 'INVALID_REQUEST_FIELD', message: `Trường dữ liệu bị cấm trong câu hỏi: ${forbiddenQ}` };
    }

    const orderNum = Number(rawQ.question_order);
    if (!Number.isInteger(orderNum) || orderNum < 1 || orderNum > body.questions.length || seenOrders.has(orderNum)) {
      return { ok: false, errorCode: 'INVALID_INPUT', message: 'Thứ tự question_order phải liên tục từ 1..N và không trùng lặp.' };
    }
    seenOrders.add(orderNum);

    const pt = parsePointsAndTime(rawQ, String(orderNum));
    if (!pt.ok) {
      return { ok: false, errorCode: 'INVALID_INPUT', message: pt.message };
    }

    if (rawQ.source_type === 'public_template') {
      const qAllow = validateAllowlist(rawQ, BANK_TEMPLATE_ALLOWED_KEYS);
      if (!qAllow.valid) {
        return {
          ok: false,
          errorCode: 'INVALID_REQUEST_FIELD',
          message: `Câu hỏi public_template không được truyền trường bị khóa: ${qAllow.unexpectedField}`,
        };
      }
      if (!isValidUUID(rawQ.item_id) || !isValidUUID(rawQ.version_id)) {
        return { ok: false, errorCode: 'INVALID_INPUT', message: 'item_id và version_id của public_template phải là UUID hợp lệ.' };
      }
      validatedQuestions.push({
        source_type: 'public_template',
        question_order: orderNum,
        item_id: rawQ.item_id,
        version_id: rawQ.version_id,
        points: pt.points,
        time_limit_seconds: pt.time_limit_seconds,
      });
    } else {
      if (rawQ.source_type !== undefined && rawQ.source_type !== 'inline') {
        return { ok: false, errorCode: 'INVALID_INPUT', message: 'source_type không được hỗ trợ.' };
      }
      const qAllow = validateAllowlist(rawQ, INLINE_QUESTION_ALLOWED_KEYS);
      if (!qAllow.valid) {
        return {
          ok: false,
          errorCode: 'INVALID_REQUEST_FIELD',
          message: `Trường câu hỏi không hợp lệ: ${qAllow.unexpectedField}`,
        };
      }
      const questionText = typeof rawQ.question_text === 'string' ? rawQ.question_text.trim() : '';
      if (!questionText) {
        return { ok: false, errorCode: 'INVALID_INPUT', message: `Nội dung câu hỏi #${orderNum} không được để trống.` };
      }
      const rawType = typeof rawQ.question_type === 'string' ? rawQ.question_type.trim() : 'single_choice';
      const canonicalType = (rawType === 'fill_blank' || rawType === 'short_answer') ? 'short_answer' : rawType;
      if (!['single_choice', 'multiple_choice', 'true_false', 'short_answer', 'matching'].includes(canonicalType)) {
        return { ok: false, errorCode: 'INVALID_INPUT', message: `Loại câu hỏi "${rawType}" không được hỗ trợ.` };
      }
      if (!isPlainObject(rawQ.correct_answer)) {
        return { ok: false, errorCode: 'INVALID_INPUT', message: `Câu hỏi #${orderNum} thiếu đối tượng correct_answer hợp lệ.` };
      }
      const options = Array.isArray(rawQ.options) ? rawQ.options.filter(isPlainObject) : [];
      if (canonicalType !== 'short_answer' && options.length < 2) {
        return { ok: false, errorCode: 'INVALID_INPUT', message: `Câu hỏi #${orderNum} yêu cầu ít nhất 2 phương án.` };
      }
      const inlineEntry: ValidatedInlineQuestion = {
        source_type: 'inline',
        question_order: orderNum,
        question_text: questionText,
        question_type: canonicalType as CanonicalCompetitionQuestion['question_type'],
        points: pt.points,
        time_limit_seconds: pt.time_limit_seconds,
        options,
        correct_answer: rawQ.correct_answer,
      };
      if (typeof rawQ.explanation === 'string' && rawQ.explanation.trim()) {
        inlineEntry.explanation = rawQ.explanation.trim();
      }
      validatedQuestions.push(inlineEntry);
    }
  }

  validatedQuestions.sort((a, b) => a.question_order - b.question_order);

  return {
    ok: true,
    data: {
      title,
      description,
      mode: modeRaw,
      max_participants: maxParticipants,
      teams,
      reward_enabled: rewardEnabled,
      reward_config: rewardConfig,
      review_enabled: reviewEnabled,
      questions: validatedQuestions,
    },
  };
}

function resolveOptionIdFromTarget(
  target: unknown,
  canonicalOptions: Array<{ id: string; text: string; _originalId?: string }>
): string | null {
  if (target === null || target === undefined || String(target).trim() === '') return null;
  const targetStr = String(target).trim();

  const byOrig = canonicalOptions.find((o) => o._originalId && o._originalId.toLowerCase() === targetStr.toLowerCase());
  if (byOrig) return byOrig.id;

  const upper = targetStr.toUpperCase();
  if (['A', 'B', 'C', 'D', 'E', 'F'].includes(upper)) {
    const idx = upper.charCodeAt(0) - 65;
    if (idx >= 0 && idx < canonicalOptions.length) return canonicalOptions[idx].id;
  }

  if (/^opt_\d+$/i.test(targetStr)) {
    const byOpt = canonicalOptions.find((o) => o.id.toLowerCase() === targetStr.toLowerCase());
    if (byOpt) return byOpt.id;
  }

  const byText = canonicalOptions.find((o) => o.text.toLowerCase() === targetStr.toLowerCase());
  if (byText) return byText.id;

  const numIdx = parseInt(targetStr, 10);
  if (!Number.isNaN(numIdx) && String(numIdx) === targetStr && numIdx >= 1 && numIdx <= canonicalOptions.length) {
    return canonicalOptions[numIdx - 1].id;
  }
  return null;
}

function hydrateTemplateFromServerRecord(
  ref: ValidatedPublicTemplateRef,
  rpcPayload: Record<string, unknown>
):
  | { ok: true; question: CanonicalCompetitionQuestion }
  | { ok: false; status: number; errorCode: 'FORBIDDEN' | 'INVALID_INPUT' | 'INTERNAL_ERROR'; message: string } {
  const item = isPlainObject(rpcPayload.item) ? rpcPayload.item : null;
  const version = isPlainObject(rpcPayload.version) ? rpcPayload.version : null;
  const answerKey = isPlainObject(rpcPayload.answer_key) ? rpcPayload.answer_key : null;

  if (!item || !version || !answerKey) {
    return { ok: false, status: 500, errorCode: 'INTERNAL_ERROR', message: 'Dữ liệu câu hỏi mẫu từ máy chủ không đầy đủ.' };
  }

  // Defense-in-depth checks on returned row
  if (item.status !== 'published' || !item.published_version_id) {
    return { ok: false, status: 403, errorCode: 'FORBIDDEN', message: 'Câu hỏi mẫu chưa được xuất bản hoặc đã bị thu hồi.' };
  }
  if (item.visibility !== 'public_template' && item.visibility !== 'public') {
    return { ok: false, status: 403, errorCode: 'FORBIDDEN', message: 'Chỉ được phép import câu hỏi ở chế độ mẫu công khai (public_template).' };
  }
  if (item.published_version_id !== ref.version_id || version.id !== ref.version_id) {
    return { ok: false, status: 403, errorCode: 'FORBIDDEN', message: 'Phiên bản yêu cầu không khớp phiên bản đã xuất bản chính thức.' };
  }
  if ('question_bank_item_id' in version && version.question_bank_item_id !== ref.item_id) {
    return { ok: false, status: 403, errorCode: 'FORBIDDEN', message: 'Phiên bản không thuộc câu hỏi được chỉ định.' };
  }

  const rawType = String(version.question_type || item.question_type || 'single_choice').trim();
  if (!['single_choice', 'multiple_choice', 'fill_blank', 'short_answer'].includes(rawType)) {
    return { ok: false, status: 400, errorCode: 'INVALID_INPUT', message: `Loại câu hỏi "${rawType}" không được hỗ trợ trong Đấu trường.` };
  }
  const canonicalType: CanonicalCompetitionQuestion['question_type'] =
    (rawType === 'fill_blank' || rawType === 'short_answer')
      ? 'short_answer'
      : (rawType as 'single_choice' | 'multiple_choice');

  const promptText = String(version.prompt || item.title || '').trim();
  if (!promptText) {
    return { ok: false, status: 400, errorCode: 'INVALID_INPUT', message: 'Nội dung câu hỏi mẫu công khai bị trống.' };
  }

  const explanation = typeof version.explanation === 'string' && version.explanation.trim()
    ? version.explanation.trim()
    : (typeof version.solution_explanation === 'string' && version.solution_explanation.trim()
      ? version.solution_explanation.trim()
      : undefined);

  const caRaw = answerKey.correct_answers !== undefined ? answerKey.correct_answers : answerKey;

  if (canonicalType === 'short_answer') {
    let rawAccepted: unknown[] = [];
    if (Array.isArray(caRaw)) {
      rawAccepted = caRaw;
    } else if (isPlainObject(caRaw)) {
      const candidate = caRaw.accepted_answers ?? caRaw.correct_answers ?? caRaw.correct_answer;
      if (Array.isArray(candidate)) rawAccepted = candidate;
      else if (typeof candidate === 'string') rawAccepted = candidate.split(';');
    } else if (typeof caRaw === 'string') {
      rawAccepted = caRaw.split(';');
    }

    const seen = new Set<string>();
    const acceptedAnswers: string[] = [];
    for (const ans of rawAccepted) {
      if (typeof ans !== 'string' && typeof ans !== 'number') continue;
      const trimmed = String(ans).trim();
      if (!trimmed) continue;
      const norm = trimmed.toLowerCase();
      if (!seen.has(norm)) {
        seen.add(norm);
        acceptedAnswers.push(trimmed);
      }
    }
    if (acceptedAnswers.length === 0) {
      return { ok: false, status: 400, errorCode: 'INVALID_INPUT', message: 'Câu hỏi mẫu thiếu đáp án điền khuyết hợp lệ.' };
    }
    return {
      ok: true,
      question: {
        question_order: ref.question_order,
        question_text: promptText,
        question_type: 'short_answer',
        points: ref.points,
        time_limit_seconds: ref.time_limit_seconds,
        options: [],
        correct_answer: { accepted_answers: acceptedAnswers },
        ...(explanation ? { explanation } : {}),
      },
    };
  }

  const rawOptions = Array.isArray(version.options) ? version.options : [];
  if (rawOptions.length < 2) {
    return { ok: false, status: 400, errorCode: 'INVALID_INPUT', message: 'Câu hỏi mẫu trắc nghiệm phải có ít nhất 2 lựa chọn.' };
  }

  const canonicalOptions: Array<{ id: string; text: string; _originalId?: string }> = [];
  for (let idx = 0; idx < rawOptions.length; idx += 1) {
    const rawOpt = rawOptions[idx];
    const optId = `opt_${idx + 1}`;
    let optText = '';
    let originalId: string | undefined;
    if (typeof rawOpt === 'string') {
      optText = rawOpt.trim();
    } else if (isPlainObject(rawOpt)) {
      optText = String(rawOpt.text ?? rawOpt.prompt ?? rawOpt.content ?? rawOpt.value ?? '').trim();
      if (typeof rawOpt.id === 'string' && rawOpt.id.trim()) {
        originalId = rawOpt.id.trim();
      }
    }
    if (!optText) {
      return { ok: false, status: 400, errorCode: 'INVALID_INPUT', message: 'Lựa chọn trong câu hỏi mẫu không được để trống.' };
    }
    canonicalOptions.push({ id: optId, text: optText, ...(originalId ? { _originalId: originalId } : {}) });
  }

  let correctAnswer: Record<string, unknown>;
  if (canonicalType === 'single_choice') {
    let target: unknown = null;
    if (isPlainObject(caRaw)) {
      target = caRaw.correct_option_id ?? caRaw.correct_answer ?? caRaw.option_id ?? caRaw.key ?? null;
    } else if (Array.isArray(caRaw)) {
      target = caRaw[0] ?? null;
    } else if (typeof caRaw === 'string' || typeof caRaw === 'number') {
      target = caRaw;
    }
    const resolvedId = resolveOptionIdFromTarget(target, canonicalOptions);
    if (!resolvedId) {
      return { ok: false, status: 400, errorCode: 'INVALID_INPUT', message: 'Không thể ánh xạ đáp án đúng của câu hỏi mẫu vào danh sách lựa chọn.' };
    }
    correctAnswer = { option_id: resolvedId };
  } else {
    let targets: unknown[] = [];
    if (Array.isArray(caRaw)) {
      targets = caRaw;
    } else if (isPlainObject(caRaw)) {
      const candidate = caRaw.correct_option_ids ?? caRaw.correct_answers ?? caRaw.option_ids ?? caRaw.correct_answer;
      if (Array.isArray(candidate)) targets = candidate;
      else if (typeof candidate === 'string') targets = candidate.split(/[;,]/);
    } else if (typeof caRaw === 'string') {
      targets = caRaw.split(/[;,]/);
    }
    const resolvedSet = new Set<string>();
    for (const t of targets) {
      const id = resolveOptionIdFromTarget(t, canonicalOptions);
      if (!id) {
        return { ok: false, status: 400, errorCode: 'INVALID_INPUT', message: 'Không thể ánh xạ đầy đủ các đáp án đúng của câu hỏi mẫu.' };
      }
      resolvedSet.add(id);
    }
    const orderedIds = canonicalOptions.map((o) => o.id).filter((id) => resolvedSet.has(id));
    if (orderedIds.length === 0) {
      return { ok: false, status: 400, errorCode: 'INVALID_INPUT', message: 'Câu hỏi mẫu nhiều đáp án thiếu đáp án đúng hợp lệ.' };
    }
    correctAnswer = { option_ids: orderedIds };
  }

  return {
    ok: true,
    question: {
      question_order: ref.question_order,
      question_text: promptText,
      question_type: canonicalType,
      points: ref.points,
      time_limit_seconds: ref.time_limit_seconds,
      options: canonicalOptions.map((o) => ({ id: o.id, text: o.text })),
      correct_answer: correctAnswer,
      ...(explanation ? { explanation } : {}),
    },
  };
}

export async function handleCreateCompetitionSession(params: {
  req: Request;
  actorRole: string;
  qbRpcClient: RpcClient;
  coreRpcClient?: CoreRpcClient;
}): Promise<Response> {
  const { req, actorRole, qbRpcClient, coreRpcClient } = params;

  if (actorRole !== 'admin' && actorRole !== 'teacher') {
    return createErrorResponse(
      403,
      'FORBIDDEN',
      'Chỉ giáo viên hoặc quản trị viên mới có quyền tạo phòng thi Đấu trường.'
    );
  }

  if (!coreRpcClient) {
    return createErrorResponse(
      500,
      'INTERNAL_ERROR',
      'Thiếu kênh xác thực người gọi tới máy chủ Đấu trường Core.'
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch (_) {
    return createErrorResponse(400, 'INVALID_INPUT', 'JSON body không hợp lệ.');
  }

  const validation = validateSessionBody(body);
  if (!validation.ok) {
    return createErrorResponse(400, validation.errorCode, validation.message);
  }

  const sessionInput = validation.data;
  const hydratedQuestions: CanonicalCompetitionQuestion[] = [];

  // Cache server-side resolution within the same request by item_id:version_id
  for (const entry of sessionInput.questions) {
    if (entry.source_type === 'inline') {
      hydratedQuestions.push({
        question_order: entry.question_order,
        question_text: entry.question_text,
        question_type: entry.question_type,
        points: entry.points,
        time_limit_seconds: entry.time_limit_seconds,
        options: entry.options,
        correct_answer: entry.correct_answer,
        ...(entry.explanation ? { explanation: entry.explanation } : {}),
      });
      continue;
    }

    const { data: tplRes, error: tplError } = await qbRpcClient.rpc(
      'rpc_qb_get_public_template_for_competition_server',
      {
        p_item_id: entry.item_id,
        p_version_id: entry.version_id,
      }
    );

    const tplPayload = isPlainObject(tplRes) ? tplRes : null;
    if (tplError || !tplPayload || tplPayload.success !== true) {
      const normalized = normalizeRpcError(tplError, tplPayload);
      return createErrorResponse(normalized.status, normalized.errorCode, normalized.message);
    }

    const hydrated = hydrateTemplateFromServerRecord(entry, tplPayload);
    if (!hydrated.ok) {
      return createErrorResponse(hydrated.status, hydrated.errorCode, hydrated.message);
    }
    hydratedQuestions.push(hydrated.question);
  }

  // Execute Core competition_host_create_session strictly under Host caller JWT (SECURITY INVOKER + RLS)
  const { data: coreRes, error: coreError } = await coreRpcClient.rpc(
    'competition_host_create_session',
    {
      p_title: sessionInput.title,
      p_description: sessionInput.description,
      p_mode: sessionInput.mode,
      p_max_participants: sessionInput.max_participants,
      p_questions: hydratedQuestions,
      p_teams: sessionInput.teams,
      p_reward_enabled: sessionInput.reward_enabled,
      p_reward_config: sessionInput.reward_config,
      p_review_enabled: sessionInput.review_enabled,
    }
  );

  const corePayload = isPlainObject(coreRes) ? coreRes : null;
  if (coreError || !corePayload || corePayload.success !== true) {
    const rawCoreCode = typeof corePayload?.error_code === 'string' ? corePayload.error_code : '';
    const rawCoreMsg = typeof corePayload?.message === 'string' && corePayload.message.trim()
      ? corePayload.message.trim()
      : 'Không thể tạo phòng thi Đấu trường.';

    if (rawCoreCode === 'UNAUTHORIZED') {
      return createErrorResponse(401, 'UNAUTHORIZED', rawCoreMsg);
    }
    if (rawCoreCode === 'ROLE_NOT_ALLOWED') {
      return createErrorResponse(403, 'FORBIDDEN', rawCoreMsg);
    }
    if (
      rawCoreCode &&
      ['INVALID_TITLE', 'INVALID_MODE', 'INVALID_MAX_PARTICIPANTS', 'NO_QUESTIONS', 'INVALID_QUESTION_SEQUENCE', 'MALFORMED_QUESTION_PAYLOAD', 'MALFORMED_TEAM_PAYLOAD'].includes(rawCoreCode)
    ) {
      return createErrorResponse(400, 'INVALID_INPUT', rawCoreMsg);
    }
    if (coreError) {
      return createErrorResponse(500, 'INTERNAL_ERROR', 'Lỗi kết nối máy chủ khi tạo phòng thi Đấu trường.');
    }
    return createErrorResponse(409, 'CONFLICT', rawCoreMsg);
  }

  if (!isValidUUID(corePayload.session_id) || typeof corePayload.room_code !== 'string') {
    return createErrorResponse(500, 'INTERNAL_ERROR', 'Phản hồi tạo phòng thi không hợp lệ.');
  }

  // Return ONLY sanitized room metadata; NEVER echo hydratedQuestions or answer_key
  return createSuccessResponse(
    {
      session_id: corePayload.session_id,
      room_code: corePayload.room_code,
      title: corePayload.title,
      mode: corePayload.mode,
      max_participants: corePayload.max_participants,
      question_count: corePayload.question_count,
      reward_enabled: Boolean(corePayload.reward_enabled),
      reward_status: corePayload.reward_status,
      review_enabled: Boolean(corePayload.review_enabled),
    },
    201
  );
}
