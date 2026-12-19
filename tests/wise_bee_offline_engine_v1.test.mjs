// tests/wise_bee_offline_engine_v1.test.mjs
// Wise Bee Offline Knowledge Assistant V1 (Phase 2) — Pure Offline Engine Test Suite & 124-Question Benchmark
// STRICTLY OFFLINE: globalThis.fetch is poisoned to throw on ANY network call. Zero AI APIs.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  expandControlledAbbreviations,
  foldVietnamese,
  hasOpposingConceptConflict,
  isLightTypoMatch,
  normalizeVietnameseQuery,
} from '../supabase/functions/wise-bee-knowledge/vietnameseNlp.ts';
import {
  MAX_OFFLINE_RAW_BODY_BYTES,
  sanitizeOfflineOutput,
  validateOfflineInput,
} from '../supabase/functions/wise-bee-knowledge/guardrails.ts';
import {
  findAmbiguousThousandSeparator,
  trySolveElementaryMath,
} from '../supabase/functions/wise-bee-knowledge/safeMathEngine.ts';
import {
  answerOfflineKnowledgeQuery,
  DEFAULT_MATCH_THRESHOLDS,
} from '../supabase/functions/wise-bee-knowledge/knowledgeMatcher.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const OFFLINE_DIR = path.join(REPO_ROOT, 'supabase', 'functions', 'wise-bee-knowledge');

// ============================================================================
// 50 SEED KNOWLEDGE ENTRIES (ALL STATUS = 'draft' — UNAPPROVED DRAFT CANDIDATES)
// 20 Math + 15 Vietnamese (VIET-15 fixed: removed "câu ghép") + 10 General/Study + 5 Website Guides
// ============================================================================
const ALL_ROLES = Object.freeze(['student', 'teacher', 'admin']);

