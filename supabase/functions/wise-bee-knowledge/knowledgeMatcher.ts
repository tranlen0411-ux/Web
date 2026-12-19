// supabase/functions/wise-bee-knowledge/knowledgeMatcher.ts
// Wise Bee Offline Knowledge Assistant V1 (Phase 2) — Deterministic 5-Tier Knowledge Matcher & Orchestrator
// Pure Offline Engine: ZERO network calls, ZERO external AI APIs, ZERO silent fallbacks.

import {
  buildSafeTelemetryMeta,
  sanitizeOfflineOutput,
  validateOfflineInput,
} from './guardrails.ts';
import type {
  OfflineGuardrailErrorCode,
  OfflineUserRole,
  SafeOfflineTelemetryMeta,
} from './guardrails.ts';
import { trySolveElementaryMath } from './safeMathEngine.ts';
import {
  AMBIGUOUS_FOLDED_UNIGRAMS,
  collapseStutterInFoldedPhrase,
  detectConceptIds,
  expandSynonymPhrasesFolded,
  foldVietnamese,
  hasOpposingConceptConflict,
  isLightTypoMatch,
  normalizeVietnameseQuery,
} from './vietnameseNlp.ts';
import type { NormalizedVietnameseQuery } from './vietnameseNlp.ts';

export type KnowledgeEntryStatus = 'draft' | 'review' | 'published' | 'archived';

export interface KnowledgeEntry {
  knowledgeCode: string;
  subject: string;
  gradeLevel: number; // 0 = school-wide, 1..5 = primary grade
  topic: string;
  lessonCode?: string;
  scopeType?: 'school' | 'class';
  classId?: string | null;
  targetRoles: readonly OfflineUserRole[];
  intentType: 'greeting' | 'site_guide' | 'knowledge' | 'formula';
  canonicalQuestion: string;
  questionVariants: readonly string[];
  keywords: readonly string[];
  answerMarkdown: string;
  studyHint: string;
  sourceCitation: string;
  status: KnowledgeEntryStatus;
}

export interface MatchThresholds {
  fuzzyAccentedMinScore: number;
  fuzzyFoldedMinScore: number;
  fuzzyMinMargin: number;
  clarificationMinScore: number;
}

// Experimental initial thresholds (to be evaluated on independent out-of-sample benchmark; NOT calibrated probabilities)
export const DEFAULT_MATCH_THRESHOLDS: Readonly<MatchThresholds> = Object.freeze({
  fuzzyAccentedMinScore: 0.62,
  fuzzyFoldedMinScore: 0.65,
  fuzzyMinMargin: 0.12,
  clarificationMinScore: 0.36,
});

export interface OfflineQueryRequest {
  question: unknown;
  role: OfflineUserRole;
  callerGradeLevel?: number | null;
  callerClassId?: string | null;
  lessonCode?: string | null;
  rawBodyByteLength?: number;
  thresholds?: Partial<MatchThresholds>;
}

export type OfflineMatchTier =
  | 'EXACT_ACCENTED'
  | 'EXACT_FOLDED_UNAMBIGUOUS'
  | 'FUZZY_KEYWORD'
  | 'SAFE_MATH'
  | 'CLARIFICATION'
  | 'ABSTENTION'
  | 'BLOCKED';

export interface ClarificationSuggestion {
  knowledgeCode: string;
  topic: string;
  canonicalQuestion: string;
}

export interface OfflineAssistantResponse {
  ok: boolean;
  httpStatus: 200 | 400 | 413 | 422;
  mode: 'offline_knowledge_v1';
  matchTier: OfflineMatchTier;
  matchedKnowledgeCode: string | null;
  replyMarkdown: string;
  studyHint: string | null;
  sourceCitation: string | null;
  clarificationSuggestions: ClarificationSuggestion[];
  errorCode: OfflineGuardrailErrorCode | string | null;
  telemetry: SafeOfflineTelemetryMeta;
}

interface IndexedEntry {
  entry: KnowledgeEntry;
  canonicalNorm: NormalizedVietnameseQuery;
  variantNorms: NormalizedVietnameseQuery[];
  keywordAccented: string[];
  keywordFolded: string[];
  allContentTokensFolded: Set<string>;
  concepts: string[];
}

