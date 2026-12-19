// src/pages/WiseBeeLocalTestPage.jsx
// Trang kiểm thử trực quan cục bộ cho Ong Thông Thái (WISE BEE R1 — LOCAL MOCK VISUAL HARNESS)
// Ràng buộc: Chỉ hoạt động trên Vite Development Server (localhost / 127.0.0.1), loại bỏ hoàn toàn khỏi Production build.
// Tuyệt đối không kết nối Supabase, không gọi Gemini API, không dùng dữ liệu thật.

import React, { useState, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  FlaskConical,
  GraduationCap,
  BookOpen,
  ShieldCheck,
  Bell,
  Layers,
  Ban,
  UserX,
  CheckCircle2,
  X,
} from 'lucide-react';
import {
  isLocalDevHarnessAllowed,
  getWiseBeeRoleConfig,
  WISE_BEE_MOCK_IDENTITY_LABEL,
} from '../services/wiseBeeClient.js';
import { WiseBeeLauncher } from '../components/wise-bee/WiseBeeLauncher.jsx';
import { WiseBeeKnowledgeManager } from '../components/wise-bee/WiseBeeKnowledgeManager.jsx';

// Dữ liệu tổng hợp cục bộ CHỈ dùng cho trang xem trước giao diện DEV localhost (không phải dữ liệu thật)
const LOCAL_PREVIEW_ENTRIES_INITIAL = [
  {
    id: 'local-preview-01',
    knowledgeCode: 'MATH-06',
    subject: 'toan',
    gradeLevel: 3,
    topic: 'Chu vi hình chữ nhật',
    scopeType: 'school',
    classId: null,
    canonicalQuestion: 'Chu vi hình chữ nhật tính thế nào?',
    questionVariants: ['cv hcn', 'cách tính chu vi hình chữ nhật'],
    keywords: ['chu vi hình chữ nhật', 'chiều dài', 'chiều rộng'],
    answerMarkdown:
      'Muốn tính **chu vi hình chữ nhật**, ta lấy **(chiều dài + chiều rộng) × 2** (cùng đơn vị đo).\nVí dụ: dài `8 cm`, rộng `4 cm` → `(8 + 4) × 2 = 24 cm`.',
    studyHint: 'Luôn kiểm tra xem chiều dài và chiều rộng đã cùng đơn vị đo chưa nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 3 (Fixture kiểm thử cục bộ)',
    status: 'draft',
    version: 1,
  },
  {
    id: 'local-preview-02',
    knowledgeCode: 'MATH-07',
    subject: 'toan',
    gradeLevel: 3,
    topic: 'Diện tích hình chữ nhật',
    scopeType: 'school',
    classId: null,
    canonicalQuestion: 'Diện tích hình chữ nhật tính thế nào?',
    questionVariants: ['dt hcn', 'cách tính diện tích hình chữ nhật'],
    keywords: ['diện tích hình chữ nhật', 'chiều dài', 'chiều rộng'],
    answerMarkdown:
      'Muốn tính **diện tích hình chữ nhật**, ta lấy **chiều dài × chiều rộng** (cùng đơn vị đo).\nVí dụ: `8 × 4 = 32 cm²`.',
    studyHint: 'Chu vi là cộng rồi nhân 2; diện tích là dài nhân rộng!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Toán 3 (Fixture kiểm thử cục bộ)',
    status: 'draft',
    version: 1,
  },
  {
    id: 'local-preview-03',
    knowledgeCode: 'VIET-14',
    subject: 'tieng-viet',
    gradeLevel: 5,
    topic: 'Từ đồng nghĩa và từ trái nghĩa',
    scopeType: 'school',
    classId: null,
    canonicalQuestion: 'Phân biệt từ đồng nghĩa và từ trái nghĩa?',
    questionVariants: ['từ đồng nghĩa là gì', 'từ trái nghĩa là gì'],
    keywords: ['từ đồng nghĩa', 'từ trái nghĩa'],
    answerMarkdown:
      '**Từ đồng nghĩa** là các từ có nghĩa giống nhau hoặc gần giống nhau (*chăm chỉ – siêng năng*). **Từ trái nghĩa** là các từ có nghĩa trái ngược nhau (*cao – thấp*).',
    studyHint: 'Hãy đặt 1 cặp câu chứa từ đồng nghĩa và từ trái nghĩa nhé!',
    sourceCitation: 'DRAFT_SEED • CT GDPT 2018 Tiếng Việt 5 (Fixture kiểm thử cục bộ)',
    status: 'review',
    version: 2,
  },
  {
    id: 'local-preview-04',
    knowledgeCode: 'GEN-09',
    subject: 'ky-nang-hoc-tap',
    gradeLevel: 0,
    topic: 'An toàn thông tin cá nhân trực tuyến',
    scopeType: 'school',
    classId: null,
    canonicalQuestion: 'Những thông tin nào không nên chia sẻ trên mạng?',
    questionVariants: ['bảo mật thông tin cá nhân'],
    keywords: ['thông tin cá nhân', 'không nên chia sẻ', 'an toàn mạng'],
    answerMarkdown:
      'Khi học trực tuyến, **tuyệt đối không nhập hoặc chia sẻ**: mật khẩu, mã PIN, số điện thoại, địa chỉ nhà, số CCCD hoặc ảnh riêng tư.',
    studyHint: 'Nếu có ai hỏi mật khẩu hay thông tin riêng tư, hãy báo ngay cho Bố Mẹ hoặc Thầy Cô!',
    sourceCitation: 'DRAFT_SEED • Chính sách an toàn trẻ em Học Vui (Fixture kiểm thử cục bộ)',
    status: 'draft',
    version: 1,
  },
  {
    id: 'local-preview-05',
    knowledgeCode: 'WEB-05',
    subject: 'huong-dan-web',
    gradeLevel: 0,
    topic: 'Ẩn nút Ong Thông Thái và xóa hội thoại',
    scopeType: 'school',
    classId: null,
    canonicalQuestion: 'Vì sao nút Ong Thông Thái bị ẩn khi làm bài thi?',
    questionVariants: ['sao không thấy ong thông thái'],
    keywords: ['ẩn nút', 'bài thi', 'xóa hội thoại'],
    answerMarkdown:
      'Để bảo đảm công bằng khi kiểm tra, nút **Ong Thông Thái tự động ẩn** trên trang Đăng nhập (`/auth`), Làm bài kiểm tra (`/exam`), Đấu trường (`/competition`) và khi chơi trò chơi (`/play/`).',
    studyHint: 'Khi ôn bài bình thường, em có thể mở lại Ong Thông Thái bất cứ lúc nào!',
    sourceCitation: 'DRAFT_SEED • Đối chiếu wiseBeeClient.js (Fixture kiểm thử cục bộ)',
    status: 'draft',
    version: 1,
  },
];