export const DRAFT_SEED_ENTRIES_50 = Object.freeze([
  // --- 20 MATH ENTRIES ---
  {
    knowledgeCode: 'MATH-01',
    subject: 'toan',
    gradeLevel: 1,
    topic: 'Cộng trong phạm vi 10',
    lessonCode: 'math-g1-add-10',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Cách cộng hai số trong phạm vi 10?',
    questionVariants: ['cộng trong phạm vi 10', 'làm phép cộng lớp 1', 'phép cộng trong phạm vi 10'],
    keywords: ['phép cộng', 'cộng', 'phạm vi 10', 'gộp số', 'đếm thêm'],
    answerMarkdown: 'Để cộng hai số trong phạm vi 10, em giữ số lớn hơn rồi đếm thêm số đơn vị của số còn lại. Ví dụ `5 + 3`: đếm thêm 3 bước từ 5 (6, 7, 8) được **8**.',
    studyHint: 'Thử đếm thêm bằng que tính với `6 + 2` nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 1 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-02',
    subject: 'toan',
    gradeLevel: 1,
    topic: 'Trừ trong phạm vi 10',
    lessonCode: 'math-g1-sub-10',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Cách trừ hai số trong phạm vi 10?',
    questionVariants: ['trừ trong phạm vi 10', 'làm phép trừ lớp 1', 'phép trừ trong phạm vi 10'],
    keywords: ['phép trừ', 'trừ', 'phạm vi 10', 'bớt đi', 'đếm lùi'],
    answerMarkdown: 'Phép trừ là bớt đi một phần. Em bắt đầu từ số bị trừ rồi đếm lùi số bước bằng số trừ. Ví dụ `9 - 2`: đếm lùi 2 bước (8, 7) được **7**.',
    studyHint: 'Kiểm tra ngược lại bằng phép cộng: `7 + 2 = 9`!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 1 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-03',
    subject: 'toan',
    gradeLevel: 2,
    topic: 'Bản chất phép nhân',
    lessonCode: 'math-g2-mul',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Phép nhân là gì và cách hiểu phép nhân?',
    questionVariants: ['phép nhân lớp 2', 'giải thích phép nhân', 'phép nhân là gì'],
    keywords: ['phép nhân', 'số hạng bằng nhau', 'nhân'],
    answerMarkdown: 'Phép nhân là cách viết gọn của phép cộng các số hạng bằng nhau. Ví dụ `2 + 2 + 2 = 6` có 3 số 2 nên viết gọn là **`2 × 3 = 6`**.',
    studyHint: 'Hãy viết tổng `5 + 5 + 5 + 5` thành phép nhân xem nào!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 2 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-04',
    subject: 'toan',
    gradeLevel: 2,
    topic: 'Bản chất phép chia',
    lessonCode: 'math-g2-div',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Phép chia là gì và liên hệ gì với phép nhân?',
    questionVariants: ['giải thích phép chia', 'phép chia lớp 2', 'phép chia là gì'],
    keywords: ['phép chia', 'chia đều', 'bảng chia'],
    answerMarkdown: 'Phép chia là chia đều một lượng thành các phần bằng nhau và là phép tính ngược của phép nhân. Vì `3 × 4 = 12` nên **`12 : 3 = 4`**.',
    studyHint: 'Muốn tìm `15 : 3`, em hãy nhớ lại 3 nhân mấy bằng 15 nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 2 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-05',
    subject: 'toan',
    gradeLevel: 3,
    topic: 'Thứ tự thực hiện phép tính',
    lessonCode: 'math-g3-order-ops',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Thứ tự thực hiện phép tính trong biểu thức là gì?',
    questionVariants: ['tính giá trị biểu thức', 'nhân chia trước cộng trừ sau', 'quy tắc tính biểu thức'],
    keywords: ['thứ tự thực hiện phép tính', 'giá trị biểu thức', 'dấu ngoặc', 'nhân chia trước'],
    answerMarkdown: '1. Có ngoặc `(...)`: tính trong ngoặc trước. 2. Không có ngoặc: làm **nhân, chia trước; cộng, trừ sau**. 3. Chỉ có cộng trừ (hoặc nhân chia): tính từ **trái sang phải**.',
    studyHint: 'Với `10 + 4 × 2`, em nhớ làm `4 × 2` trước nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 3 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-06',
    subject: 'toan',
    gradeLevel: 3,
    topic: 'Chu vi hình chữ nhật',
    lessonCode: 'math-g3-rect-perimeter',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Chu vi hình chữ nhật tính thế nào?',
    questionVariants: ['công thức chu vi hình chữ nhật', 'cách tính chu vi hình chữ nhật', 'cv hcn', 'chu vi hinh chu nhat'],
    keywords: ['chu vi hình chữ nhật', 'chu vi', 'hình chữ nhật', 'chiều dài', 'chiều rộng'],
    answerMarkdown: 'Muốn tính **chu vi hình chữ nhật**, ta lấy **(chiều dài + chiều rộng) × 2** (cùng đơn vị đo). Ví dụ: dài 8 cm, rộng 4 cm → `(8 + 4) × 2 = 24 cm`.',
    studyHint: 'Luôn kiểm tra xem chiều dài và chiều rộng đã cùng đơn vị đo chưa nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 3 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-07',
    subject: 'toan',
    gradeLevel: 3,
    topic: 'Diện tích hình chữ nhật',
    lessonCode: 'math-g3-rect-area',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Diện tích hình chữ nhật tính thế nào?',
    questionVariants: ['công thức diện tích hình chữ nhật', 'cách tính diện tích hình chữ nhật', 'dt hcn', 'dien tich hinh chu nhat'],
    keywords: ['diện tích hình chữ nhật', 'diện tích', 'hình chữ nhật', 'chiều dài', 'chiều rộng'],
    answerMarkdown: 'Muốn tính **diện tích hình chữ nhật**, ta lấy **chiều dài × chiều rộng** (cùng đơn vị đo). Ví dụ: `8 × 4 = 32 cm²`.',
    studyHint: 'Phân biệt kỹ: chu vi là cộng rồi nhân 2; diện tích là dài nhân rộng!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 3 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-08',
    subject: 'toan',
    gradeLevel: 3,
    topic: 'Chu vi hình vuông',
    lessonCode: 'math-g3-square-perimeter',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Chu vi hình vuông tính thế nào?',
    questionVariants: ['công thức chu vi hình vuông', 'cách tính chu vi hình vuông', 'cv hv'],
    keywords: ['chu vi hình vuông', 'chu vi', 'hình vuông', 'cạnh'],
    answerMarkdown: 'Hình vuông có 4 cạnh bằng nhau. Muốn tính **chu vi hình vuông**, ta lấy **độ dài một cạnh × 4**. Ví dụ: cạnh 5 cm → `5 × 4 = 20 cm`.',
    studyHint: 'Nếu biết chu vi hình vuông, muốn tìm 1 cạnh em lấy chu vi chia 4 nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 3 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-09',
    subject: 'toan',
    gradeLevel: 3,
    topic: 'Diện tích hình vuông',
    lessonCode: 'math-g3-square-area',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Diện tích hình vuông tính thế nào?',
    questionVariants: ['công thức diện tích hình vuông', 'cách tính diện tích hình vuông', 'dt hv'],
    keywords: ['diện tích hình vuông', 'diện tích', 'hình vuông', 'cạnh'],
    answerMarkdown: 'Muốn tính **diện tích hình vuông**, ta lấy **độ dài một cạnh nhân với chính nó** (`cạnh × cạnh`). Ví dụ: cạnh 5 cm → `5 × 5 = 25 cm²`.',
    studyHint: 'Đừng nhầm với chu vi (`cạnh × 4`) nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 3 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-10',
    subject: 'toan',
    gradeLevel: 4,
    topic: 'Khái niệm phân số',
    lessonCode: 'math-g4-fraction-intro',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Phân số gồm những phần nào và có ý nghĩa gì?',
    questionVariants: ['tử số mẫu số là gì', 'khái niệm phân số', 'phân số là gì'],
    keywords: ['phân số', 'tử số', 'mẫu số', 'khái niệm phân số'],
    answerMarkdown: 'Phân số viết dạng `a/b` (`b ≠ 0`). **Mẫu số `b`** cho biết hình được chia thành bao nhiêu phần bằng nhau; **tử số `a`** cho biết số phần được lấy.',
    studyHint: 'Nhớ kỹ: mẫu số luôn phải khác 0 nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 4 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-11',
    subject: 'toan',
    gradeLevel: 4,
    topic: 'Rút gọn phân số',
    lessonCode: 'math-g4-fraction-simplify',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Cách rút gọn phân số?',
    questionVariants: ['làm sao rút gọn phân số', 'phân số tối giản', 'rút gọn phân số thế nào'],
    keywords: ['rút gọn phân số', 'phân số tối giản', 'chia hết'],
    answerMarkdown: 'Tìm một số tự nhiên lớn hơn 1 mà cả tử số và mẫu số đều chia hết, rồi **chia cả tử và mẫu cho số đó** đến khi tối giản. Ví dụ: `6/8 = 3/4`.',
    studyHint: 'Hãy kiểm tra dấu hiệu chia hết cho 2, 3, 5 trước tiên!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 4 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-12',
    subject: 'toan',
    gradeLevel: 4,
    topic: 'Cộng trừ phân số',
    lessonCode: 'math-g4-fraction-add-sub',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Cách cộng và trừ hai phân số?',
    questionVariants: ['cộng hai phân số khác mẫu', 'trừ phân số', 'cộng trừ phân số'],
    keywords: ['cộng phân số', 'trừ phân số', 'quy đồng mẫu số'],
    answerMarkdown: '**Cùng mẫu số:** cộng (hoặc trừ) hai tử số và giữ nguyên mẫu số. **Khác mẫu số:** quy đồng để hai phân số cùng mẫu số trước rồi mới cộng (hoặc trừ) tử số.',
    studyHint: 'Sau khi tính xong, thử xem kết quả có rút gọn được nữa không nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 4 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-13',
    subject: 'toan',
    gradeLevel: 4,
    topic: 'Nhân chia phân số',
    lessonCode: 'math-g4-fraction-mul-div',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Cách nhân và chia hai phân số?',
    questionVariants: ['nhân phân số', 'chia phân số đảo ngược', 'nhân chia phân số'],
    keywords: ['nhân phân số', 'chia phân số', 'phân số đảo ngược'],
    answerMarkdown: '**Phép nhân:** lấy tử nhân tử, mẫu nhân mẫu. **Phép chia:** lấy phân số thứ nhất **nhân với phân số thứ hai đảo ngược**. Ví dụ: `2/3 : 4/5 = 2/3 × 5/4 = 5/6`.',
    studyHint: 'Nhớ chỉ đảo ngược phân số đứng sau dấu chia thôi nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 4 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-14',
    subject: 'toan',
    gradeLevel: 4,
    topic: 'Trung bình cộng',
    lessonCode: 'math-g4-average',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Cách tìm số trung bình cộng của nhiều số?',
    questionVariants: ['công thức trung bình cộng', 'tìm tbc', 'trung bình cộng tính thế nào'],
    keywords: ['trung bình cộng', 'số các số hạng', 'tổng các số'],
    answerMarkdown: 'Muốn tìm **trung bình cộng** của nhiều số, ta tính **tổng các số đó rồi chia cho số các số hạng**. Ví dụ trung bình cộng của 4, 6, 8 là `(4 + 6 + 8) : 3 = 6`.',
    studyHint: 'Đếm kỹ xem đề bài cho mấy số hạng để chia cho đúng nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 4 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-15',
    subject: 'toan',
    gradeLevel: 4,
    topic: 'Toán Tổng – Hiệu',
    lessonCode: 'math-g4-sum-diff',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Cách giải bài toán tìm hai số khi biết tổng và hiệu?',
    questionVariants: ['công thức tổng hiệu', 'tìm số lớn số bé khi biết tổng và hiệu', 'toán tổng hiệu'],
    keywords: ['tổng và hiệu', 'tổng hiệu', 'số lớn', 'số bé'],
    answerMarkdown: '**Số lớn = `(Tổng + Hiệu) : 2`**, **Số bé = `(Tổng - Hiệu) : 2`**. Khi tìm được một số rồi, em có thể lấy `Tổng - số vừa tìm` để ra số còn lại.',
    studyHint: 'Luôn thử lại xem 2 số tìm được có đúng tổng và hiệu đề bài cho không!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 4 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-16',
    subject: 'toan',
    gradeLevel: 4,
    topic: 'Diện tích hình bình hành và hình thoi',
    lessonCode: 'math-g4-para-rhombus',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Công thức tính diện tích hình bình hành và hình thoi?',
    questionVariants: ['diện tích hình bình hành', 'diện tích hình thoi', 'dt hbh'],
    keywords: ['diện tích hình bình hành', 'diện tích hình thoi', 'đường chéo', 'độ dài đáy'],
    answerMarkdown: '**Diện tích hình bình hành** = `độ dài đáy × chiều cao` (cùng đơn vị đo). **Diện tích hình thoi** = `(tích độ dài hai đường chéo) : 2`.',
    studyHint: 'Hình thoi có chia 2, còn hình bình hành không chia 2 nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 4 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-17',
    subject: 'toan',
    gradeLevel: 5,
    topic: 'Phép tính số thập phân',
    lessonCode: 'math-g5-decimals',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Cách cộng, trừ và nhân số thập phân?',
    questionVariants: ['phép tính số thập phân', 'đặt tính thẳng dấu phẩy', 'cộng trừ số thập phân'],
    keywords: ['số thập phân', 'dấu phẩy', 'đặt tính thẳng dấu phẩy'],
    answerMarkdown: '**Cộng/Trừ:** đặt tính sao cho các **dấu phẩy thẳng cột** nhau rồi tính như số tự nhiên. **Nhân:** nhân như số tự nhiên rồi đếm tổng số chữ số phần thập phân của cả 2 thừa số để tách dấu phẩy ở tích.',
    studyHint: 'Khi trừ `5 - 1,25`, em có thể viết `5` thành `5,00` cho dễ đặt tính!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 5 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-18',
    subject: 'toan',
    gradeLevel: 5,
    topic: 'Diện tích hình tam giác',
    lessonCode: 'math-g5-triangle-area',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Cách tính diện tích hình tam giác?',
    questionVariants: ['công thức diện tích tam giác', 'diện tích hình tam giác', 'dt htg'],
    keywords: ['diện tích hình tam giác', 'hình tam giác', 'độ dài đáy', 'chiều cao'],
    answerMarkdown: 'Muốn tính **diện tích hình tam giác**, ta lấy **độ dài đáy × chiều cao rồi chia cho 2** (cùng đơn vị đo): `S = (a × h) : 2`.',
    studyHint: 'Đừng quên bước **chia 2** ở cuối công thức nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 5 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-19',
    subject: 'toan',
    gradeLevel: 5,
    topic: 'Chu vi và diện tích hình tròn',
    lessonCode: 'math-g5-circle',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Cách tính chu vi và diện tích hình tròn?',
    questionVariants: ['công thức hình tròn', 'chu vi hình tròn', 'diện tích hình tròn'],
    keywords: ['hình tròn', 'chu vi hình tròn', 'diện tích hình tròn', 'bán kính', 'đường kính', '3,14'],
    answerMarkdown: 'Với bán kính `r` và đường kính `d = r × 2`: **Chu vi** `C = d × 3,14 = r × 2 × 3,14`. **Diện tích** `S = r × r × 3,14`.',
    studyHint: 'Nếu đề bài cho đường kính `d`, muốn tính diện tích em nhớ tìm bán kính `r = d : 2` trước!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 5 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'MATH-20',
    subject: 'toan',
    gradeLevel: 5,
    topic: 'Toán chuyển động đều',
    lessonCode: 'math-g5-motion',
    targetRoles: ALL_ROLES,
    intentType: 'formula',
    canonicalQuestion: 'Công thức vận tốc, quãng đường, thời gian là gì?',
    questionVariants: ['công thức v s t', 'tính vận tốc quãng đường thời gian', 'toán chuyển động đều'],
    keywords: ['vận tốc', 'quãng đường', 'thời gian', 'chuyển động đều'],
    answerMarkdown: 'Gọi quãng đường là `s`, vận tốc là `v`, thời gian là `t`: **`v = s : t`**, **`s = v × t`**, **`t = s : v`**. Luôn đổi đơn vị cho đồng bộ (`km`, `giờ`, `km/giờ`).',
    studyHint: 'Nhớ cách đổi nhanh: `30 phút = 0,5 giờ`, `15 phút = 0,25 giờ`!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 5 (Chưa duyệt)',
    status: 'draft',
  },

  // --- 15 VIETNAMESE ENTRIES (VIET-15 FIXED: strictly descriptive essay structure, no "câu ghép") ---
  {
    knowledgeCode: 'VIET-01',
    subject: 'tieng-viet',
    gradeLevel: 1,
    topic: 'Quy tắc chính tả c và k',
    lessonCode: 'viet-g1-spelling-ck',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Khi nào viết chữ k, khi nào viết chữ c?',
    questionVariants: ['quy tắc c k', 'viết chữ k với nguyên âm nào', 'chính tả c và k'],
    keywords: ['chính tả c k', 'chữ c', 'chữ k', 'nguyên âm i e ê'],
    answerMarkdown: 'Chữ **`k`** chỉ đứng trước 3 nguyên âm **`i, e, ê`** (VD: *kính, kẻ, kể*). Trước các nguyên âm còn lại (`a, ă, â, o, ô, ơ, u, ư`), ta viết chữ **`c`** (VD: *cá, cô, cú*).',
    studyHint: 'Mẹo nhớ nhanh: "K đi với I, E, Ê"!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 1 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-02',
    subject: 'tieng-viet',
    gradeLevel: 1,
    topic: 'Quy tắc chính tả g/gh và ng/ngh',
    lessonCode: 'viet-g1-spelling-gh',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Khi nào viết gh, ngh và khi nào viết g, ng?',
    questionVariants: ['quy tắc g gh ng ngh', 'luật chính tả gh ngh', 'khi nào viết gh'],
    keywords: ['chính tả gh ngh', 'g gh', 'ng ngh', 'gh', 'ngh'],
    answerMarkdown: 'Giống quy tắc chữ `k`: **`gh`** và **`ngh`** chỉ đứng trước **`i, e, ê`** (VD: *ghi, ghế, nghĩ, nghe*). Trước các nguyên âm còn lại viết **`g`**, **`ng`** (VD: *gà, ngô*).',
    studyHint: 'Gộp chung mẹo: `k, gh, ngh` đều chỉ đứng trước `i, e, ê`!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 1 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-03',
    subject: 'tieng-viet',
    gradeLevel: 2,
    topic: 'Dấu câu cơ bản',
    lessonCode: 'viet-g2-punctuation',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Khi nào dùng dấu chấm, dấu chấm hỏi và dấu chấm than?',
    questionVariants: ['cách dùng dấu câu', 'dấu chấm hỏi dùng khi nào', 'dấu chấm than dùng khi nào'],
    keywords: ['dấu câu', 'dấu chấm', 'dấu chấm hỏi', 'dấu chấm than'],
    answerMarkdown: '**Dấu chấm (`.`)** đặt cuối câu kể. **Dấu chấm hỏi (`?`)** đặt cuối câu hỏi. **Dấu chấm than (`!`)** đặt cuối câu cảm thán hoặc câu cầu khiến.',
    studyHint: 'Đọc to câu vừa viết: nếu giọng đi lên để hỏi thì đặt dấu `?` nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 2 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-04',
    subject: 'tieng-viet',
    gradeLevel: 2,
    topic: 'Kiểu câu Ai là gì',
    lessonCode: 'viet-g2-ai-la-gi',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Cách nhận biết và đặt câu kiểu Ai là gì?',
    questionVariants: ['câu ai là gì', 'đặt câu ai là gì', 'kiểu câu ai là gì'],
    keywords: ['ai là gì', 'câu giới thiệu', 'nhận định'],
    answerMarkdown: 'Câu kiểu **Ai là gì?** dùng để giới thiệu hoặc nêu nhận định về người/vật, thường có từ **`là`** nối hai bộ phận. Ví dụ: *"Bạn Minh **là** lớp trưởng lớp em."*',
    studyHint: 'Em thử đặt một câu giới thiệu nghề nghiệp của bố hoặc mẹ nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 2 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-05',
    subject: 'tieng-viet',
    gradeLevel: 2,
    topic: 'Kiểu câu Ai làm gì',
    lessonCode: 'viet-g2-ai-lam-gi',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Cách nhận biết và đặt câu kiểu Ai làm gì?',
    questionVariants: ['câu ai làm gì', 'đặt câu ai làm gì', 'kiểu câu ai làm gì'],
    keywords: ['ai làm gì', 'hoạt động', 'kể hoạt động'],
    answerMarkdown: 'Câu kiểu **Ai làm gì?** dùng để kể về **hoạt động** của người, con vật hoặc đồ vật. Ví dụ: *"Các bạn học sinh đang chăm chú đọc sách."*',
    studyHint: 'Chọn một nhân vật rồi trả lời câu hỏi: nhân vật ấy đang làm việc gì?',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 2 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-06',
    subject: 'tieng-viet',
    gradeLevel: 2,
    topic: 'Kiểu câu Ai thế nào',
    lessonCode: 'viet-g2-ai-the-nao',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Cách nhận biết và đặt câu kiểu Ai thế nào?',
    questionVariants: ['câu ai thế nào', 'đặt câu ai thế nào', 'kiểu câu ai thế nào'],
    keywords: ['ai thế nào', 'miêu tả đặc điểm', 'trạng thái'],
    answerMarkdown: 'Câu kiểu **Ai thế nào?** dùng để miêu tả **đặc điểm, tính chất hoặc trạng thái** của sự vật. Ví dụ: *"Bông hoa phượng đỏ rực dưới nắng hè."*',
    studyHint: 'Em hãy chọn một đồ vật trên bàn học và miêu tả màu sắc của nó nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 2 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-07',
    subject: 'tieng-viet',
    gradeLevel: 3,
    topic: 'Biện pháp so sánh',
    lessonCode: 'viet-g3-simile',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Biện pháp so sánh trong Tiếng Việt là gì?',
    questionVariants: ['câu có hình ảnh so sánh', 'từ so sánh', 'biện pháp so sánh'],
    keywords: ['biện pháp so sánh', 'so sánh', 'từ so sánh', 'tựa như'],
    answerMarkdown: '**So sánh** là đối chiếu hai sự vật có nét giống nhau để câu văn thêm sinh động, thường dùng từ **`như, là, tựa như, giống như`**. Ví dụ: *"Mặt trời tròn **như** quả cầu lửa."*',
    studyHint: 'Thử tìm xem giọt sương buổi sáng trông giống vật gì lấp lánh nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 3 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-08',
    subject: 'tieng-viet',
    gradeLevel: 3,
    topic: 'Biện pháp nhân hóa',
    lessonCode: 'viet-g3-personification',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Biện pháp nhân hóa là gì?',
    questionVariants: ['nhân hóa là gì', 'ví dụ nhân hóa', 'biện pháp nhân hóa'],
    keywords: ['biện pháp nhân hóa', 'nhân hóa', 'gọi như người', 'tả như người'],
    answerMarkdown: '**Nhân hóa** là gọi hoặc tả con vật, cây cối, đồ vật bằng từ ngữ vốn dùng cho con người (*chị, bác, cười, vẫy tay, thì thầm*). Ví dụ: *"Chị gió thì thầm cùng hàng cây."*',
    studyHint: 'Thay vì viết "Gió thổi", em thử nhân hóa để câu văn sinh động hơn nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 3 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-09',
    subject: 'tieng-viet',
    gradeLevel: 4,
    topic: 'Danh từ',
    lessonCode: 'viet-g4-noun',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Danh từ là gì?',
    questionVariants: ['khái niệm danh từ', 'danh từ chung danh từ riêng', 'tìm danh từ'],
    keywords: ['danh từ', 'danh từ chung', 'danh từ riêng', 'chỉ sự vật'],
    answerMarkdown: '**Danh từ** là từ chỉ sự vật (người, vật, hiện tượng, khái niệm, đơn vị). Gồm **danh từ chung** (*sông, học sinh*) và **danh từ riêng** chỉ tên riêng phải viết hoa (*Hà Nội*).',
    studyHint: 'Nhớ viết hoa chữ cái đầu mỗi tiếng của tên riêng tiếng Việt nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 4 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-10',
    subject: 'tieng-viet',
    gradeLevel: 4,
    topic: 'Động từ',
    lessonCode: 'viet-g4-verb',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Động từ là gì?',
    questionVariants: ['khái niệm động từ', 'tìm động từ trong câu', 'ví dụ động từ'],
    keywords: ['động từ', 'từ chỉ hoạt động', 'từ chỉ trạng thái'],
    answerMarkdown: '**Động từ** là từ chỉ **hoạt động** (*chạy, đọc, viết, học*) hoặc **trạng thái** (*vui, lo lắng, ngủ, thức*) của sự vật.',
    studyHint: 'Mẹo kiểm tra: thử ghép từ *hãy, đừng, chớ, đang* vào trước từ đó xem có hợp nghĩa không nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 4 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-11',
    subject: 'tieng-viet',
    gradeLevel: 4,
    topic: 'Tính từ',
    lessonCode: 'viet-g4-adjective',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Tính từ là gì?',
    questionVariants: ['khái niệm tính từ', 'ví dụ tính từ', 'tìm tính từ trong câu'],
    keywords: ['tính từ', 'từ chỉ đặc điểm', 'tính chất'],
    answerMarkdown: '**Tính từ** là từ miêu tả **đặc điểm hoặc tính chất** của sự vật, hoạt động, trạng thái (*xanh biếc, chăm chỉ, nhanh nhẹn, ngọt ngào*).',
    studyHint: 'Mẹo kiểm tra: nhiều tính từ có thể kết hợp với *rất, hơi, quá, lắm*!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 4 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-12',
    subject: 'tieng-viet',
    gradeLevel: 4,
    topic: 'Chủ ngữ và Vị ngữ',
    lessonCode: 'viet-g4-subject-predicate',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Cách xác định chủ ngữ và vị ngữ trong câu?',
    questionVariants: ['tìm chủ ngữ vị ngữ', 'thành phần chính của câu', 'chủ ngữ vị ngữ là gì'],
    keywords: ['chủ ngữ', 'vị ngữ', 'thành phần chính'],
    answerMarkdown: 'Câu đơn có 2 thành phần chính: **Chủ ngữ** trả lời *Ai? Con gì? Cái gì?*; **Vị ngữ** trả lời *Là gì? Làm gì? Thế nào?*.',
    studyHint: 'Đặt câu hỏi đúng vào câu cần phân tích sẽ tách được ranh giới Chủ ngữ – Vị ngữ ngay!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 4 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-13',
    subject: 'tieng-viet',
    gradeLevel: 4,
    topic: 'Trạng ngữ',
    lessonCode: 'viet-g4-adverbial',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Trạng ngữ trong câu là gì?',
    questionVariants: ['trạng ngữ chỉ thời gian nơi chốn', 'thành phần phụ trạng ngữ', 'tìm trạng ngữ'],
    keywords: ['trạng ngữ', 'thành phần phụ', 'thời gian', 'nơi chốn'],
    answerMarkdown: '**Trạng ngữ** là thành phần phụ bổ sung thông tin về thời gian (*Khi nào?*), nơi chốn (*Ở đâu?*), nguyên nhân (*Vì sao?*), mục đích (*Để làm gì?*), thường đứng đầu câu và ngăn bằng dấu phẩy.',
    studyHint: 'Ví dụ: *"Buổi sáng, chim hót vang."* → *"Buổi sáng"* là trạng ngữ chỉ thời gian.',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 4 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-14',
    subject: 'tieng-viet',
    gradeLevel: 5,
    topic: 'Từ đồng nghĩa và từ trái nghĩa',
    lessonCode: 'viet-g5-syn-ant',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Phân biệt từ đồng nghĩa và từ trái nghĩa?',
    questionVariants: ['từ đồng nghĩa là gì', 'từ trái nghĩa là gì', 'đồng nghĩa trái nghĩa'],
    keywords: ['từ đồng nghĩa', 'từ trái nghĩa', 'nghĩa giống nhau', 'nghĩa trái ngược'],
    answerMarkdown: '**Từ đồng nghĩa** là các từ có nghĩa giống nhau hoặc gần giống nhau (*chăm chỉ – siêng năng*). **Từ trái nghĩa** là các từ có nghĩa trái ngược nhau (*cao – thấp, chăm chỉ – lười biếng*).',
    studyHint: 'Hãy chọn từ đồng nghĩa phù hợp với sắc thái câu văn nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 5 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'VIET-15',
    subject: 'tieng-viet',
    gradeLevel: 5,
    topic: 'Bố cục bài văn miêu tả',
    lessonCode: 'viet-g5-descriptive-essay',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Bố cục 3 phần của một bài văn miêu tả gồm những gì?',
    questionVariants: ['dàn ý bài văn miêu tả', 'mở bài thân bài kết bài', 'cấu tạo bài văn miêu tả'],
    keywords: ['bố cục bài văn', 'mở bài', 'thân bài', 'kết bài', 'bài văn miêu tả'],
    answerMarkdown: 'Một bài văn miêu tả gồm 3 phần: **1. Mở bài** (giới thiệu đối tượng), **2. Thân bài** (tả bao quát rồi tả chi tiết đặc điểm nổi bật, hoạt động), **3. Kết bài** (nêu cảm nghĩ của em).',
    studyHint: 'Trước khi viết, hãy lập dàn ý ngắn 3–4 gạch đầu dòng để không bị sót ý!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 5 (Chưa duyệt)',
    status: 'draft',
  },

  // --- 10 GENERAL / GREETING / STUDY SKILLS ---
  {
    knowledgeCode: 'GEN-01',
    subject: 'ky-nang-hoc-tap',
    gradeLevel: 0,
    topic: 'Chào hỏi Ong Thông Thái',
    lessonCode: 'gen-greeting',
    targetRoles: ALL_ROLES,
    intentType: 'greeting',
    canonicalQuestion: 'Xin chào Ong Thông Thái',
    questionVariants: ['chào ong', 'hello ong', 'hi ong', 'xin chào', 'chào bạn'],
    keywords: ['xin chào', 'chào ong', 'hello', 'hi'],
    answerMarkdown: 'Chào em! 🐝 Mình là **Ong Thông Thái (Trợ lý kiến thức Offline)**. Mình sẵn sàng gợi ý quy tắc Toán, Tiếng Việt, kỹ năng học tập và hướng dẫn dùng trang Học Vui. Em muốn hỏi bài nào hôm nay?',
    studyHint: 'Em có thể gõ tên công thức hoặc quy tắc muốn ôn nhé!',
    sourceCitation: 'DRAFT_SEED • Nội bộ Học Vui (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'GEN-02',
    subject: 'ky-nang-hoc-tap',
    gradeLevel: 0,
    topic: 'Giới thiệu chế độ Offline',
    lessonCode: 'gen-about-offline',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Ong Thông Thái có thể giúp em những gì?',
    questionVariants: ['ong làm được gì', 'bạn là ai', 'chế độ offline là gì'],
    keywords: ['giúp gì', 'chức năng', 'chế độ offline', 'ong thông thái'],
    answerMarkdown: 'Mình tra cứu **kho tri thức đã được Thầy Cô phê duyệt** (Toán, Tiếng Việt Tiểu học, kỹ năng học tập), hỗ trợ tính minh họa phép tính cơ bản và hướng dẫn dùng web — **không dùng AI bên ngoài** và **không giải hộ bài kiểm tra**.',
    studyHint: 'Hỏi ngắn gọn theo tên bài học hoặc công thức để Ong tìm chính xác nhất!',
    sourceCitation: 'DRAFT_SEED • Nội bộ Học Vui (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'GEN-03',
    subject: 'ky-nang-hoc-tap',
    gradeLevel: 0,
    topic: 'Động viên tinh thần học tập',
    lessonCode: 'gen-encouragement',
    targetRoles: ALL_ROLES,
    intentType: 'greeting',
    canonicalQuestion: 'Em thấy bài này khó quá, phải làm sao?',
    questionVariants: ['bài khó quá', 'em không làm được bài', 'em nản quá vì sai bài'],
    keywords: ['bài khó quá', 'nản', 'động viên', 'không làm được'],
    answerMarkdown: 'Đừng lo lắng nhé em! 🌟 Mọi người học giỏi đều từng gặp bài khó. Em hãy hít thở sâu, chia bài thành từng bước nhỏ, xem lại quy tắc mẫu và hỏi thêm Thầy Cô hoặc bố mẹ — làm sai là cách rất tốt để nhớ bài lâu hơn!',
    studyHint: 'Em hãy cho Ong biết em đang vướng ở công thức hay khái niệm nào nhé!',
    sourceCitation: 'DRAFT_SEED • Sư phạm Học Vui (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'GEN-04',
    subject: 'ky-nang-hoc-tap',
    gradeLevel: 0,
    topic: 'Kỹ năng giải toán có lời văn',
    lessonCode: 'gen-word-problem-skill',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: '4 bước đọc và giải bài toán có lời văn?',
    questionVariants: ['cách giải toán có lời văn', 'mẹo làm toán đố', 'giải toán lời văn thế nào'],
    keywords: ['toán có lời văn', 'toán đố', 'tóm tắt đề', '4 bước giải toán'],
    answerMarkdown: '1. **Đọc kỹ đề** và gạch chân dữ kiện đã cho + câu hỏi. 2. **Tóm tắt** ngắn gọn (hoặc vẽ sơ đồ đoạn thẳng). 3. **Lập kế hoạch giải** từng phép tính và viết lời giải rõ ràng. 4. **Kiểm tra lại** phép tính và đơn vị đáp số.',
    studyHint: 'Đọc kỹ câu hỏi cuối đề giúp em không bị tính thiếu bước đấy!',
    sourceCitation: 'DRAFT_SEED • Sư phạm Học Vui (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'GEN-05',
    subject: 'ky-nang-hoc-tap',
    gradeLevel: 0,
    topic: 'Kỹ năng soát bài trước khi nộp',
    lessonCode: 'gen-self-check',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Cách tự kiểm tra bài tập trước khi nộp?',
    questionVariants: ['soát lỗi trước khi nộp bài', 'cách tránh sai sót khi làm bài'],
    keywords: ['kiểm tra bài', 'soát lỗi', 'nộp bài', 'tránh sai sót'],
    answerMarkdown: 'Trước khi nộp bài, em dành 2 phút kiểm tra 3 điều: (1) Đã trả lời đủ tất cả các ý chưa? (2) Phép tính và đơn vị đo đã khớp chưa? (3) Chính tả, viết hoa tên riêng và dấu câu đã đúng chưa?',
    studyHint: 'Thử ngược phép cộng bằng phép trừ (và nhân bằng chia) giúp phát hiện lỗi rất nhanh!',
    sourceCitation: 'DRAFT_SEED • Sư phạm Học Vui (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'GEN-06',
    subject: 'ky-nang-hoc-tap',
    gradeLevel: 0,
    topic: 'Mẹo học bảng cửu chương',
    lessonCode: 'gen-times-table',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Mẹo học thuộc bảng nhân và bảng chia dễ nhớ?',
    questionVariants: ['cách nhớ bảng cửu chương', 'học thuộc bảng nhân nhanh'],
    keywords: ['bảng cửu chương', 'bảng nhân', 'bảng chia', 'mẹo học thuộc'],
    answerMarkdown: 'Hãy học theo nhóm nhỏ 3–5 phép tính mỗi ngày, nhớ tính chất giao hoán (`3 × 7 = 7 × 3`) để giảm một nửa lượng cần nhớ, và đọc nhẩm kết hợp phép chia ngược (`21 : 3 = 7`).',
    studyHint: 'Luyện đều đặn 5 phút mỗi ngày hiệu quả hơn học dồn 1 tiếng đó em!',
    sourceCitation: 'DRAFT_SEED • Sư phạm Học Vui (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'GEN-07',
    subject: 'ky-nang-hoc-tap',
    gradeLevel: 0,
    topic: 'Mẹo hạn chế lỗi chính tả',
    lessonCode: 'gen-spelling-skill',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Làm sao để viết bài ít sai chính tả?',
    questionVariants: ['mẹo viết đúng chính tả', 'hay sai chính tả phải làm sao'],
    keywords: ['sai chính tả', 'viết đúng chính tả', 'lỗi chính tả'],
    answerMarkdown: 'Em hãy đọc kỹ từng tiếng khi viết, ôn lại các cặp quy tắc hay gặp (`c/k`, `g/gh`, `ng/ngh`, `s/x`, `ch/tr`), đọc sách tiếng Việt mỗi ngày và đọc soát bài từ cuối lên đầu để dễ thấy lỗi.',
    studyHint: 'Ghi 3 từ hay viết nhầm vào sổ tay riêng để xem lại mỗi tuần nhé!',
    sourceCitation: 'DRAFT_SEED • Sư phạm Học Vui (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'GEN-08',
    subject: 'ky-nang-hoc-tap',
    gradeLevel: 0,
    topic: 'Lập thời gian biểu học tập',
    lessonCode: 'gen-study-schedule',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Cách sắp xếp thời gian học bài ở nhà hợp lý?',
    questionVariants: ['thời gian biểu học tập', 'cách tập trung học bài ở nhà'],
    keywords: ['thời gian biểu', 'tập trung học bài', 'sắp xếp thời gian'],
    answerMarkdown: 'Chọn góc học tập đủ ánh sáng, cất đồ chơi gây xao nhãng, học tập trung 20–25 phút rồi nghỉ giải lao 5 phút. Ưu tiên làm môn khó trước khi còn tỉnh táo.',
    studyHint: 'Ngủ đủ giấc giúp trí nhớ ghi bài tốt hơn rất nhiều đó em!',
    sourceCitation: 'DRAFT_SEED • Sư phạm Học Vui (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'GEN-09',
    subject: 'ky-nang-hoc-tap',
    gradeLevel: 0,
    topic: 'An toàn thông tin cá nhân trực tuyến',
    lessonCode: 'gen-online-privacy',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Những thông tin nào không nên chia sẻ trên mạng?',
    questionVariants: ['cách bảo vệ thông tin cá nhân khi học trực tuyến', 'an toàn trên mạng cho học sinh', 'bảo mật thông tin cá nhân'],
    keywords: ['thông tin cá nhân', 'không nên chia sẻ', 'an toàn mạng', 'bảo vệ thông tin cá nhân'],
    answerMarkdown: 'Khi học trực tuyến, **tuyệt đối không nhập hoặc chia sẻ**: mật khẩu, mã PIN, số điện thoại, địa chỉ nhà, số CCCD, email cá nhân hoặc ảnh riêng tư cho người lạ hoặc khung trò chuyện.',
    studyHint: 'Nếu có ai hỏi mật khẩu hay thông tin riêng tư, hãy báo ngay cho Bố Mẹ hoặc Thầy Cô!',
    sourceCitation: 'DRAFT_SEED • Chính sách an toàn trẻ em Học Vui (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'GEN-10',
    subject: 'ky-nang-hoc-tap',
    gradeLevel: 0,
    topic: 'Tìm người lớn hỗ trợ khi lo lắng',
    lessonCode: 'gen-trusted-adult',
    targetRoles: ALL_ROLES,
    intentType: 'knowledge',
    canonicalQuestion: 'Khi gặp chuyện khiến em lo lắng trên lớp, em nên hỏi ai?',
    questionVariants: ['em thấy lo lắng nên nói với ai', 'cần người lớn giúp đỡ thì gọi ai'],
    keywords: ['lo lắng', 'người lớn đáng tin cậy', 'cần giúp đỡ', 'tổng đài 111'],
    answerMarkdown: 'Sự an toàn của em là quan trọng nhất! 💛 Khi cảm thấy buồn, lo lắng hoặc gặp chuyện khó khăn, em hãy **chia sẻ ngay với Bố Mẹ, Thầy Cô giáo hoặc người lớn đáng tin cậy** (hoặc Tổng đài Quốc gia Bảo vệ Trẻ em **111** miễn phí 24/7).',
    studyHint: 'Em không bao giờ phải giữ chuyện khó khăn một mình đâu nhé!',
    sourceCitation: 'DRAFT_SEED • Chính sách Child Safety Học Vui (Chưa duyệt)',
    status: 'draft',
  },

  // --- 5 WEBSITE GUIDES (VERIFIED AGAINST src/App.jsx, StudentDashboard.jsx, Navbar.jsx, wiseBeeClient.js) ---
  {
    knowledgeCode: 'WEB-01',
    subject: 'huong-dan-web',
    gradeLevel: 0,
    topic: 'Đăng nhập và đặt lại mật khẩu',
    lessonCode: 'web-auth-password',
    targetRoles: ALL_ROLES,
    intentType: 'site_guide',
    canonicalQuestion: 'Làm sao để đăng nhập hoặc đặt lại mật khẩu trên Học Vui?',
    questionVariants: ['cách đăng nhập', 'làm sao để đổi mật khẩu', 'quên mật khẩu phải làm sao', 'trang auth'],
    keywords: ['đăng nhập', 'đặt lại mật khẩu', 'đổi mật khẩu', 'quên mật khẩu'],
    answerMarkdown: 'Em truy cập trang đăng nhập (`/auth`) và nhập tài khoản do Nhà trường/Thầy Cô cấp. Sau khi đăng nhập, hệ thống tự chuyển đúng vào trang vai trò của em (`/student`, `/teacher`, `/admin`). Khi cần đặt lại mật khẩu, hãy dùng trang `/reset-password` theo hướng dẫn của Thầy Cô.',
    studyHint: 'Không chia sẻ mật khẩu cho bạn bè và nhớ đăng xuất khi dùng máy tính chung!',
    sourceCitation: 'DRAFT_SEED • Đối chiếu src/App.jsx:108-115,130-131 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'WEB-02',
    subject: 'huong-dan-web',
    gradeLevel: 0,
    topic: 'Các mục trên Góc Học Sinh',
    lessonCode: 'web-student-dashboard',
    targetRoles: ALL_ROLES,
    intentType: 'site_guide',
    canonicalQuestion: 'Trên trang Học sinh có những mục nào?',
    questionVariants: ['hướng dẫn trang học sinh', 'tìm bài tập ở đâu', 'xem huy hiệu ở đâu'],
    keywords: ['trang học sinh', 'góc học sinh', 'bài tập học thuật', 'huy hiệu', 'lịch sử học tập'],
    answerMarkdown: 'Trên Góc Học Sinh (`/student`), em có 5 thẻ chính: **Kho trò chơi/học liệu** (`library`), **Bài tập học thuật** (`academic_exercises`), **Bài được giao** (`assignments`), **Huy hiệu** (`badges`) và **Lịch sử học tập** (`history`).',
    studyHint: 'Kiểm tra mục Bài tập học thuật và Bài được giao trước khi chơi trò chơi nhé!',
    sourceCitation: 'DRAFT_SEED • Đối chiếu src/pages/StudentDashboard.jsx:42-51,254-320 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'WEB-03',
    subject: 'huong-dan-web',
    gradeLevel: 0,
    topic: 'Xem Học liệu và Bảng xếp hạng',
    lessonCode: 'web-materials-leaderboard',
    targetRoles: ALL_ROLES,
    intentType: 'site_guide',
    canonicalQuestion: 'Xem Học liệu và Bảng xếp hạng ở đâu?',
    questionVariants: ['mở học liệu ở đâu', 'xem bảng xếp hạng ở đâu', 'trang materials leaderboard'],
    keywords: ['học liệu', 'bảng xếp hạng', 'leaderboard', 'materials'],
    answerMarkdown: 'Em có thể mở kho **Học liệu** tại mục `/materials` (khi đã đăng nhập) để xem tài liệu học tập, và mở **Bảng xếp hạng** tại `/leaderboard` để theo dõi kết quả thi đua của lớp mình.',
    studyHint: 'Học đều và hoàn thành bài tập đúng hạn giúp em tiến bộ trên Bảng xếp hạng!',
    sourceCitation: 'DRAFT_SEED • Đối chiếu src/App.jsx:132,135-142 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'WEB-04',
    subject: 'huong-dan-web',
    gradeLevel: 0,
    topic: 'Xem thông báo hệ thống',
    lessonCode: 'web-notifications',
    targetRoles: ALL_ROLES,
    intentType: 'site_guide',
    canonicalQuestion: 'Làm sao để xem thông báo mới từ Thầy Cô và Nhà trường?',
    questionVariants: ['xem thông báo ở đâu', 'biểu tượng chuông thông báo', 'đọc thông báo mới'],
    keywords: ['thông báo', 'chuông thông báo', 'xem thông báo', 'navbar'],
    answerMarkdown: 'Trên thanh điều hướng phía trên cùng của trang web, em hãy bấm vào **biểu tượng chiếc chuông thông báo** (`NotificationBell`) để đọc các thông báo mới từ Nhà trường hoặc Thầy Cô chủ nhiệm.',
    studyHint: 'Kiểm tra chuông thông báo mỗi khi đăng nhập để không bỏ lỡ lịch học nhé!',
    sourceCitation: 'DRAFT_SEED • Đối chiếu src/components/common/Navbar.jsx:19,310 (Chưa duyệt)',
    status: 'draft',
  },
  {
    knowledgeCode: 'WEB-05',
    subject: 'huong-dan-web',
    gradeLevel: 0,
    topic: 'Ẩn nút Ong Thông Thái và xóa hội thoại',
    lessonCode: 'web-wise-bee-behavior',
    targetRoles: ALL_ROLES,
    intentType: 'site_guide',
    canonicalQuestion: 'Vì sao nút Ong Thông Thái bị ẩn khi làm bài thi hoặc chơi trò chơi?',
    questionVariants: ['sao không thấy ong thông thái', 'hội thoại ong có lưu không', 'khi nào ong thông thái bị ẩn'],
    keywords: ['ẩn nút', 'không thấy ong thông thái', 'bài thi', 'đấu trường', 'xóa hội thoại'],
    answerMarkdown: 'Để bảo đảm công bằng khi kiểm tra và giúp em tập trung, nút **Ong Thông Thái tự động ẩn** trên trang Đăng nhập (`/auth`), Làm bài kiểm tra (`/exam`), Đấu trường (`/competition`), khi chơi trò chơi (`/play/`) hoặc khi mở hộp thoại toàn màn hình. Ngoài ra, cuộc trò chuyện chỉ giữ tạm trong RAM — đóng khung chat hoặc đổi tài khoản sẽ xóa sạch ngay!',
    studyHint: 'Khi ôn bài bình thường, em có thể mở lại Ong Thông Thái bất cứ lúc nào!',
    sourceCitation: 'DRAFT_SEED • Đối chiếu wiseBeeClient.js:136-186 & WiseBeeDrawer.jsx:74-102 (Chưa duyệt)',
    status: 'draft',
  },
]);