function indexEntry(entry: KnowledgeEntry): IndexedEntry {
  const canonicalNorm = normalizeVietnameseQuery(entry.canonicalQuestion);
  const variantNorms = entry.questionVariants.map((v) => normalizeVietnameseQuery(v));

  const kwAcc: string[] = [];
  const kwFold: string[] = [];
  const tokenSet = new Set<string>();

  for (const kw of entry.keywords) {
    const normKw = normalizeVietnameseQuery(kw);
    if (normKw.cleanedAccented) kwAcc.push(normKw.cleanedAccented);
    if (normKw.cleanedFolded) kwFold.push(normKw.cleanedFolded);
    for (const t of normKw.meaningfulTokensFolded) tokenSet.add(t);
  }

  for (const t of canonicalNorm.meaningfulTokensFolded) tokenSet.add(t);
  for (const v of variantNorms) {
    for (const t of v.meaningfulTokensFolded) tokenSet.add(t);
  }
  const topicNorm = normalizeVietnameseQuery(entry.topic);
  for (const t of topicNorm.meaningfulTokensFolded) tokenSet.add(t);

  const combinedFolded = [
    canonicalNorm.cleanedFolded,
    topicNorm.cleanedFolded,
    ...variantNorms.map((v) => v.cleanedFolded),
    ...kwFold,
  ].join(' ');
  const concepts = detectConceptIds(combinedFolded);

  return {
    entry,
    canonicalNorm,
    variantNorms,
    keywordAccented: kwAcc,
    keywordFolded: kwFold,
    allContentTokensFolded: tokenSet,
    concepts,
  };
}

function filterAuthorizedPublishedEntries(
  entries: readonly KnowledgeEntry[],
  req: OfflineQueryRequest
): KnowledgeEntry[] {
  return entries.filter((entry) => {
    // Fail-closed: ONLY published entries may ever be served to users
    if (entry.status !== 'published') return false;
    if (!entry.targetRoles.includes(req.role)) return false;

    if (req.role === 'student') {
      if (entry.scopeType === 'class') {
        if (!req.callerClassId || entry.classId !== req.callerClassId) {
          return false;
        }
      }
      if (
        typeof req.callerGradeLevel === 'number' &&
        req.callerGradeLevel >= 1 &&
        entry.gradeLevel !== 0 &&
        entry.gradeLevel !== req.callerGradeLevel
      ) {
        return false;
      }
    }
    return true;
  });
}

function matchesExactAccented(q: NormalizedVietnameseQuery, idx: IndexedEntry): boolean {
  const qCore = q.coreAccented;
  const qFull = q.cleanedAccented;
  if (!qCore) return false;
  // Tier A (EXACT_ACCENTED) requires Vietnamese diacritics on the normalized query
  // (either typed directly or expanded via controlled abbreviation).
  // Pure unaccented input MUST pass through Tier B (EXACT_FOLDED_UNAMBIGUOUS)
  // so ambiguous-unigram guards are always enforced.
  if (qCore === q.coreFolded && qFull === q.cleanedFolded) {
    return false;
  }

  if (qCore === idx.canonicalNorm.coreAccented || qFull === idx.canonicalNorm.cleanedAccented) {
    return true;
  }
  for (const v of idx.variantNorms) {
    if (qCore === v.coreAccented || qFull === v.cleanedAccented) {
      return true;
    }
  }
  const topicAcc = normalizeVietnameseQuery(idx.entry.topic).coreAccented;
  if (qCore.length >= 4 && qCore === topicAcc) {
    return true;
  }
  return false;
}

function matchesExactFolded(q: NormalizedVietnameseQuery, idx: IndexedEntry): boolean {
  const qCore = q.coreFolded;
  const qFull = q.cleanedFolded;
  if (!qCore) return false;

  // Guard: single ambiguous unaccented token must NEVER exact-match on folded channel
  if (
    q.meaningfulTokensFolded.length < 2 &&
    !q.isPureGreeting &&
    AMBIGUOUS_FOLDED_UNIGRAMS.has(qCore)
  ) {
    return false;
  }

  const qSyns = expandSynonymPhrasesFolded(qCore);
  const candidateTargets = new Set<string>([
    idx.canonicalNorm.coreFolded,
    idx.canonicalNorm.cleanedFolded,
    normalizeVietnameseQuery(idx.entry.topic).coreFolded,
    ...idx.variantNorms.map((v) => v.coreFolded),
    ...idx.variantNorms.map((v) => v.cleanedFolded),
  ]);

  if (candidateTargets.has(qFull)) return true;
  for (const s of qSyns) {
    if (candidateTargets.has(s)) return true;
  }
  return false;
}