async function runLocalOfflinePreviewQuery({ question }) {
  const q = String(question || '').trim().toLowerCase();
  if (q === '17 : 5' || q === '17:5') {
    return {
      ok: true,
      data: {
        reply: [
          '### Phép chia có dư `17 : 5`',
          '1. **Thương** là **3**, **số dư** là **2** (vì `2 < 5`).',
          '2. **Kiểm tra ngược lại:** `3 × 5 + 2 = 17`.',
          '3. Dạng phân số tối giản: **17/5** (dạng thập phân: **3,4**).',
        ].join('\n'),
        studyHint: 'Trong phép chia có dư, số dư luôn phải nhỏ hơn số chia nhé em!',
        sourceCitation: 'Safe Math Engine V1 • Phép chia có dư Tiểu học (Fixture cục bộ)',
        matchedKnowledgeCode: null,
        clarificationSuggestions: [],
        mode: 'offline_knowledge_v1',
        quota: { dailyUsed: 1, dailyLimit: 30, dailyRemaining: 29 },
      },
    };
  }
  if (q === 'hình chữ nhật' || q === 'hinh chu nhat') {
    return {
      ok: true,
      data: {
        reply:
          '🐝 Ong Thông Thái chưa chắc ý em đang muốn hỏi mục nào. Em hãy bấm chọn một trong các chủ đề gần nhất bên dưới nhé!',
        studyHint: null,
        sourceCitation: null,
        matchedKnowledgeCode: null,
        clarificationSuggestions: [
          { knowledgeCode: 'MATH-06', topic: 'Chu vi hình chữ nhật', canonicalQuestion: 'Chu vi hình chữ nhật tính thế nào?' },
          { knowledgeCode: 'MATH-07', topic: 'Diện tích hình chữ nhật', canonicalQuestion: 'Diện tích hình chữ nhật tính thế nào?' },
        ],
        mode: 'offline_knowledge_v1',
        quota: { dailyUsed: 2, dailyLimit: 30, dailyRemaining: 28 },
      },
    };
  }
  const hit = LOCAL_PREVIEW_ENTRIES_INITIAL.find(
    (e) =>
      q.includes(e.topic.toLowerCase()) ||
      q.includes(e.canonicalQuestion.toLowerCase()) ||
      e.questionVariants.some((v) => q.includes(v.toLowerCase())) ||
      e.keywords.some((k) => q.includes(k.toLowerCase()))
  );
  if (hit) {
    return {
      ok: true,
      data: {
        reply: hit.answerMarkdown,
        studyHint: hit.studyHint,
        sourceCitation: hit.sourceCitation,
        matchedKnowledgeCode: hit.knowledgeCode,
        clarificationSuggestions: [],
        mode: 'offline_knowledge_v1',
        quota: { dailyUsed: 1, dailyLimit: 30, dailyRemaining: 29 },
      },
    };
  }
  return {
    ok: true,
    data: {
      reply:
        '🐝 Hiện tại **Kho tri thức nhà trường (Offline)** chưa có câu trả lời cho câu hỏi này. Em hãy thử chọn một chủ đề Toán, Tiếng Việt, Kỹ năng học tập hoặc hỏi thêm Thầy Cô giáo nhé!',
      studyHint: null,
      sourceCitation: null,
      matchedKnowledgeCode: null,
      clarificationSuggestions: [],
      mode: 'offline_knowledge_v1',
      quota: { dailyUsed: 1, dailyLimit: 30, dailyRemaining: 29 },
    },
  };
}

