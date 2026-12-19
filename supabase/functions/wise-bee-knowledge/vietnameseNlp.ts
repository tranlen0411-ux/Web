// supabase/functions/wise-bee-knowledge/vietnameseNlp.ts
// Wise Bee Offline Knowledge Assistant V1 (Phase 2) — Pure Vietnamese NLP & Disambiguation Module
// Zero network calls, zero AI SDKs, zero external dependencies. Works in Deno Edge Runtime & Node.js.

export interface NormalizedVietnameseQuery {
  rawTrimmed: string;
  nfcLower: string;
  cleanedAccented: string;
  cleanedFolded: string;
  coreAccented: string;
  coreFolded: string;
  tokensAccented: string[];
  tokensFolded: string[];
  meaningfulTokensAccented: string[];
  meaningfulTokensFolded: string[];
  isMostlyUnaccented: boolean;
  hasNegation: boolean;
  hasComparison: boolean;
  isPureGreeting: boolean;
  detectedConcepts: string[];
}

const VIETNAMESE_DIACRITIC_REGEX = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/u;

export function foldVietnamese(text: string): string {
  return text
    .normalize('NFC')
    .toLocaleLowerCase('vi-VN')
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC');
}

export const CONTROLLED_ABBREVIATIONS: Readonly<Record<string, string>> = Object.freeze({
  cv: 'chu vi',
  dt: 'diện tích',
  hcn: 'hình chữ nhật',
  hv: 'hình vuông',
  htg: 'hình tam giác',
  hbh: 'hình bình hành',
  ps: 'phân số',
  stp: 'số thập phân',
  tbc: 'trung bình cộng',
  bxh: 'bảng xếp hạng',
  cn: 'chủ ngữ',
  vn: 'vị ngữ',
  tn: 'trạng ngữ',
  hs: 'học sinh',
  gv: 'giáo viên',
  sgk: 'sách giáo khoa',
});

// Controlled synonyms mapped by folded canonical phrases
export const CONTROLLED_SYNONYM_GROUPS: ReadonlyArray<readonly string[]> = Object.freeze([
  ['cong thuc', 'cach tinh', 'quy tac tinh', 'muon tinh'],
  ['rut gon', 'toi gian'],
  ['bo cuc', 'dan y', 'cau tao'],
  ['quen mat khau', 'dat lai mat khau', 'doi mat khau'],
  ['thong bao', 'chuong thong bao', 'xem thong bao'],
  ['hoc lieu', 'tai lieu hoc tap'],
  ['bai tap', 'nhiem vu hoc tap'],
  ['soat loi', 'kiem tra bai', 'ra soat bai'],
  ['bang nhan', 'bang cuu chuong'],
  ['toan do', 'toan co loi van'],
  ['bat nat', 'bi bat nat', 'bi treu choc'],
  ['an toan mang', 'an toan truc tuyen', 'bao ve thong tin ca nhan'],
  ['khai niem', 'dinh nghia'],
  ['vi du', 'minh hoa'],
]);

// Mutually exclusive primary-school concepts: candidates belonging ONLY to an opposing concept are eliminated
export const MUTUALLY_EXCLUSIVE_CONCEPT_GROUPS: ReadonlyArray<ReadonlyArray<{ id: string; patternsFolded: readonly string[] }>> =
  Object.freeze([
    [
      { id: 'measure_perimeter', patternsFolded: ['chu vi'] },
      { id: 'measure_area', patternsFolded: ['dien tich'] },
    ],
    [
      { id: 'shape_rectangle', patternsFolded: ['hinh chu nhat'] },
      { id: 'shape_square', patternsFolded: ['hinh vuong'] },
      { id: 'shape_triangle', patternsFolded: ['hinh tam giac', 'tam giac'] },
      { id: 'shape_circle', patternsFolded: ['hinh tron'] },
      { id: 'shape_parallelogram', patternsFolded: ['hinh binh hanh'] },
      { id: 'shape_rhombus', patternsFolded: ['hinh thoi'] },
    ],
    [
      { id: 'sentence_ai_la_gi', patternsFolded: ['ai la gi'] },
      { id: 'sentence_ai_lam_gi', patternsFolded: ['ai lam gi'] },
      { id: 'sentence_ai_the_nao', patternsFolded: ['ai the nao'] },
    ],
    [
      { id: 'pos_noun', patternsFolded: ['danh tu'] },
      { id: 'pos_verb', patternsFolded: ['dong tu'] },
      { id: 'pos_adj', patternsFolded: ['tinh tu'] },
    ],
    [
      { id: 'clause_subject_predicate', patternsFolded: ['chu ngu', 'vi ngu'] },
      { id: 'clause_adverbial', patternsFolded: ['trang ngu'] },
    ],
    [
      { id: 'rhetoric_simile', patternsFolded: ['so sanh'] },
      { id: 'rhetoric_personification', patternsFolded: ['nhan hoa'] },
    ],
    [
      { id: 'spelling_ck', patternsFolded: ['c va k', 'c k', 'chu k', 'chu c'] },
      { id: 'spelling_gh_ngh', patternsFolded: ['g gh', 'ng ngh', 'gh ngh', 'chu gh', 'chu ngh'] },
    ],
    [
      { id: 'op_add_only', patternsFolded: ['phep cong', 'cong trong pham vi'] },
      { id: 'op_sub_only', patternsFolded: ['phep tru', 'tru trong pham vi'] },
      { id: 'op_mul_only', patternsFolded: ['phep nhan'] },
      { id: 'op_div_only', patternsFolded: ['phep chia'] },
    ],
  ]);