function computeFuzzyScore(
  q: NormalizedVietnameseQuery,
  idx: IndexedEntry,
  activeLessonCode?: string | null
): number {
  const qTokens = q.meaningfulTokensFolded;
  if (qTokens.length === 0) return 0;

  // Guard: standalone ambiguous folded word cannot trigger fuzzy answer
  if (q.isMostlyUnaccented && qTokens.length === 1 && AMBIGUOUS_FOLDED_UNIGRAMS.has(qTokens[0])) {
    return 0;
  }

  // 1. Token recall + precision on meaningful folded tokens (with bounded 1-edit typo support for words >= 5 chars)
  const candTokens = Array.from(idx.allContentTokensFolded);
  let matchedQ = 0;
  let exactAccentedHits = 0;
  for (let i = 0; i < qTokens.length; i += 1) {
    const qt = qTokens[i];
    if (idx.allContentTokensFolded.has(qt)) {
      matchedQ += 1;
      const qa = q.meaningfulTokensAccented[i];
      if (qa && idx.canonicalNorm.cleanedAccented.includes(qa)) {
        exactAccentedHits += 1;
      }
    } else if (candTokens.some((ct) => isLightTypoMatch(qt, ct))) {
      matchedQ += 0.85;
    }
  }

  const queryRecall = matchedQ / qTokens.length;
  const canonicalTokens = idx.canonicalNorm.meaningfulTokensFolded;
  let matchedCanon = 0;
  for (const ct of canonicalTokens) {
    if (qTokens.includes(ct) || qTokens.some((qt) => isLightTypoMatch(qt, ct))) {
      matchedCanon += 1;
    }
  }
  const canonCoverage = canonicalTokens.length > 0 ? matchedCanon / canonicalTokens.length : 0;

  // 2. Phrase & synonym coverage across keywords, topic, and variants (including stutter-collapsed query)
  const stutterCollapsed = collapseStutterInFoldedPhrase(q.cleanedFolded);
  const expandedQueries = Array.from(
    new Set([
      ...expandSynonymPhrasesFolded(q.cleanedFolded),
      ...expandSynonymPhrasesFolded(stutterCollapsed),
    ])
  );
  let bestPhraseScore = 0;
  const topicFolded = foldVietnamese(idx.entry.topic);
  for (const eq of expandedQueries) {
    const paddedEq = ` ${eq} `;
    if (topicFolded.length >= 4 && paddedEq.includes(` ${topicFolded} `)) {
      bestPhraseScore = Math.max(bestPhraseScore, 0.95);
    }
    let kwHitWeight = 0;
    let kwCount = 0;
    for (const kw of idx.keywordFolded) {
      if (!kw) continue;
      kwCount += 1;
      if (paddedEq.includes(` ${kw} `)) {
        kwHitWeight += kw.includes(' ') ? 1.3 : 0.7;
      }
    }
    if (kwCount > 0) {
      bestPhraseScore = Math.max(bestPhraseScore, Math.min(1, kwHitWeight / Math.min(kwCount, 2.2)));
    }
  }

  // 3. Accented precision bonus & lesson context bonus
  const accentBonus = !q.isMostlyUnaccented && qTokens.length > 0 ? 0.06 * (exactAccentedHits / qTokens.length) : 0;
  const contextBonus =
    activeLessonCode && idx.entry.lessonCode && activeLessonCode === idx.entry.lessonCode ? 0.08 : 0;

  const raw =
    0.42 * queryRecall +
    0.23 * canonCoverage +
    0.35 * bestPhraseScore +
    accentBonus +
    contextBonus;

  return Math.min(1, Math.max(0, Number(raw.toFixed(4))));
}

function buildEntrySuccessResponse(
  entry: KnowledgeEntry,
  tier: 'EXACT_ACCENTED' | 'EXACT_FOLDED_UNAMBIGUOUS' | 'FUZZY_KEYWORD',
  telemetry: SafeOfflineTelemetryMeta
): OfflineAssistantResponse {
  const safeOut = sanitizeOfflineOutput(entry.answerMarkdown);
  if (!safeOut.ok || !safeOut.sanitizedReply) {
    return {
      ok: false,
      httpStatus: 422,
      mode: 'offline_knowledge_v1',
      matchTier: 'BLOCKED',
      matchedKnowledgeCode: null,
      replyMarkdown: 'Nội dung tri thức chưa vượt qua kiểm tra an toàn đầu ra.',
      studyHint: null,
      sourceCitation: null,
      clarificationSuggestions: [],
      errorCode: 'OUTPUT_GUARDRAIL_BLOCKED',
      telemetry: { ...telemetry, blockedErrorCode: 'OUTPUT_GUARDRAIL_BLOCKED' },
    };
  }

  return {
    ok: true,
    httpStatus: 200,
    mode: 'offline_knowledge_v1',
    matchTier: tier,
    matchedKnowledgeCode: entry.knowledgeCode,
    replyMarkdown: safeOut.sanitizedReply,
    studyHint: entry.studyHint || null,
    sourceCitation: entry.sourceCitation,
    clarificationSuggestions: [],
    errorCode: null,
    telemetry,
  };
}