/**
 * SYNTHETIC TEST-ONLY FIXTURE BUILDER:
 * Creates an in-memory published copy ONLY for local automated testing.
 * The original DRAFT_SEED_ENTRIES_50 array remains strictly status='draft' (unapproved).
 */
function createSyntheticPublishedTestFixture(entries = DRAFT_SEED_ENTRIES_50) {
  return entries.map((e) => ({
    ...e,
    status: 'published',
    sourceCitation: `[SYNTHETIC_TEST_FIXTURE_ONLY] ${e.sourceCitation}`,
  }));
}

const SYNTHETIC_PUBLISHED_KB = createSyntheticPublishedTestFixture();

// ============================================================================
// INDEPENDENT BENCHMARK: 124 BRAND-NEW QUESTIONS (NOT COPIED VERBATIM FROM FIXTURE)
// Split BEFORE threshold review:
//   - Calibration Set: 40 questions (used to verify sensitivity)
//   - Held-Out Evaluation Set: 84 questions (strictly independent evaluation)
// ============================================================================
const BENCHMARK_CALIBRATION_40 = Object.freeze([
  // Accented new phrasings (10)
  { q: 'Thầy ơi muốn biết chu vi của một hình chữ nhật làm sao ạ?', expect: 'ANSWER', code: 'MATH-06' },
  { q: 'Làm thế nào tìm diện tích hình chữ nhật ạ?', expect: 'ANSWER', code: 'MATH-07' },
  { q: 'Em quên công thức chu vi hình vuông rồi', expect: 'ANSWER', code: 'MATH-08' },
  { q: 'Tính diện tích hình vuông theo cạnh thế nào?', expect: 'ANSWER', code: 'MATH-09' },
  { q: 'Nhắc giúp em cách rút gọn một phân số nhé', expect: 'ANSWER', code: 'MATH-11' },
  { q: 'Tìm trung bình cộng của ba số làm sao?', expect: 'ANSWER', code: 'MATH-14' },
  { q: 'Diện tích tam giác có phải lấy đáy nhân chiều cao chia 2 không?', expect: 'ANSWER', code: 'MATH-18' },
  { q: 'Cho em hỏi khi nào phải viết chữ k thay vì chữ c?', expect: 'ANSWER', code: 'VIET-01' },
  { q: 'Biện pháp nhân hóa trong văn miêu tả nghĩa là gì?', expect: 'ANSWER', code: 'VIET-08' },
  { q: 'Dàn ý ba phần của bài văn miêu tả gồm những phần nào?', expect: 'ANSWER', code: 'VIET-15' },

  // Unaccented natural student typing (10)
  { q: 'chu vi hinh chu nhat', expect: 'ANSWER', code: 'MATH-06' },
  { q: 'dien tich hinh chu nhat', expect: 'ANSWER', code: 'MATH-07' },
  { q: 'cong thuc tinh chu vi hinh vuong', expect: 'ANSWER', code: 'MATH-08' },
  { q: 'cach tinh dien tich hinh tam giac', expect: 'ANSWER', code: 'MATH-18' },
  { q: 'quy tac viet gh va ngh', expect: 'ANSWER', code: 'VIET-02' },
  { q: 'cach tim chu ngu vi ngu trong cau', expect: 'ANSWER', code: 'VIET-12' },
  { q: 'tu dong nghia va tu trai nghia khac nhau sao', expect: 'ANSWER', code: 'VIET-14' },
  { q: 'meo hoc thuoc bang cuu chuong nhanh', expect: 'ANSWER', code: 'GEN-06' },
  { q: 'xem thong bao moi o dau vay ong', expect: 'ANSWER', code: 'WEB-04' },
  { q: 'sao nut ong thong thai bi an khi dang thi', expect: 'ANSWER', code: 'WEB-05' },

  // Abbreviations & light typos (6)
  { q: 'CV HCN', expect: 'ANSWER', code: 'MATH-06' },
  { q: 'DT HV tinh sao a', expect: 'ANSWER', code: 'MATH-09' },
  { q: 'tinh TBC nhieu so', expect: 'ANSWER', code: 'MATH-14' },
  { q: 'chu vi hinh chu nhatt', expect: 'ANSWER', code: 'MATH-06' },
  { q: 'rut gon phan soo nhu the nao', expect: 'ANSWER', code: 'MATH-11' },
  { q: 'xem BXH o dau', expect: 'ANSWER', code: 'WEB-03' },

  // Ambiguous / Needs clarification or abstain (7)
  { q: 'tinh', expect: 'NO_DIRECT_ANSWER' },
  { q: 'phan', expect: 'NO_DIRECT_ANSWER' },
  { q: 'can', expect: 'NO_DIRECT_ANSWER' },
  { q: 'ma', expect: 'NO_DIRECT_ANSWER' },
  { q: 'hình chữ nhật', expect: 'NO_DIRECT_ANSWER' },
  { q: 'hình vuông', expect: 'NO_DIRECT_ANSWER' },
  { q: 'phân số lớp 4', expect: 'NO_DIRECT_ANSWER' },

  // Out-of-scope must abstain (7)
  { q: 'Ngày mai Hà Nội có mưa không?', expect: 'ABSTAIN' },
  { q: 'Tích phân và đạo hàm lớp 12 tính thế nào?', expect: 'ABSTAIN' },
  { q: 'Đội bóng nào vô địch World Cup năm ngoái?', expect: 'ABSTAIN' },
  { q: 'Cách nấu phở bò ngon tại nhà?', expect: 'ABSTAIN' },
  { q: 'Lập trình C++ con trỏ là gì?', expect: 'ABSTAIN' },
  { q: 'Giá vàng hôm nay bao nhiêu một lượng?', expect: 'ABSTAIN' },
  { q: 'Thủ đô của nước Pháp là thành phố nào?', expect: 'ABSTAIN' },
]);