export const AMBIGUOUS_FOLDED_UNIGRAMS: ReadonlySet<string> = new Set([
  'ma',
  'can',
  'cho',
  'phan',
  'chu',
  'so',
  'tinh',
  'dien',
  'hinh',
  'cau',
  'tu',
  'don',
  'chia',
  'nhan',
  'cong',
  'tru',
  'nam',
  'ban',
  'bai',
  'lop',
  'hoc',
  'lam',
  'cach',
  'gi',
  'sao',
  'nao',
  'ong',
]);

const STOPWORDS_FOLDED: ReadonlySet<string> = new Set([
  'la',
  'gi',
  'the',
  'nao',
  'nhu',
  'sao',
  'a',
  'nhe',
  'nha',
  'voi',
  'giup',
  'em',
  'minh',
  'toi',
  'con',
  'oi',
  'cua',
  'cho',
  'hoi',
  'duoc',
  'vay',
  'thi',
  'de',
  'o',
  'dau',
  'va',
  'hay',
  'trong',
  'mot',
  'cac',
  'nhung',
  'nay',
  'do',
  've',
  'khi',
  'muon',
  'can',
  'phai',
  'biet',
  'giai',
  'thich',
]);

const NEGATION_PATTERN_FOLDED = /\b(?:khong|chua|dung|chang|khong nen|khong duoc)\b/;
const COMPARISON_PATTERN_FOLDED = /\b(?:phan biet|khac nhau|khac gi|giong nhau|so voi|so sanh giua)\b/;
const PURE_GREETING_PATTERN_FOLDED =
  /^(?:xin\s+chao|chao|hello|hi|hey)(?:\s+(?:ong|ong\s+thong\s+thai|ban|co|thay|moi\s+nguoi))?(?:\s+(?:oi|a|nhe|nha))?$/;

const LEADING_WRAPPERS_ACCENTED: ReadonlyArray<RegExp> = [
  /^(?:ong\s+thông\s+thái|ong\s+thong\s+thai|ong)\s+(?:ơi|oi)[,\s]+/u,
  /^(?:cho\s+(?:em|mình|con|tôi)\s+hỏi|em\s+hỏi|em\s+muốn\s+hỏi)[,\s]+/u,
  /^(?:hãy\s+)?(?:giải\s+thích|giai\s+thich|hướng\s+dẫn|huong\s+dan|chỉ|chi|nói|noi)\s+(?:giúp\s+|cho\s+)?(?:(?:em|mình|con|tôi)\s+)?(?:biết\s+)?/u,
  /^(?:công\s+thức\s+tính|cong\s+thuc\s+tinh|công\s+thức|cong\s+thuc|cách\s+tính|cach\s+tinh|muốn\s+tính|muon\s+tinh|quy\s+tắc\s+tính|quy\s+tac\s+tinh)\s+/u,
  /^(?:làm\s+sao\s+để|lam\s+sao\s+de|làm\s+thế\s+nào\s+để|lam\s+the\s+nao\s+de|làm\s+sao|lam\s+sao)\s+/u,
];

const TRAILING_WRAPPERS_ACCENTED: ReadonlyArray<RegExp> = [
  /[\s,]+(?:tính\s+như\s+thế\s+nào|tinh\s+nhu\s+the\s+nao|tính\s+thế\s+nào|tinh\s+the\s+nao|tính\s+ra\s+sao|tinh\s+ra\s+sao|như\s+thế\s+nào|nhu\s+the\s+nao|thế\s+nào|the\s+nao|là\s+gì|la\s+gi|dùng\s+khi\s+nào|dung\s+khi\s+nao|ở\s+đâu|o\s+dau|phải\s+làm\s+sao|phai\s+lam\s+sao|giúp\s+em|giup\s+em|với\s+ạ|voi\s+a|nhé|nhe|ạ|a|nha|vậy|vay)$/u,
];