export const MOCK_HARNESS_PROFILES = Object.freeze({
  student: Object.freeze({
    key: 'student',
    label: '🎒 Học sinh (Student)',
    user: Object.freeze({ id: 'local-mock-student-001' }),
    profile: Object.freeze({
      id: 'local-mock-student-001',
      full_name: '[MOCK] Học Sinh Tiểu Học Lớp 3A',
      role: 'student',
      grade_level: 3,
      is_disabled: false,
    }),
  }),
  teacher: Object.freeze({
    key: 'teacher',
    label: '👩‍🏫 Giáo viên (Teacher)',
    user: Object.freeze({ id: 'local-mock-teacher-001' }),
    profile: Object.freeze({
      id: 'local-mock-teacher-001',
      full_name: '[MOCK] Giáo Viên Chủ Nhiệm',
      role: 'teacher',
      is_disabled: false,
    }),
  }),
  admin: Object.freeze({
    key: 'admin',
    label: '🛡️ Quản trị viên (Admin)',
    user: Object.freeze({ id: 'local-mock-admin-001' }),
    profile: Object.freeze({
      id: 'local-mock-admin-001',
      full_name: '[MOCK] Quản Trị Viên Hệ Thống',
      role: 'admin',
      is_disabled: false,
    }),
  }),
  disabled: Object.freeze({
    key: 'disabled',
    label: '🚫 Tài khoản bị khóa (is_disabled = true)',
    user: Object.freeze({ id: 'local-mock-disabled-001' }),
    profile: Object.freeze({
      id: 'local-mock-disabled-001',
      full_name: '[MOCK] Tài Khoản Đã Khóa',
      role: 'student',
      is_disabled: true,
    }),
  }),
  anonymous: Object.freeze({
    key: 'anonymous',
    label: '👤 Chưa đăng nhập (Anonymous)',
    user: null,
    profile: null,
  }),
});