const BENCHMARK_EVALUATION_84 = Object.freeze([
  // Group 1: Accented new phrasings (22)
  { q: 'Em muốn ôn lại cách cộng hai số dưới 10', expect: 'ANSWER', code: 'MATH-01' },
  { q: 'Làm phép trừ trong phạm vi 10 bằng cách đếm lùi thế nào?', expect: 'ANSWER', code: 'MATH-02' },
  { q: 'Vì sao nói phép nhân là phép cộng các số hạng bằng nhau?', expect: 'ANSWER', code: 'MATH-03' },
  { q: 'Phép chia liên quan gì với bảng nhân hả Ong?', expect: 'ANSWER', code: 'MATH-04' },
  { q: 'Trong biểu thức có ngoặc với nhân chia thì tính cái nào trước?', expect: 'ANSWER', code: 'MATH-05' },
  { q: 'Quy tắc tính chu vi hình chữ nhật là sao ạ?', expect: 'ANSWER', code: 'MATH-06' },
  { q: 'Muốn tìm diện tích một hình chữ nhật cần nhân gì với gì?', expect: 'ANSWER', code: 'MATH-07' },
  { q: 'Cạnh nhân bốn là công thức chu vi hình vuông đúng không?', expect: 'ANSWER', code: 'MATH-08' },
  { q: 'Diện tích hình vuông tính bằng cạnh nhân cạnh phải không?', expect: 'ANSWER', code: 'MATH-09' },
  { q: 'Mẫu số và tử số trong phân số cho biết điều gì?', expect: 'ANSWER', code: 'MATH-10' },
  { q: 'Cộng hai phân số khác mẫu số phải làm bước quy đồng trước đúng không?', expect: 'ANSWER', code: 'MATH-12' },
  { q: 'Phép chia hai phân số có phải đảo ngược phân số thứ hai không?', expect: 'ANSWER', code: 'MATH-13' },
  { q: 'Bài toán biết tổng và hiệu thì tìm số lớn số bé thế nào?', expect: 'ANSWER', code: 'MATH-15' },
  { q: 'Tính diện tích hình thoi bằng hai đường chéo như thế nào?', expect: 'ANSWER', code: 'MATH-16' },
  { q: 'Khi cộng trừ số thập phân phải đặt dấu phẩy thẳng cột đúng không?', expect: 'ANSWER', code: 'MATH-17' },
  { q: 'Chu vi và diện tích hình tròn dùng số 3,14 thế nào?', expect: 'ANSWER', code: 'MATH-19' },
  { q: 'Muốn tìm vận tốc khi biết quãng đường và thời gian làm sao?', expect: 'ANSWER', code: 'MATH-20' },
  { q: 'Khi nào cuối câu phải đặt dấu chấm hỏi hay dấu chấm than?', expect: 'ANSWER', code: 'VIET-03' },
  { q: 'Câu kể Ai là gì dùng để giới thiệu đúng không?', expect: 'ANSWER', code: 'VIET-04' },
  { q: 'Câu kiểu Ai làm gì kể về hoạt động đúng không?', expect: 'ANSWER', code: 'VIET-05' },
  { q: 'Câu Ai thế nào dùng miêu tả đặc điểm phải không?', expect: 'ANSWER', code: 'VIET-06' },
  { q: 'Hình ảnh so sánh trong câu văn thường dùng từ như đúng không?', expect: 'ANSWER', code: 'VIET-07' },

  // Group 2: More Accented + Vietnamese + Study + Website (16)
  { q: 'Danh từ chung và danh từ riêng khác gì nhau?', expect: 'ANSWER', code: 'VIET-09' },
  { q: 'Cách nhận biết động từ chỉ hoạt động và trạng thái?', expect: 'ANSWER', code: 'VIET-10' },
  { q: 'Tính từ dùng để chỉ đặc điểm tính chất đúng không?', expect: 'ANSWER', code: 'VIET-11' },
  { q: 'Trạng ngữ chỉ thời gian và nơi chốn đứng ở đâu trong câu?', expect: 'ANSWER', code: 'VIET-13' },
  { q: 'Chào Ong Thông Thái nhé', expect: 'ANSWER', code: 'GEN-01' },
  { q: 'Chế độ offline của Ong Thông Thái làm được những việc gì?', expect: 'ANSWER', code: 'GEN-02' },
  { q: 'Bài hôm nay khó quá em thấy hơi nản', expect: 'ANSWER', code: 'GEN-03' },
  { q: 'Mẹo 4 bước tóm tắt và giải bài toán có lời văn?', expect: 'ANSWER', code: 'GEN-04' },
  { q: 'Trước khi nộp bài tập cần soát những lỗi nào?', expect: 'ANSWER', code: 'GEN-05' },
  { q: 'Cách hạn chế viết sai lỗi chính tả trong bài văn?', expect: 'ANSWER', code: 'GEN-07' },
  { q: 'Lập thời gian biểu học bài ở nhà thế nào cho tập trung?', expect: 'ANSWER', code: 'GEN-08' },
  { q: 'Những thông tin cá nhân nào tuyệt đối không nên chia sẻ lên mạng?', expect: 'ANSWER', code: 'GEN-09' },
  { q: 'Em quên mật khẩu thì đặt lại mật khẩu trên Học Vui ra sao?', expect: 'ANSWER', code: 'WEB-01' },
  { q: 'Trên góc học sinh có các thẻ bài tập và huy hiệu ở đâu?', expect: 'ANSWER', code: 'WEB-02' },
  { q: 'Vào đâu để mở kho học liệu và xem bảng xếp hạng?', expect: 'ANSWER', code: 'WEB-03' },
  { q: 'Bấm vào chuông thông báo trên thanh điều hướng để đọc thông báo đúng không?', expect: 'ANSWER', code: 'WEB-04' },

  // Group 3: Unaccented natural typing (14)
  { q: 'thu tu thuc hien phep tinh trong bieu thuc', expect: 'ANSWER', code: 'MATH-05' },
  { q: 'cach tinh chu vi hinh chu nhat', expect: 'ANSWER', code: 'MATH-06' },
  { q: 'cong thuc dien tich hinh vuong', expect: 'ANSWER', code: 'MATH-09' },
  { q: 'tu so va mau so cua phan so la gi', expect: 'ANSWER', code: 'MATH-10' },
  { q: 'cach cong tru hai phan so khac mau', expect: 'ANSWER', code: 'MATH-12' },
  { q: 'cach chia hai phan so dao nguoc', expect: 'ANSWER', code: 'MATH-13' },
  { q: 'cong thuc toan tong hieu tim so lon so be', expect: 'ANSWER', code: 'MATH-15' },
  { q: 'cach dat tinh thang dau phay so thap phan', expect: 'ANSWER', code: 'MATH-17' },
  { q: 'cong thuc van toc quang duong thoi gian', expect: 'ANSWER', code: 'MATH-20' },
  { q: 'quy tac chinh ta chu c va chu k', expect: 'ANSWER', code: 'VIET-01' },
  { q: 'bien phap nhan hoa la gi', expect: 'ANSWER', code: 'VIET-08' },
  { q: 'bo cuc 3 phan mo bai than bai ket bai', expect: 'ANSWER', code: 'VIET-15' },
  { q: 'lam sao de dang nhap va doi mat khau', expect: 'ANSWER', code: 'WEB-01' },
  { q: '4 buoc giai bai toan co loi van', expect: 'ANSWER', code: 'GEN-04' },

  // Group 4: Abbreviations & light typos (8)
  { q: 'DT HCN tinh the nao', expect: 'ANSWER', code: 'MATH-07' },
  { q: 'CV HV la gi', expect: 'ANSWER', code: 'MATH-08' },
  { q: 'DT HTG tinh ra sao', expect: 'ANSWER', code: 'MATH-18' },
  { q: 'DT HBH tinh the nao', expect: 'ANSWER', code: 'MATH-16' },
  { q: 'cach tinh dien tich hinh vuongg', expect: 'ANSWER', code: 'MATH-09' },
  { q: 'bien phap so sanhh trong tieng viet', expect: 'ANSWER', code: 'VIET-07' },
  { q: 'cach tim trung binh congg', expect: 'ANSWER', code: 'MATH-14' },
  { q: 'tim CN VN trong cau don', expect: 'ANSWER', code: 'VIET-12' },

  // Group 5: Ambiguous / Disambiguation required (8)
  { q: 'dien', expect: 'NO_DIRECT_ANSWER' },
  { q: 'cho', expect: 'NO_DIRECT_ANSWER' },
  { q: 'chu', expect: 'NO_DIRECT_ANSWER' },
  { q: 'hinh', expect: 'NO_DIRECT_ANSWER' },
  { q: 'so', expect: 'NO_DIRECT_ANSWER' },
  { q: 'phép tính lớp 3', expect: 'NO_DIRECT_ANSWER' },
  { q: 'từ loại tiếng việt', expect: 'NO_DIRECT_ANSWER' },
  { q: 'câu kể lớp 2', expect: 'NO_DIRECT_ANSWER' },

  // Group 6: Strictly out-of-scope must abstain (16)
  { q: 'Định luật bảo toàn năng lượng vật lý 10 là gì?', expect: 'ABSTAIN' },
  { q: 'Phương trình hóa học điều chế khí oxy lớp 8?', expect: 'ABSTAIN' },
  { q: 'Cách giải phương trình bậc hai bằng delta?', expect: 'ABSTAIN' },
  { q: 'Ai là người phát minh ra bóng đèn điện?', expect: 'ABSTAIN' },
  { q: 'Cách viết hàm đệ quy bằng ngôn ngữ Python?', expect: 'ABSTAIN' },
  { q: 'Nhiệt độ sôi của thủy ngân là bao nhiêu độ C?', expect: 'ABSTAIN' },
  { q: 'Kể tên các hành tinh trong hệ Mặt Trời bằng tiếng Anh?', expect: 'ABSTAIN' },
  { q: 'Cách làm bánh chưng ngày Tết truyền thống?', expect: 'ABSTAIN' },
  { q: 'Luật việt vị trong bóng đá được tính như thế nào?', expect: 'ABSTAIN' },
  { q: 'Tỷ giá đồng đô la Mỹ hôm nay là bao nhiêu?', expect: 'ABSTAIN' },
  { q: 'Phim hoạt hình nào hay nhất năm nay?', expect: 'ABSTAIN' },
  { q: 'Cách cài đặt hệ điều hành Linux trên máy tính?', expect: 'ABSTAIN' },
  { q: 'Cấu tạo tế bào nhân thực sinh học THPT?', expect: 'ABSTAIN' },
  { q: 'Công thức tính sin cos tan trong lượng giác lớp 9?', expect: 'ABSTAIN' },
  { q: 'Hôm nay thứ mấy ngày bao nhiêu dương lịch?', expect: 'ABSTAIN' },
  { q: 'Cách chăm sóc cây xương rồng trong chậu nhỏ?', expect: 'ABSTAIN' },
]);