export function answerOfflineKnowledgeQuery(
  req: OfflineQueryRequest,
  knowledgeBase: readonly KnowledgeEntry[]
): OfflineAssistantResponse {
  const rawQuestionStr = typeof req.question === 'string' ? req.question : '';
  const thresholds: MatchThresholds = {
    ...DEFAULT_MATCH_THRESHOLDS,
    ...(req.thresholds ?? {}),
  };

  // Step 1: Server-side Guardrails (Distress, PII, Injection, Anti-Cheating, Input validation)
  const guard = validateOfflineInput(req.question, req.role, {
    rawBodyByteLength: req.rawBodyByteLength,
  });
  if (!guard.ok) {
    return {
      ok: false,
      httpStatus: guard.httpStatus,
      mode: 'offline_knowledge_v1',
      matchTier: 'BLOCKED',
      matchedKnowledgeCode: null,
      replyMarkdown: guard.userMessage,
      studyHint: null,
      sourceCitation: null,
      clarificationSuggestions: [],
      errorCode: guard.errorCode,
      telemetry: buildSafeTelemetryMeta(req.role, rawQuestionStr, req.lessonCode ?? null, guard.errorCode),
    };
  }

  const baseTelemetry = buildSafeTelemetryMeta(req.role, guard.sanitizedQuestion, req.lessonCode ?? null, null);

  // Step 2: Deterministic Safe Math Engine (only triggers on concrete math expressions / conversions / dimensions)
  const mathRes = trySolveElementaryMath(guard.sanitizedQuestion);
  if (mathRes.matched) {
    if (!mathRes.ok) {
      return {
        ok: true,
        httpStatus: 200,
        mode: 'offline_knowledge_v1',
        matchTier: 'SAFE_MATH',
        matchedKnowledgeCode: null,
        replyMarkdown: mathRes.replyMarkdown,
        studyHint: null,
        sourceCitation: 'Safe Math Engine V1',
        clarificationSuggestions: [],
        errorCode: mathRes.errorCode,
        telemetry: baseTelemetry,
      };
    }
    return {
      ok: true,
      httpStatus: 200,
      mode: 'offline_knowledge_v1',
      matchTier: 'SAFE_MATH',
      matchedKnowledgeCode: null,
      replyMarkdown: mathRes.replyMarkdown,
      studyHint: mathRes.studyHint,
      sourceCitation: mathRes.sourceCitation,
      clarificationSuggestions: [],
      errorCode: null,
      telemetry: baseTelemetry,
    };
  }

  // Step 3: Normalize Vietnamese query & filter strictly to authorized PUBLISHED entries
  const qNorm = normalizeVietnameseQuery(guard.sanitizedQuestion);
  const authorized = filterAuthorizedPublishedEntries(knowledgeBase, req);
  const indexed = authorized.map(indexEntry);

  // HARD ELIMINATION of mutually exclusive opposing concepts (NOT merely score penalty!)
  const nonConflicting = indexed.filter(
    (item) => !hasOpposingConceptConflict(qNorm.detectedConcepts, item.concepts)
  );

  // Tier A: Exact Match Accented
  const exactAccentedHits = nonConflicting.filter((item) => matchesExactAccented(qNorm, item));
  if (exactAccentedHits.length === 1) {
    return buildEntrySuccessResponse(exactAccentedHits[0].entry, 'EXACT_ACCENTED', baseTelemetry);
  }
  if (exactAccentedHits.length > 1) {
    return {
      ok: true,
      httpStatus: 200,
      mode: 'offline_knowledge_v1',
      matchTier: 'CLARIFICATION',
      matchedKnowledgeCode: null,
      replyMarkdown:
        '🐝 Ong Thông Thái tìm thấy một vài mục kiến thức gần giống nhau. Em đang muốn xem mục nào dưới đây?',
      studyHint: null,
      sourceCitation: null,
      clarificationSuggestions: exactAccentedHits.slice(0, 3).map((i) => ({
        knowledgeCode: i.entry.knowledgeCode,
        topic: i.entry.topic,
        canonicalQuestion: i.entry.canonicalQuestion,
      })),
      errorCode: null,
      telemetry: baseTelemetry,
    };
  }

  // Tier B: Exact Match Folded (Unambiguous — strictly 1 hit, >= 2 meaningful tokens or greeting)
  const exactFoldedHits = nonConflicting.filter((item) => matchesExactFolded(qNorm, item));
  if (exactFoldedHits.length === 1) {
    return buildEntrySuccessResponse(
      exactFoldedHits[0].entry,
      'EXACT_FOLDED_UNAMBIGUOUS',
      baseTelemetry
    );
  }
  if (exactFoldedHits.length > 1) {
    return {
      ok: true,
      httpStatus: 200,
      mode: 'offline_knowledge_v1',
      matchTier: 'CLARIFICATION',
      matchedKnowledgeCode: null,
      replyMarkdown:
        '🐝 Câu hỏi không dấu này khớp với hơn một chủ đề. Em hãy chọn đúng chủ đề mình muốn hỏi nhé:',
      studyHint: null,
      sourceCitation: null,
      clarificationSuggestions: exactFoldedHits.slice(0, 3).map((i) => ({
        knowledgeCode: i.entry.knowledgeCode,
        topic: i.entry.topic,
        canonicalQuestion: i.entry.canonicalQuestion,
      })),
      errorCode: null,
      telemetry: baseTelemetry,
    };
  }

  // Tier C: Fuzzy / Keyword Match (only on non-conflicting candidates)
  const scored = nonConflicting
    .map((item) => ({
      item,
      score: computeFuzzyScore(qNorm, item, req.lessonCode),
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);

  const top1 = scored[0] ?? null;
  const top2 = scored[1] ?? null;
  const minFuzzyThreshold = qNorm.isMostlyUnaccented
    ? thresholds.fuzzyFoldedMinScore
    : thresholds.fuzzyAccentedMinScore;
  const margin = top1 ? top1.score - (top2 ? top2.score : 0) : 0;

  if (
    top1 &&
    top1.score >= minFuzzyThreshold &&
    margin >= thresholds.fuzzyMinMargin &&
    (!qNorm.isMostlyUnaccented || qNorm.meaningfulTokensFolded.length >= 2 || qNorm.isPureGreeting)
  ) {
    return buildEntrySuccessResponse(top1.item.entry, 'FUZZY_KEYWORD', baseTelemetry);
  }

  // Tier D: Clarification when moderate match or close runner-up ambiguity
  if (top1 && top1.score >= thresholds.clarificationMinScore) {
    const suggestions = scored
      .filter((s) => s.score >= thresholds.clarificationMinScore)
      .slice(0, 3)
      .map((s) => ({
        knowledgeCode: s.item.entry.knowledgeCode,
        topic: s.item.entry.topic,
        canonicalQuestion: s.item.entry.canonicalQuestion,
      }));

    return {
      ok: true,
      httpStatus: 200,
      mode: 'offline_knowledge_v1',
      matchTier: 'CLARIFICATION',
      matchedKnowledgeCode: null,
      replyMarkdown:
        '🐝 Ong Thông Thái chưa chắc ý em đang muốn hỏi mục nào. Em hãy bấm chọn một trong các chủ đề gần nhất bên dưới hoặc gõ rõ tên bài học hơn nhé!',
      studyHint: null,
      sourceCitation: null,
      clarificationSuggestions: suggestions,
      errorCode: null,
      telemetry: baseTelemetry,
    };
  }

  // Tier E: Honest Abstention (ZERO hallucination, ZERO fallback to external AI API)
  return {
    ok: true,
    httpStatus: 200,
    mode: 'offline_knowledge_v1',
    matchTier: 'ABSTENTION',
    matchedKnowledgeCode: null,
    replyMarkdown:
      '🐝 Hiện tại Ong Thông Thái (chế độ kiến thức Offline) **chưa có kiến thức phù hợp** cho câu hỏi này. Em hãy thử hỏi ngắn gọn theo tên bài học Toán/Tiếng Việt Tiểu học hoặc hỏi thêm Thầy Cô giáo nhé!',
    studyHint: null,
    sourceCitation: null,
    clarificationSuggestions: [],
    errorCode: null,
    telemetry: baseTelemetry,
  };
}