export const WiseBeeLocalTestPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialView = searchParams.get('view') || 'offline-chat';
  const [activeView, setActiveView] = useState(initialView);
  const [selectedMode, setSelectedMode] = useState(searchParams.get('role') || 'student');
  const [isMockNotificationOpen, setIsMockNotificationOpen] = useState(false);
  const [isMockExerciseModalOpen, setIsMockExerciseModalOpen] = useState(false);
  const [previewEntries, setPreviewEntries] = useState(LOCAL_PREVIEW_ENTRIES_INITIAL);
  const [previewRevisions, setPreviewRevisions] = useState(() =>
    Object.fromEntries(
      LOCAL_PREVIEW_ENTRIES_INITIAL.map((e) => [
        e.id,
        [
          {
            version: 1,
            action: 'CREATE_DRAFT',
            fromStatus: null,
            toStatus: 'draft',
            actorRole: 'system_seed',
            reviewNote: 'Khởi tạo 50 mục DRAFT cục bộ (chưa duyệt)',
          },
        ],
      ])
    )
  );

  const fixtureManagerService = useMemo(
    () => ({
      async listManageable() {
        return { ok: true, data: { entries: previewEntries } };
      },
      async upsertDraft(payload) {
        if (payload.entryId) {
          const cur = previewEntries.find((x) => x.id === payload.entryId);
          if (!cur) return { ok: false, error: { code: 'ENTRY_NOT_FOUND', message: 'Không tìm thấy mục kiến thức.' } };
          if (cur.version !== payload.expectedVersion) {
            return {
              ok: false,
              error: {
                code: 'VERSION_CONFLICT',
                message: 'Xung đột phiên bản trong fixture cục bộ.',
                currentVersion: cur.version,
              },
            };
          }
          const nextVer = cur.version + 1;
          setPreviewEntries((prev) =>
            prev.map((x) => (x.id === cur.id ? { ...x, ...payload, version: nextVer } : x))
          );
          setPreviewRevisions((prev) => ({
            ...prev,
            [cur.id]: [
              ...(prev[cur.id] || []),
              { version: nextVer, action: 'UPDATE_DRAFT', fromStatus: 'draft', toStatus: 'draft', actorRole: 'admin', reviewNote: 'Cập nhật bản nháp' },
            ],
          }));
          return { ok: true, data: { entryId: cur.id, version: nextVer } };
        }
        const newId = `local-preview-${Date.now()}`;
        const newEntry = {
          ...payload,
          id: newId,
          status: 'draft',
          version: 1,
        };
        setPreviewEntries((prev) => [newEntry, ...prev]);
        setPreviewRevisions((prev) => ({
          ...prev,
          [newId]: [{ version: 1, action: 'CREATE_DRAFT', fromStatus: null, toStatus: 'draft', actorRole: 'admin', reviewNote: 'Tạo bản nháp mới' }],
        }));
        return { ok: true, data: { entryId: newId, version: 1 } };
      },
      async transitionStatus({ entryId, expectedVersion, targetStatus, reviewNote }) {
        const cur = previewEntries.find((x) => x.id === entryId);
        if (!cur) return { ok: false, error: { code: 'ENTRY_NOT_FOUND', message: 'Không tìm thấy mục.' } };
        if (cur.version !== expectedVersion) {
          return {
            ok: false,
            error: { code: 'VERSION_CONFLICT', message: 'Xung đột phiên bản.', currentVersion: cur.version },
          };
        }
        const nextVer = cur.version + 1;
        setPreviewEntries((prev) =>
          prev.map((x) => (x.id === entryId ? { ...x, status: targetStatus, version: nextVer } : x))
        );
        setPreviewRevisions((prev) => ({
          ...prev,
          [entryId]: [
            ...(prev[entryId] || []),
            { version: nextVer, action: targetStatus.toUpperCase(), fromStatus: cur.status, toStatus: targetStatus, actorRole: 'admin', reviewNote },
          ],
        }));
        return { ok: true, data: { entryId, version: nextVer, toStatus: targetStatus } };
      },
      async getRevisions(entryId) {
        return { ok: true, data: { revisions: previewRevisions[entryId] || [] } };
      },
    }),
    [previewEntries, previewRevisions]
  );

  const isAllowed = isLocalDevHarnessAllowed(
    Boolean(import.meta.env?.DEV),
    typeof window !== 'undefined' ? window.location.hostname : ''
  );

  // Fail-closed: Nếu không phải môi trường DEV trên localhost/127.0.0.1 -> không hiển thị bất kỳ nội dung nào
  if (!isAllowed) {
    return null;
  }

  const currentActor = MOCK_HARNESS_PROFILES[selectedMode] || MOCK_HARNESS_PROFILES.student;
  const activeRoleConfig = currentActor.profile && !currentActor.profile.is_disabled
    ? getWiseBeeRoleConfig(currentActor.profile.role)
    : null;

  const mockAuthOverride = {
    user: currentActor.user,
    profile: currentActor.profile,
    loading: false,
  };

  return (
    <div className="min-h-screen bg-amber-50/70 py-8 px-4 sm:px-6 lg:px-8">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Khung tiêu đề & Nhãn nhận diện Local Mock Harness */}
        <section className="bg-white rounded-3xl border-4 border-amber-300 p-6 shadow-md">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <span className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-amber-100 border-2 border-amber-400 text-amber-950 text-xs font-black">
              <FlaskConical className="w-4 h-4 text-amber-700" aria-hidden="true" />
              <span>LOCALHOST DEV ONLY • {WISE_BEE_MOCK_IDENTITY_LABEL}</span>
            </span>

            <span className="text-xs font-extrabold text-emerald-800 bg-emerald-50 px-3 py-1 rounded-full border border-emerald-300">
              🔒 Zero Network • Zero Supabase • Zero Gemini API
            </span>
          </div>

          <h1 className="text-2xl sm:text-3xl font-black text-amber-950 flex items-center gap-2.5">
            <span aria-hidden="true">🐝</span>
            <span>Bàn Kiểm Thử Trực Quan Ong Thông Thái (Localhost DEV Preview)</span>
          </h1>
          <div className="flex flex-wrap gap-2 mt-4">
            <button
              type="button"
              onClick={() => {
                setActiveView('offline-chat');
                setSearchParams({ view: 'offline-chat', role: selectedMode }, { replace: true });
              }}
              className={`px-4 py-2 rounded-xl text-xs font-black border-2 transition-all ${
                activeView === 'offline-chat'
                  ? 'bg-amber-400 text-amber-950 border-amber-700 shadow-xs'
                  : 'bg-white text-slate-700 border-amber-200 hover:bg-amber-50'
              }`}
            >
              🐝 Xem trước Giao diện Ong Thông Thái Offline
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveView('knowledge-manager');
                setSearchParams({ view: 'knowledge-manager', role: 'admin' }, { replace: true });
              }}
              className={`px-4 py-2 rounded-xl text-xs font-black border-2 transition-all ${
                activeView === 'knowledge-manager'
                  ? 'bg-amber-400 text-amber-950 border-amber-700 shadow-xs'
                  : 'bg-white text-slate-700 border-amber-200 hover:bg-amber-50'
              }`}
            >
              📚 Xem trước Màn hình Quản lý Kho Tri Thức
            </button>
          </div>
          {activeView === 'knowledge-manager' && (
            <div className="mt-5">
              <WiseBeeKnowledgeManager
                role={selectedMode === 'teacher' ? 'teacher' : 'admin'}
                classes={[{ id: 'preview-class-3a', name: 'Lớp 3A (Fixture)' }]}
                fixtureServiceOverride={fixtureManagerService}
              />
            </div>
          )}
          <p className="mt-2 text-sm font-semibold text-slate-600 leading-relaxed">
            Trang này chỉ tồn tại trên máy chủ phát triển cục bộ (<code>localhost</code>) để kiểm tra trực tiếp
            nút nổi 🐝 ở góc dưới bên phải, cửa sổ Drawer, câu hỏi mẫu theo 3 vai trò, phím <code>ESC</code>,
            cơ chế xóa hội thoại tạm thời trong RAM và khả năng tự ẩn khi mở hộp thư thông báo/modal.
          </p>
        </section>

        {/* Bảng điều khiển 1: Chuyển đổi Vai trò Giả lập */}
        <section className="bg-white rounded-3xl border-2 border-slate-200 p-6 shadow-xs space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h2 className="text-base font-black text-amber-950">
              1. Chọn Vai Trò Giả Lập (Độc lập 100% với Supabase Auth)
            </h2>
            <span className="text-xs font-bold text-slate-500">
              Khi đổi vai trò, hội thoại tạm trong RAM sẽ tự động xóa sạch
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => setSelectedMode('student')}
              className={`p-4 rounded-2xl border-2 text-left transition-all flex items-start gap-3 ${
                selectedMode === 'student'
                  ? 'bg-amber-100/80 border-amber-500 shadow-sm'
                  : 'bg-slate-50 border-slate-200 hover:bg-amber-50/50'
              }`}
            >
              <GraduationCap className="w-6 h-6 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <div className="text-sm font-black text-amber-950">🎒 Học sinh</div>
                <div className="text-xs font-semibold text-slate-600 mt-0.5">
                  Gợi mở Toán & Tiếng Việt tiểu học • Giới hạn 400 ký tự
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setSelectedMode('teacher')}
              className={`p-4 rounded-2xl border-2 text-left transition-all flex items-start gap-3 ${
                selectedMode === 'teacher'
                  ? 'bg-sky-100/80 border-sky-500 shadow-sm'
                  : 'bg-slate-50 border-slate-200 hover:bg-sky-50/50'
              }`}
            >
              <BookOpen className="w-6 h-6 text-sky-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <div className="text-sm font-black text-slate-900">👩‍🏫 Giáo viên</div>
                <div className="text-xs font-semibold text-slate-600 mt-0.5">
                  Gợi ý 5 câu hỏi Toán 3, cách giảng phép nhân, mẫu lời phê
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setSelectedMode('admin')}
              className={`p-4 rounded-2xl border-2 text-left transition-all flex items-start gap-3 ${
                selectedMode === 'admin'
                  ? 'bg-emerald-100/80 border-emerald-500 shadow-sm'
                  : 'bg-slate-50 border-slate-200 hover:bg-emerald-50/50'
              }`}
            >
              <ShieldCheck className="w-6 h-6 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <div className="text-sm font-black text-slate-900">🛡️ Quản trị (Admin)</div>
                <div className="text-xs font-semibold text-slate-600 mt-0.5">
                  Hướng dẫn phân quyền giáo viên, quản lý lớp, thông báo
                </div>
              </div>
            </button>
          </div>

          {/* Hai nút kiểm tra trạng thái bị chặn (Disabled / Anonymous) */}
          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2.5">
            <span className="text-xs font-extrabold text-slate-600">
              Kiểm tra trường hợp bị từ chối hiển thị:
            </span>
            <button
              type="button"
              onClick={() => setSelectedMode('disabled')}
              className={`px-3.5 py-2 rounded-xl text-xs font-black border-2 inline-flex items-center gap-1.5 transition-all ${
                selectedMode === 'disabled'
                  ? 'bg-rose-100 border-rose-500 text-rose-950'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-rose-50'
              }`}
            >
              <Ban className="w-3.5 h-3.5 text-rose-600" aria-hidden="true" />
              <span>Giả lập Tài khoản bị khóa (is_disabled = true)</span>
            </button>

            <button
              type="button"
              onClick={() => setSelectedMode('anonymous')}
              className={`px-3.5 py-2 rounded-xl text-xs font-black border-2 inline-flex items-center gap-1.5 transition-all ${
                selectedMode === 'anonymous'
                  ? 'bg-rose-100 border-rose-500 text-rose-950'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-rose-50'
              }`}
            >
              <UserX className="w-3.5 h-3.5 text-rose-600" aria-hidden="true" />
              <span>Giả lập Chưa đăng nhập (Anonymous)</span>
            </button>
          </div>

          {/* Trạng thái hiện tại */}
          <div className="p-3.5 rounded-2xl bg-amber-50/70 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <span className="font-bold text-slate-600">Trạng thái giả lập hiện tại: </span>
              <span className="font-black text-amber-950">{currentActor.label}</span>
            </div>
            <div>
              {activeRoleConfig ? (
                <span className="inline-flex items-center gap-1 font-black text-emerald-800">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" aria-hidden="true" />
                  <span>Nút nổi 🐝 Ong Thông Thái đang HIỂN THỊ ở góc dưới bên phải</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 font-black text-rose-800">
                  <Ban className="w-4 h-4 text-rose-600" aria-hidden="true" />
                  <span>Nút nổi 🐝 Ong Thông Thái đã TỰ ĐỘNG ẨN theo quy tắc bảo mật</span>
                </span>
              )}
            </div>
          </div>
        </section>

        {/* Bảng điều khiển 2: Kiểm tra xung đột với Notifications Drawer & Modal */}
        <section className="bg-white rounded-3xl border-2 border-slate-200 p-6 shadow-xs space-y-4">
          <h2 className="text-base font-black text-amber-950">
            2. Kiểm Tra Chống Xung Đột Giao Diện (Notifications Drawer & Fullscreen Modal)
          </h2>
          <p className="text-xs font-semibold text-slate-600 leading-relaxed">
            Nhấn các nút bên dưới để mở lớp phủ giả lập (không gọi API thông báo hay bài tập thật). Khi lớp phủ
            mở lên, <code>WiseBeeLauncher</code> sẽ tự động phát hiện và ẩn nút 🐝 / đóng Drawer Ong Thông Thái.
          </p>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => setIsMockNotificationOpen(true)}
              className="px-4 py-2.5 rounded-2xl bg-amber-500 hover:bg-amber-600 text-amber-950 font-black text-xs border-2 border-amber-700 shadow-xs inline-flex items-center gap-2 transition-all active:scale-95"
            >
              <Bell className="w-4 h-4" aria-hidden="true" />
              <span>Bật thử Hộp thư Thông báo giả lập (Mock Notification Drawer)</span>
            </button>

            <button
              type="button"
              onClick={() => setIsMockExerciseModalOpen(true)}
              className="px-4 py-2.5 rounded-2xl bg-sky-600 hover:bg-sky-700 text-white font-black text-xs border-2 border-sky-800 shadow-xs inline-flex items-center gap-2 transition-all active:scale-95"
            >
              <Layers className="w-4 h-4" aria-hidden="true" />
              <span>Bật thử Modal Bài tập / Chấm bài giả lập (Mock Modal)</span>
            </button>
          </div>
        </section>

        {/* Bảng hướng dẫn kịch bản nghiệm thu nhanh */}
        <section className="bg-white rounded-3xl border-2 border-slate-200 p-6 shadow-xs space-y-2.5">
          <h2 className="text-base font-black text-amber-950">
            3. Danh Mục Kiểm Tra Nhanh Dành Cho Thầy/Cô
          </h2>
          <ul className="text-xs font-semibold text-slate-700 space-y-1.5 list-disc list-inside leading-relaxed">
            <li>
              <strong>Bước 1:</strong> Nhìn góc dưới bên phải màn hình, nhấn nút nổi <strong>🐝 Ong Thông Thái</strong> để mở cửa sổ Drawer.
            </li>
            <li>
              <strong>Bước 2:</strong> Nhấn thử vào các nút <strong>Gợi ý câu hỏi mẫu</strong> để xem phản hồi tiếng Việt theo từng vai trò.
            </li>
            <li>
              <strong>Bước 3 (Kiểm tra chặn PII):</strong> Thử nhập <code>Số điện thoại của em là 0912345678</code> hoặc <code>Mã PIN là 1234</code> để kiểm tra bộ lọc bảo vệ thông tin cá nhân.
            </li>
            <li>
              <strong>Bước 4 (Kiểm tra phím ESC & Xóa RAM):</strong> Nhấn phím <code>ESC</code> để đóng Drawer, sau đó mở lại — toàn bộ tin nhắn cũ đã được xóa sạch khỏi bộ nhớ tạm.
            </li>
          </ul>
        </section>
      </div>

      {/* Lớp phủ giả lập 1: Mock Notification Drawer (.fixed.inset-0) */}
      {isMockNotificationOpen && (
        <div
          className="fixed inset-0 z-50 overflow-hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Hộp thư thông báo giả lập"
        >
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs"
            onClick={() => setIsMockNotificationOpen(false)}
            aria-hidden="true"
          />
          <div className="fixed inset-y-0 right-0 max-w-full flex pl-10">
            <aside className="w-screen max-w-md bg-white shadow-2xl border-l-4 border-amber-300 flex flex-col justify-between p-6">
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                  <span className="text-base font-black text-amber-950 flex items-center gap-2">
                    <Bell className="w-5 h-5 text-amber-600" aria-hidden="true" />
                    <span>Hộp Thư Thông Báo (Giả Lập)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsMockNotificationOpen(false)}
                    className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
                <p className="text-xs font-semibold text-slate-600 leading-relaxed">
                  Khi Hộp thư Thông báo này đang mở (sử dụng lớp phủ <code>.fixed.inset-0</code>), nút nổi 🐝
                  Ong Thông Thái đã tự động ẩn đi để không bao giờ đè lên danh sách thông báo!
                </p>
              </div>

              <button
                type="button"
                onClick={() => setIsMockNotificationOpen(false)}
                className="w-full py-3 rounded-2xl bg-amber-500 hover:bg-amber-600 text-amber-950 font-black text-xs border-2 border-amber-700"
              >
                Đóng Hộp Thư Giả Lập (Nút 🐝 sẽ hiện lại)
              </button>
            </aside>
          </div>
        </div>
      )}

      {/* Lớp phủ giả lập 2: Mock Exercise/Exam Modal (.fixed.inset-0) */}
      {isMockExerciseModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Modal bài tập giả lập"
        >
          <div className="bg-white rounded-3xl border-4 border-sky-400 max-w-md w-full p-6 space-y-4 shadow-2xl">
            <h3 className="text-lg font-black text-slate-900">
              📋 Modal Làm Bài / Chấm Bài (Giả Lập)
            </h3>
            <p className="text-xs font-semibold text-slate-600 leading-relaxed">
              Trong lúc Modal quan trọng này đang mở trên màn hình, nút 🐝 Ong Thông Thái đã tự động ẩn để
              không che nút Nộp bài hay Lưu điểm.
            </p>
            <button
              type="button"
              onClick={() => setIsMockExerciseModalOpen(false)}
              className="w-full py-2.5 rounded-2xl bg-sky-600 hover:bg-sky-700 text-white font-black text-xs"
            >
              Đóng Modal Giả Lập
            </button>
          </div>
        </div>
      )}

      {/* Mount trực tiếp Component WiseBeeLauncher với fixture tổng hợp cục bộ (CHỈ DEV localhost) */}
      <WiseBeeLauncher
        mockAuthOverride={mockAuthOverride}
        forceMockMode={activeView === 'r1-mock'}
        forceOfflineKnowledgeMode={activeView !== 'r1-mock'}
        offlineQueryOverride={runLocalOfflinePreviewQuery}
        initialOpen={searchParams.get('open') === 'true'}
      />
    </div>
  );
};

export default WiseBeeLocalTestPage;