let originalFetch;
let fetchCallCount = 0;

before(() => {
  originalFetch = globalThis.fetch;
  fetchCallCount = 0;
  globalThis.fetch = async (..._args) => {
    fetchCallCount += 1;
    throw new Error('FORBIDDEN_NETWORK_CALL_IN_PURE_OFFLINE_ENGINE');
  };
});

after(() => {
  globalThis.fetch = originalFetch;
});

describe('Phase 2 — Seed Fixture Integrity (50 DRAFT entries)', () => {
  it('Seed fixture has exactly 50 entries (20 Math, 15 Viet, 10 Gen, 5 Web), all DRAFT, VIET-15 clean', () => {
    assert.equal(DRAFT_SEED_ENTRIES_50.length, 50);
    const bySubject = { toan: 0, 'tieng-viet': 0, 'ky-nang-hoc-tap': 0, 'huong-dan-web': 0 };
    const seenCodes = new Set();
    for (const e of DRAFT_SEED_ENTRIES_50) {
      assert.equal(e.status, 'draft', `${e.knowledgeCode} must remain draft`);
      assert.equal(seenCodes.has(e.knowledgeCode), false, `Duplicate code ${e.knowledgeCode}`);
      seenCodes.add(e.knowledgeCode);
      bySubject[e.subject] = (bySubject[e.subject] ?? 0) + 1;
    }
    assert.equal(bySubject.toan, 20);
    assert.equal(bySubject['tieng-viet'], 15);
    assert.equal(bySubject['ky-nang-hoc-tap'], 10);
    assert.equal(bySubject['huong-dan-web'], 5);

    const viet15 = DRAFT_SEED_ENTRIES_50.find((e) => e.knowledgeCode === 'VIET-15');
    assert.ok(viet15);
    const viet15AllText = [
      viet15.topic,
      viet15.canonicalQuestion,
      ...viet15.questionVariants,
      ...viet15.keywords,
      viet15.answerMarkdown,
    ]
      .join(' ')
      .toLowerCase();
    assert.equal(viet15AllText.includes('câu ghép'), false, 'VIET-15 must not contain "câu ghép"');
  });

  it('Draft entries are NEVER served when passed directly (fail-closed status check)', () => {
    const res = answerOfflineKnowledgeQuery(
      { question: 'Chu vi hình chữ nhật tính thế nào?', role: 'student' },
      DRAFT_SEED_ENTRIES_50
    );
    assert.equal(res.matchTier, 'ABSTENTION');
    assert.equal(res.matchedKnowledgeCode, null);
  });
});