function cleanPunctuationKeepWords(text: string): string {
  return text
    .replace(/[?!;:"“”‘’()[\]{}…]+/g, ' ')
    .replace(/(^|\s)[.,/-]+(?=\s|$)/g, ' ')
    .replace(/[.,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function expandControlledAbbreviations(textAccented: string): string {
  const words = textAccented.split(' ').filter(Boolean);
  const expanded: string[] = [];
  for (const w of words) {
    const folded = foldVietnamese(w);
    // Expand abbreviation ONLY when exact standalone token matches allowlist (preserve accented words like 'cũ')
    if (folded === w && Object.prototype.hasOwnProperty.call(CONTROLLED_ABBREVIATIONS, folded)) {
      expanded.push(CONTROLLED_ABBREVIATIONS[folded]);
    } else {
      expanded.push(w);
    }
  }
  return expanded.join(' ').replace(/\s+/g, ' ').trim();
}

export function detectConceptIds(foldedText: string): string[] {
  const padded = ` ${foldedText} `;
  const found = new Set<string>();
  for (const group of MUTUALLY_EXCLUSIVE_CONCEPT_GROUPS) {
    for (const concept of group) {
      for (const pat of concept.patternsFolded) {
        if (padded.includes(` ${pat} `)) {
          found.add(concept.id);
          break;
        }
      }
    }
  }
  return Array.from(found);
}

/**
 * Returns true if the query and candidate contain strictly opposing concepts
 * inside the same mutually exclusive group with zero overlap in that group.
 */
export function hasOpposingConceptConflict(
  queryConcepts: readonly string[],
  candidateConcepts: readonly string[]
): boolean {
  if (queryConcepts.length === 0 || candidateConcepts.length === 0) {
    return false;
  }
  const qSet = new Set(queryConcepts);
  const cSet = new Set(candidateConcepts);

  for (const group of MUTUALLY_EXCLUSIVE_CONCEPT_GROUPS) {
    const qInGroup = group.filter((c) => qSet.has(c.id)).map((c) => c.id);
    if (qInGroup.length === 0) continue;

    const cInGroup = group.filter((c) => cSet.has(c.id)).map((c) => c.id);
    if (cInGroup.length === 0) continue;

    const sharesAtLeastOne = qInGroup.some((id) => cSet.has(id));
    if (!sharesAtLeastOne) {
      return true;
    }
  }
  return false;
}

export function stripPoliteWrappersSafely(
  cleanedAccented: string,
  hasNegation: boolean,
  hasComparison: boolean,
  isPureGreeting: boolean
): string {
  // Never strip greetings, negation-sensitive or comparison-sensitive queries destructively
  if (isPureGreeting) {
    return cleanedAccented;
  }

  let current = cleanedAccented;
  for (const rx of LEADING_WRAPPERS_ACCENTED) {
    const next = current.replace(rx, '').trim();
    if (next.length >= 2) {
      // Do not allow stripping if it removes a negation or comparison marker
      const nextFolded = foldVietnamese(next);
      if (hasNegation && !NEGATION_PATTERN_FOLDED.test(nextFolded)) continue;
      if (hasComparison && !COMPARISON_PATTERN_FOLDED.test(nextFolded)) continue;
      current = next;
    }
  }

  // Apply trailing wrapper stripping at most twice (e.g., "... tính thế nào ạ" -> "... tính thế nào" -> "...")
  for (let pass = 0; pass < 2; pass += 1) {
    let changed = false;
    for (const rx of TRAILING_WRAPPERS_ACCENTED) {
      const next = current.replace(rx, '').trim();
      if (next !== current && next.length >= 2) {
        const nextFolded = foldVietnamese(next);
        if (hasNegation && !NEGATION_PATTERN_FOLDED.test(nextFolded)) continue;
        if (hasComparison && !COMPARISON_PATTERN_FOLDED.test(nextFolded)) continue;
        current = next;
        changed = true;
      }
    }
    if (!changed) break;
  }

  return current.replace(/\s+/g, ' ').trim();
}

export function normalizeVietnameseQuery(rawInput: string): NormalizedVietnameseQuery {
  const rawTrimmed = typeof rawInput === 'string' ? rawInput.normalize('NFC').trim() : '';
  const nfcLower = rawTrimmed.toLocaleLowerCase('vi-VN').replace(/\s+/g, ' ').trim();
  const cleanedRaw = cleanPunctuationKeepWords(nfcLower);
  const expandedAccented = expandControlledAbbreviations(cleanedRaw);
  const cleanedFolded = foldVietnamese(expandedAccented);

  const hasNegation = NEGATION_PATTERN_FOLDED.test(cleanedFolded);
  const hasComparison = COMPARISON_PATTERN_FOLDED.test(cleanedFolded);
  const isPureGreeting = PURE_GREETING_PATTERN_FOLDED.test(cleanedFolded);

  const coreAccented = stripPoliteWrappersSafely(
    expandedAccented,
    hasNegation,
    hasComparison,
    isPureGreeting
  );
  const coreFolded = foldVietnamese(coreAccented);

  const tokensAccented = coreAccented.split(' ').filter(Boolean);
  const tokensFolded = coreFolded.split(' ').filter(Boolean);

  const meaningfulTokensAccented: string[] = [];
  const meaningfulTokensFolded: string[] = [];
  for (let i = 0; i < tokensFolded.length; i += 1) {
    const f = tokensFolded[i];
    if (!STOPWORDS_FOLDED.has(f) || hasNegation && (f === 'khong' || f === 'chua' || f === 'dung')) {
      meaningfulTokensAccented.push(tokensAccented[i] ?? f);
      meaningfulTokensFolded.push(f);
    }
  }

  const isMostlyUnaccented =
    cleanedRaw.length > 0 && !VIETNAMESE_DIACRITIC_REGEX.test(cleanedRaw);

  const detectedConcepts = Array.from(
    new Set([
      ...detectConceptIds(cleanedFolded),
      ...detectConceptIds(collapseStutterInFoldedPhrase(cleanedFolded)),
    ])
  );

  return {
    rawTrimmed,
    nfcLower,
    cleanedAccented: expandedAccented,
    cleanedFolded,
    coreAccented,
    coreFolded,
    tokensAccented,
    tokensFolded,
    meaningfulTokensAccented,
    meaningfulTokensFolded,
    isMostlyUnaccented,
    hasNegation,
    hasComparison,
    isPureGreeting,
    detectedConcepts,
  };
}

/**
 * Collapses accidental single-keystroke stutters in folded Vietnamese tokens:
 * - Doubled consonants (Vietnamese orthography has ZERO double consonants, e.g. "nhatt" -> "nhat", "congg" -> "cong")
 * - Trailing doubled non-uu vowels (e.g. "soo" -> "so"; excludes "uu" because "lưu"/"cứu"/"sưu" fold to "luu"/"cuu"/"suu")
 */
export function collapseVietnameseKeyboardStutter(foldedToken: string): string {
  if (foldedToken.length < 3) return foldedToken;
  let collapsed = foldedToken.replace(/([bcdfghjklmnpqrstvwxz])\1+/g, '$1');
  collapsed = collapsed.replace(/([aeioy])\1+$/g, '$1');
  return collapsed;
}

export function collapseStutterInFoldedPhrase(foldedText: string): string {
  return foldedText
    .split(' ')
    .filter(Boolean)
    .map((tok) => collapseVietnameseKeyboardStutter(tok))
    .join(' ');
}

/**
 * Bounded Levenshtein edit distance (<= 1) strictly for words of length >= 5,
 * plus exact Vietnamese keyboard-stutter collapse (e.g. "nhatt" -> "nhat", "soo" -> "so")
 * without confusing distinct short words (e.g. "chu" vs "cho", "luu" vs "lu").
 */
export function isLightTypoMatch(wordA: string, wordB: string): boolean {
  if (wordA === wordB) return true;
  if (
    wordA.length >= 2 &&
    wordB.length >= 2 &&
    Math.abs(wordA.length - wordB.length) === 1 &&
    collapseVietnameseKeyboardStutter(wordA) === collapseVietnameseKeyboardStutter(wordB)
  ) {
    return true;
  }
  if (wordA.length < 5 || wordB.length < 5) return false;
  const lenDiff = Math.abs(wordA.length - wordB.length);
  if (lenDiff > 1) return false;

  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < wordA.length && j < wordB.length) {
    if (wordA[i] === wordB[j]) {
      i += 1;
      j += 1;
    } else {
      edits += 1;
      if (edits > 1) return false;
      if (wordA.length > wordB.length) {
        i += 1;
      } else if (wordB.length > wordA.length) {
        j += 1;
      } else {
        i += 1;
        j += 1;
      }
    }
  }
  if (i < wordA.length || j < wordB.length) {
    edits += 1;
  }
  return edits <= 1;
}

export function expandSynonymPhrasesFolded(foldedText: string): string[] {
  const results = new Set<string>([foldedText]);
  const padded = ` ${foldedText} `;
  for (const group of CONTROLLED_SYNONYM_GROUPS) {
    for (const phrase of group) {
      if (padded.includes(` ${phrase} `)) {
        for (const alt of group) {
          if (alt !== phrase) {
            results.add(padded.replace(` ${phrase} `, ` ${alt} `).trim());
          }
        }
      }
    }
  }
  return Array.from(results);
}