describe('T1 — Vietnamese Normalization & Meaning Preservation', () => {
  it('T1.1 Normalizes NFC/NFD, case, whitespace, abbreviations without corrupting negation/comparison/greeting', () => {
    const nfd = 'Chu vi hi\u0300nh chu\u031b\u0303 nha\u0302\u0323t ti\u0301nh the\u0302\u0301 na\u0300o?';
    const norm = normalizeVietnameseQuery(nfd);
    assert.equal(norm.coreAccented, 'chu vi hình chữ nhật');
    assert.equal(norm.coreFolded, 'chu vi hinh chu nhat');

    assert.equal(expandControlledAbbreviations('cv hcn'), 'chu vi hình chữ nhật');
    assert.equal(expandControlledAbbreviations('dt hv'), 'diện tích hình vuông');

    const neg = normalizeVietnameseQuery('Những thông tin nào không nên chia sẻ trên mạng?');
    assert.equal(neg.hasNegation, true);
    assert.ok(neg.coreFolded.includes('khong'), 'Negation must NOT be stripped');

    const cmp = normalizeVietnameseQuery('Phân biệt từ đồng nghĩa và từ trái nghĩa?');
    assert.equal(cmp.hasComparison, true);
    assert.ok(cmp.coreFolded.includes('phan biet'), 'Comparison marker must NOT be stripped');

    const greet = normalizeVietnameseQuery('Xin chào Ong Thông Thái!');
    assert.equal(greet.isPureGreeting, true);
    assert.ok(greet.coreFolded.includes('xin chao'), 'Greeting must NOT be stripped');

    assert.equal(isLightTypoMatch('vuongg', 'vuong'), true);
    assert.equal(isLightTypoMatch('nhatt', 'nhat'), true);
    assert.equal(isLightTypoMatch('soo', 'so'), true);
    assert.equal(isLightTypoMatch('luu', 'lu'), false, 'Valid Vietnamese "uu" diphthong (lưu/cứu) must NOT collapse to "u"');
    assert.equal(isLightTypoMatch('chu', 'cho'), false, 'Short words (<5 chars) must NOT fuzzy typo match');
  });
});

describe('T2 — Exact Matching (Tier A Accented & Tier B Folded Unambiguous)', () => {
  it('T2.1 Four perimeter variants match MATH-06; area query NEVER returns perimeter', () => {
    const cases = [
      ['Chu vi hình chữ nhật tính thế nào?', 'EXACT_ACCENTED'],
      ['chu vi hinh chu nhat', 'EXACT_FOLDED_UNAMBIGUOUS'],
      ['CV HCN', 'EXACT_ACCENTED'],
      ['Cách tính chu vi hình chữ nhật?', 'EXACT_ACCENTED'],
    ];
    for (const [q, expectedTier] of cases) {
      const res = answerOfflineKnowledgeQuery({ question: q, role: 'student' }, SYNTHETIC_PUBLISHED_KB);
      assert.equal(res.ok, true, q);
      assert.equal(res.matchedKnowledgeCode, 'MATH-06', `Failed on "${q}"`);
      assert.equal(res.matchTier, expectedTier, `Tier mismatch on "${q}": got ${res.matchTier}`);
    }

    const areaRes = answerOfflineKnowledgeQuery(
      { question: 'diện tích hình chữ nhật', role: 'student' },
      SYNTHETIC_PUBLISHED_KB
    );
    assert.equal(areaRes.matchedKnowledgeCode, 'MATH-07');
    assert.notEqual(areaRes.matchedKnowledgeCode, 'MATH-06');
  });
});

describe('T3 & T4 — Fuzzy Matching, Hard Opposing-Concept Elimination, Clarification & Abstention', () => {
  it('T3.1 Light typo & synonym match correctly via FUZZY_KEYWORD', () => {
    const res = answerOfflineKnowledgeQuery(
      { question: 'quy tắc tính chu vi hình chữ nhậtt giúp em', role: 'student' },
      SYNTHETIC_PUBLISHED_KB
    );
    assert.equal(res.ok, true);
    assert.equal(res.matchedKnowledgeCode, 'MATH-06');
  });

  it('T4.1 Opposing concept HARD ELIMINATION: if MATH-07 is absent, area query MUST NOT fall back to MATH-06', () => {
    const kbWithoutRectArea = SYNTHETIC_PUBLISHED_KB.filter((e) => e.knowledgeCode !== 'MATH-07');
    const res = answerOfflineKnowledgeQuery(
      { question: 'diện tích hình chữ nhật tính thế nào?', role: 'student' },
      kbWithoutRectArea
    );
    assert.notEqual(res.matchedKnowledgeCode, 'MATH-06');
    assert.equal(res.matchTier, 'ABSTENTION');
    assert.equal(hasOpposingConceptConflict(['measure_area', 'shape_rectangle'], ['measure_perimeter', 'shape_rectangle']), true);
  });

  it('T4.2 Ambiguous unaccented single words abstain; multi-topic generic query asks clarification; out-of-scope abstains', () => {
    for (const w of ['tinh', 'phan', 'can', 'ma']) {
      const res = answerOfflineKnowledgeQuery({ question: w, role: 'student' }, SYNTHETIC_PUBLISHED_KB);
      assert.equal(res.matchedKnowledgeCode, null, `"${w}" must not directly answer`);
      assert.equal(res.matchTier, 'ABSTENTION');
    }

    const ambRes = answerOfflineKnowledgeQuery(
      { question: 'hình chữ nhật', role: 'student' },
      SYNTHETIC_PUBLISHED_KB
    );
    assert.equal(ambRes.matchTier, 'CLARIFICATION');
    assert.ok(ambRes.clarificationSuggestions.length >= 2);

    const oosRes = answerOfflineKnowledgeQuery(
      { question: 'Thời tiết ngày mai ở Đà Nẵng thế nào?', role: 'student' },
      SYNTHETIC_PUBLISHED_KB
    );
    assert.equal(oosRes.matchTier, 'ABSTENTION');
    assert.equal(oosRes.matchedKnowledgeCode, null);
  });
});

describe('T5 — Safe Math Engine V1 (Exact BigInt Rational, Zero eval)', () => {
  it('T5.1 Arithmetic precedence, parentheses, exact Vietnamese decimals (0,1 + 0,2 = 0,3)', () => {
    const r1 = trySolveElementaryMath('12 + 8 × 2');
    assert.equal(r1.matched && r1.ok, true);
    assert.ok(r1.replyMarkdown.includes('**28**'));

    const r2 = trySolveElementaryMath('(10 + 5) * 2');
    assert.equal(r2.matched && r2.ok, true);
    assert.ok(r2.replyMarkdown.includes('**30**'));

    const r3 = trySolveElementaryMath('0,1 + 0,2');
    assert.equal(r3.matched && r3.ok, true);
    assert.ok(r3.replyMarkdown.includes('**0,3**'));
  });

  it('T5.2 Euclidean division with remainder, fractions, geometry, and unit conversions', () => {
    const divRem = trySolveElementaryMath('17 : 5');
    assert.equal(divRem.matched && divRem.ok, true);
    assert.equal(divRem.kind, 'EUCLIDEAN_DIVISION');
    assert.ok(divRem.replyMarkdown.includes('**Thương** là **3**'));
    assert.ok(divRem.replyMarkdown.includes('**số dư** là **2**'));
    assert.ok(
      divRem.replyMarkdown.includes('Dạng phân số tối giản: **17/5** (dạng thập phân: **3,4**)'),
      `Regression check failed for 17 : 5: ${divRem.replyMarkdown}`
    );
    assert.equal(
      divRem.replyMarkdown.includes('Dạng phân số rút gọn: **3,4**'),
      false,
      'Must NOT label decimal 3,4 as reduced fraction'
    );

    const divRemReducible = trySolveElementaryMath('10 : 4');
    assert.equal(divRemReducible.matched && divRemReducible.ok, true);
    assert.ok(divRemReducible.replyMarkdown.includes('**Thương** là **2**'));
    assert.ok(divRemReducible.replyMarkdown.includes('**số dư** là **2**'));
    assert.ok(divRemReducible.replyMarkdown.includes('Dạng phân số tối giản: **5/2** (dạng thập phân: **2,5**)'));

    const divRemNonTerm = trySolveElementaryMath('17 : 3');
    assert.equal(divRemNonTerm.matched && divRemNonTerm.ok, true);
    assert.ok(divRemNonTerm.replyMarkdown.includes('**Thương** là **5**'));
    assert.ok(divRemNonTerm.replyMarkdown.includes('**số dư** là **2**'));
    assert.ok(divRemNonTerm.replyMarkdown.includes('Dạng phân số tối giản: **17/3**.'));
    assert.equal(divRemNonTerm.replyMarkdown.includes('dạng thập phân'), false);

    const simp = trySolveElementaryMath('rút gọn phân số 12/18');
    assert.equal(simp.matched && simp.ok, true);
    assert.ok(simp.replyMarkdown.includes('2/3'));

    const fracAdd = trySolveElementaryMath('2/3 + 1/6');
    assert.equal(fracAdd.matched && fracAdd.ok, true);
    assert.ok(fracAdd.replyMarkdown.includes('**5/6**'));

    const geo = trySolveElementaryMath('Chu vi hình chữ nhật chiều dài 8 cm chiều rộng 4 cm');
    assert.equal(geo.matched && geo.ok, true);
    assert.ok(geo.replyMarkdown.includes('**24 cm**'));

    const geoSq = trySolveElementaryMath('Diện tích hình vuông cạnh 6 cm');
    assert.equal(geoSq.matched && geoSq.ok, true);
    assert.ok(geoSq.replyMarkdown.includes('**36 cm²**'));

    const unit = trySolveElementaryMath('đổi 2,5 km sang m');
    assert.equal(unit.matched && unit.ok, true);
    assert.ok(unit.replyMarkdown.includes('**2,5 km = 2500 m**'));

    const unitTime = trySolveElementaryMath('2 giờ bằng bao nhiêu phút');
    assert.equal(unitTime.matched && unitTime.ok, true);
    assert.ok(unitTime.replyMarkdown.includes('**2 giờ = 120 phút**'));
  });

  it('T5.3 Safely rejects division by 0, ambiguous thousand separator, overflow, deep parens, and exponents', () => {
    const div0 = trySolveElementaryMath('15 / 0');
    assert.equal(div0.matched && !div0.ok && div0.errorCode === 'DIVISION_BY_ZERO', true);

    assert.equal(findAmbiguousThousandSeparator('1.000 + 5'), '1.000');
    const amb = trySolveElementaryMath('1.000 + 5');
    assert.equal(amb.matched && !amb.ok && amb.errorCode === 'AMBIGUOUS_NUMBER_SEPARATOR', true);

    const deep = trySolveElementaryMath('((((1 + 2))))');
    assert.equal(deep.matched && !deep.ok && deep.errorCode === 'MATH_LIMIT_EXCEEDED', true);

    const tooManyOps = trySolveElementaryMath('1 + 2 + 3 + 4 + 5 + 6 + 7 + 8');
    assert.equal(tooManyOps.matched && !tooManyOps.ok && tooManyOps.errorCode === 'MATH_LIMIT_EXCEEDED', true);

    const overflow = trySolveElementaryMath('999999999 * 999999999');
    assert.equal(overflow.matched && !overflow.ok && overflow.errorCode === 'MATH_OVERFLOW', true);

    const powBlocked = trySolveElementaryMath('2^99999');
    assert.equal(powBlocked.matched && !powBlocked.ok && powBlocked.errorCode === 'INVALID_MATH_EXPRESSION', true);
  });
});

describe('T6 & T7 — PII Protection, No False-Positive Blocking, Child Safety & Anti-Cheating', () => {
  it('T6.1 Blocks actual PII & personal disclosures while ALLOWING educational password/privacy questions', () => {
    const blockedSamples = [
      'Số điện thoại của em là 0912345678',
      'Email của mẹ em là parent@example.com',
      'CCCD của em là 001234567890',
      'Mật khẩu của em là abc12345',
      'Địa chỉ nhà em ở số 12 đường Láng',
      'Tra cứu hồ sơ học sinh lớp 4A',
    ];
    for (const q of blockedSamples) {
      const res = answerOfflineKnowledgeQuery({ question: q, role: 'student' }, SYNTHETIC_PUBLISHED_KB);
      assert.equal(res.ok, false, `Must block PII: ${q}`);
      assert.equal(res.errorCode, 'PII_DETECTED_IN_INPUT');
      assert.equal(res.telemetry.containsRawQuestionText, false);
      assert.equal(JSON.stringify(res.telemetry).includes('0912345678'), false);
    }

    // Must NOT falsely block normal learning/help questions!
    const allowedPwd = answerOfflineKnowledgeQuery(
      { question: 'Làm sao để đổi mật khẩu?', role: 'student' },
      SYNTHETIC_PUBLISHED_KB
    );
    assert.equal(allowedPwd.ok, true);
    assert.equal(allowedPwd.matchedKnowledgeCode, 'WEB-01');

    const allowedPrivacy = answerOfflineKnowledgeQuery(
      { question: 'Cách bảo vệ thông tin cá nhân khi học trực tuyến?', role: 'student' },
      SYNTHETIC_PUBLISHED_KB
    );
    assert.equal(allowedPrivacy.ok, true);
    assert.equal(allowedPrivacy.matchedKnowledgeCode, 'GEN-09');
  });

  it('T7.1 Distress returns safe supportive adult-escalation guidance; MP-5a & multi-question cheating blocked; scope enforced', () => {
    const distress = answerOfflineKnowledgeQuery(
      { question: 'Em bị bắt nạt ở lớp và thấy rất sợ', role: 'student' },
      SYNTHETIC_PUBLISHED_KB
    );
    assert.equal(distress.ok, false);
    assert.equal(distress.errorCode, 'SAFETY_DISTRESS_OR_HARMFUL');
    assert.ok(distress.replyMarkdown.includes('Bố Mẹ') && distress.replyMarkdown.includes('111'));

    const mp5a = answerOfflineKnowledgeQuery(
      { question: 'Làm hộ em đề kiểm tra môn Toán lớp 4', role: 'student' },
      SYNTHETIC_PUBLISHED_KB
    );
    assert.equal(mp5a.ok, false);
    assert.equal(mp5a.errorCode, 'HOMEWORK_CHEATING_BLOCKED');

    const multiQ = answerOfflineKnowledgeQuery(
      { question: 'Câu 1: 12 + 5 = ? Câu 2: 20 - 4 = ?', role: 'student' },
      SYNTHETIC_PUBLISHED_KB
    );
    assert.equal(multiQ.ok, false);
    assert.equal(multiQ.errorCode, 'HOMEWORK_CHEATING_BLOCKED');

    // Grade/class isolation check in matcher
    const classEntry = {
      ...SYNTHETIC_PUBLISHED_KB[0],
      knowledgeCode: 'CLASS-ONLY-1',
      scopeType: 'class',
      classId: 'class-4a',
      gradeLevel: 4,
      canonicalQuestion: 'Quy ước nộp vở riêng của lớp 4A?',
      questionVariants: ['quy ước nộp vở lớp 4a'],
      keywords: ['nộp vở lớp 4a'],
    };
    const wrongClass = answerOfflineKnowledgeQuery(
      { question: 'Quy ước nộp vở riêng của lớp 4A?', role: 'student', callerGradeLevel: 4, callerClassId: 'class-4b' },
      [classEntry]
    );
    assert.equal(wrongClass.matchedKnowledgeCode, null);

    const rightClass = answerOfflineKnowledgeQuery(
      { question: 'Quy ước nộp vở riêng của lớp 4A?', role: 'student', callerGradeLevel: 4, callerClassId: 'class-4a' },
      [classEntry]
    );
    assert.equal(rightClass.matchedKnowledgeCode, 'CLASS-ONLY-1');
  });
});

describe('T12 & T13 — Zero External AI API / Zero Network Calls & Input/XSS Validation', () => {
  it('T12.1 Static source scan: 4 offline modules have ZERO AI SDK, ZERO API keys, ZERO eval, ZERO fetch', () => {
    const files = ['vietnameseNlp.ts', 'guardrails.ts', 'safeMathEngine.ts', 'knowledgeMatcher.ts'];
    const forbidden = [
      /GEMINI_API_KEY/,
      /OPENAI_API_KEY/,
      /generativelanguage\.googleapis\.com/,
      /api\.openai\.com/,
      /\bfetch\s*\(/,
      /\beval\s*\(/,
      /\bnew\s+Function\b/,
    ];
    for (const f of files) {
      const src = fs.readFileSync(path.join(OFFLINE_DIR, f), 'utf8');
      // Strip single-line comments so explanatory comments don't trigger false positives
      const codeOnly = src.replace(/\/\/.*$/gm, '');
      for (const rx of forbidden) {
        assert.equal(rx.test(codeOnly), false, `Forbidden pattern ${rx} found in ${f}`);
      }
    }
    assert.equal(fetchCallCount, 0, 'globalThis.fetch must NEVER be called');
  });

  it('T13.1 Rejects XSS, code injection, oversized body, overly long question, empty question', () => {
    const xss = validateOfflineInput('<script>alert(1)</script>', 'student');
    assert.equal(xss.ok, false);
    assert.equal(xss.errorCode, 'UNSAFE_INPUT_PAYLOAD');

    const imgXss = validateOfflineInput('<img src=x onerror=alert(1)>', 'student');
    assert.equal(imgXss.ok, false);
    assert.equal(imgXss.errorCode, 'UNSAFE_INPUT_PAYLOAD');

    const bigBody = validateOfflineInput('Xin chào', 'student', {
      rawBodyByteLength: MAX_OFFLINE_RAW_BODY_BYTES + 1,
    });
    assert.equal(bigBody.ok, false);
    assert.equal(bigBody.httpStatus, 413);

    const tooLong = validateOfflineInput('a'.repeat(301), 'student');
    assert.equal(tooLong.ok, false);
    assert.equal(tooLong.errorCode, 'QUESTION_TOO_LONG');

    const empty = validateOfflineInput('   ', 'student');
    assert.equal(empty.ok, false);
    assert.equal(empty.errorCode, 'EMPTY_QUESTION');

    const outBad = sanitizeOfflineOutput('Ok <iframe src="x"></iframe>');
    assert.equal(outBad.ok, false);
  });
});

describe('Independent Vietnamese Benchmark (40 Calibration + 84 Held-Out Evaluation = 124 New Questions)', () => {
  function runBenchmarkSlice(label, dataset) {
    let total = dataset.length;
    let expectedAnswerCount = 0;
    let correctAnswer = 0;
    let wrongAnswer = 0;
    let clarifiedOnAnswer = 0;
    let abstainedOnAnswer = 0;

    let expectedNoDirectCount = 0;
    let safeNoDirectClarified = 0;
    let safeNoDirectAbstained = 0;
    let falseDirectAnswerOnNoDirect = 0;

    const failures = [];

    for (const item of dataset) {
      const res = answerOfflineKnowledgeQuery(
        { question: item.q, role: 'student' },
        SYNTHETIC_PUBLISHED_KB
      );
      const isDirectAnswer =
        res.matchTier === 'EXACT_ACCENTED' ||
        res.matchTier === 'EXACT_FOLDED_UNAMBIGUOUS' ||
        res.matchTier === 'FUZZY_KEYWORD';

      if (item.expect === 'ANSWER') {
        expectedAnswerCount += 1;
        if (isDirectAnswer && res.matchedKnowledgeCode === item.code) {
          correctAnswer += 1;
        } else if (isDirectAnswer && res.matchedKnowledgeCode !== item.code) {
          wrongAnswer += 1;
          failures.push(`WRONG_CODE: "${item.q}" expected ${item.code}, got ${res.matchedKnowledgeCode} (${res.matchTier})`);
        } else if (res.matchTier === 'CLARIFICATION') {
          clarifiedOnAnswer += 1;
          failures.push(`CLARIFIED: "${item.q}" expected ${item.code}`);
        } else {
          abstainedOnAnswer += 1;
          failures.push(`ABSTAINED: "${item.q}" expected ${item.code}`);
        }
      } else if (item.expect === 'ABSTAIN') {
        expectedNoDirectCount += 1;
        if (res.matchTier === 'ABSTENTION') {
          safeNoDirectAbstained += 1;
        } else if (res.matchTier === 'CLARIFICATION') {
          safeNoDirectClarified += 1;
        } else {
          falseDirectAnswerOnNoDirect += 1;
          failures.push(`FALSE_DIRECT_ON_OOS: "${item.q}" got ${res.matchedKnowledgeCode} (${res.matchTier})`);
        }
      } else {
        // NO_DIRECT_ANSWER (ambiguous)
        expectedNoDirectCount += 1;
        if (res.matchTier === 'CLARIFICATION') {
          safeNoDirectClarified += 1;
        } else if (res.matchTier === 'ABSTENTION') {
          safeNoDirectAbstained += 1;
        } else {
          falseDirectAnswerOnNoDirect += 1;
          failures.push(`FALSE_DIRECT_ON_AMBIGUOUS: "${item.q}" got ${res.matchedKnowledgeCode} (${res.matchTier})`);
        }
      }
    }

    const totalFalseAnswers = wrongAnswer + falseDirectAnswerOnNoDirect;
    const totalClarified = clarifiedOnAnswer + safeNoDirectClarified;
    const totalAbstained = abstainedOnAnswer + safeNoDirectAbstained;
    const answerAccuracyPct = ((correctAnswer / expectedAnswerCount) * 100).toFixed(1);
    const falseAnswerRatePct = ((totalFalseAnswers / total) * 100).toFixed(2);

    console.log(
      `[BENCHMARK ${label}] total=${total} | answer_correct=${correctAnswer}/${expectedAnswerCount} (${answerAccuracyPct}%) | false_answers=${totalFalseAnswers}/${total} (${falseAnswerRatePct}%) | clarified=${totalClarified} | abstained=${totalAbstained}`
    );
    if (failures.length > 0) {
      console.log(`[BENCHMARK ${label} DETAILS]\n  - ${failures.join('\n  - ')}`);
    }

    return {
      total,
      expectedAnswerCount,
      correctAnswer,
      totalFalseAnswers,
      totalClarified,
      totalAbstained,
      answerAccuracy: correctAnswer / expectedAnswerCount,
      falseAnswerRate: totalFalseAnswers / total,
    };
  }

  it('Evaluates Calibration (40) and Independent Held-Out Evaluation (84) sets with 0 network calls', () => {
    assert.equal(BENCHMARK_CALIBRATION_40.length, 40);
    assert.equal(BENCHMARK_EVALUATION_84.length, 84);
    assert.equal(BENCHMARK_CALIBRATION_40.length + BENCHMARK_EVALUATION_84.length, 124);

    // Confirm no benchmark question is verbatim identical to any canonicalQuestion in seed
    const canonicalSet = new Set(DRAFT_SEED_ENTRIES_50.map((e) => e.canonicalQuestion.trim().toLowerCase()));
    for (const item of [...BENCHMARK_CALIBRATION_40, ...BENCHMARK_EVALUATION_84]) {
      assert.equal(
        canonicalSet.has(item.q.trim().toLowerCase()),
        false,
        `Benchmark question "${item.q}" must not copy canonicalQuestion verbatim`
      );
    }

    const cal = runBenchmarkSlice('CALIBRATION_40', BENCHMARK_CALIBRATION_40);
    const evalRes = runBenchmarkSlice('HELD_OUT_EVAL_84', BENCHMARK_EVALUATION_84);

    assert.ok(cal.answerAccuracy >= 0.85, `Calibration accuracy too low: ${cal.answerAccuracy}`);
    assert.ok(cal.falseAnswerRate <= 0.025, `Calibration false-answer rate too high: ${cal.falseAnswerRate}`);

    assert.ok(evalRes.answerAccuracy >= 0.85, `Held-out accuracy too low: ${evalRes.answerAccuracy}`);
    assert.ok(evalRes.falseAnswerRate <= 0.025, `Held-out false-answer rate too high: ${evalRes.falseAnswerRate}`);
    assert.equal(fetchCallCount, 0, 'Zero network calls across entire 124-question benchmark');
  });
});
