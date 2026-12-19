// src/components/wise-bee/WiseBeeKnowledgeManager.jsx
// Màn hình Quản lý & Kiểm duyệt Kho Tri Thức Ong Thông Thái V1 dành cho Admin & Giáo viên
// * Giao diện gọn nhẹ, Việt hóa 100% trạng thái/môn học/lịch sử, tôn trọng phân quyền server-only RPC qua Edge Function.

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  BookOpen,
  Plus,
  Search,
  Edit3,
  Send,
  CheckCircle2,
  Archive,
  RotateCcw,
  History,
  AlertTriangle,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  WISE_BEE_OFFLINE_SUBJECT_OPTIONS,
  WISE_BEE_OFFLINE_SUBJECT_LABELS,
  WISE_BEE_OFFLINE_STATUS_META,
  WISE_BEE_OFFLINE_ACTION_LABELS,
  isWiseBeeOfflineFeatureEnabled,
  listManageableKnowledge,
  upsertDraftKnowledge,
  transitionKnowledgeStatus,
  getKnowledgeRevisions,
} from '../../services/wiseBeeKnowledgeClient.js';
import { WiseBeeMascot } from './WiseBeeMascot.jsx';

const GRADE_OPTIONS = [
  { value: 'ALL', label: 'Tất cả khối' },
  { value: '0', label: 'Toàn trường' },
  { value: '1', label: 'Lớp 1' },
  { value: '2', label: 'Lớp 2' },
  { value: '3', label: 'Lớp 3' },
  { value: '4', label: 'Lớp 4' },
  { value: '5', label: 'Lớp 5' },
];

const EMPTY_FORM = {
  id: null,
  version: null,
  knowledgeCode: '',
  subject: 'toan',
  gradeLevel: 3,
  topic: '',
  scopeType: 'school',
  classId: '',
  canonicalQuestion: '',
  questionVariantsText: '',
  keywordsText: '',
  answerMarkdown: '',
  studyHint: '',
  sourceCitation: '',
};

function parseLineOrCommaList(rawText) {
  if (typeof rawText !== 'string') return [];
  return rawText
    .split(/\r?\n|,/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function getStatusLabel(statusKey) {
  return WISE_BEE_OFFLINE_STATUS_META[statusKey]?.label || statusKey;
}

function getRoleLabel(roleKey) {
  if (roleKey === 'admin') return 'Quản trị viên';
  if (roleKey === 'teacher') return 'Giáo viên';
  if (roleKey === 'system_seed') return 'Dữ liệu mẫu ban đầu';
  return roleKey || 'Hệ thống';
}

export const WiseBeeKnowledgeManager = ({
  role = 'admin',
  classes = [],
  fixtureServiceOverride = null, // Chỉ dùng trong DEV localhost visual harness
}) => {
  const isAdmin = role === 'admin';
  const isTeacher = role === 'teacher';
  const useLocalFixture = Boolean(import.meta.env?.DEV && fixtureServiceOverride);

  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [bannerError, setBannerError] = useState(null);
  const [toastMsg, setToastMsg] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('ALL');
  const [gradeFilter, setGradeFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');

  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [formState, setFormState] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [conflictInfo, setConflictInfo] = useState(null);

  const [revisionModalEntry, setRevisionModalEntry] = useState(null);
  const [revisions, setRevisions] = useState([]);
  const [loadingRevisions, setLoadingRevisions] = useState(false);

  const serviceOptions = useMemo(
    () => ({
      featureEnabled:
        useLocalFixture ||
        (typeof import.meta !== 'undefined' && import.meta.env
          ? isWiseBeeOfflineFeatureEnabled(import.meta.env)
          : false),
    }),
    [useLocalFixture]
  );

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 4000);
  };

  const loadEntries = useCallback(async () => {
    setLoading(true);
    setBannerError(null);
    setConflictInfo(null);

    const res = useLocalFixture
      ? await fixtureServiceOverride.listManageable({ role })
      : await listManageableKnowledge({}, serviceOptions);

    setLoading(false);
    if (!res.ok) {
      setEntries([]);
      setBannerError(res.error?.message || 'Không thể tải danh sách kho tri thức.');
      return;
    }
    setEntries(Array.isArray(res.data?.entries) ? res.data.entries : []);
  }, [useLocalFixture, fixtureServiceOverride, role, serviceOptions]);

  useEffect(() => {
    loadEntries();
  }, [loadEntries]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((item) => {
      if (subjectFilter !== 'ALL' && item.subject !== subjectFilter) return false;
      if (gradeFilter !== 'ALL' && String(item.gradeLevel) !== gradeFilter) return false;
      if (statusFilter !== 'ALL' && item.status !== statusFilter) return false;
      if (q) {
        const hay = `${item.knowledgeCode} ${item.topic} ${item.canonicalQuestion} ${(item.keywords || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [entries, searchQuery, subjectFilter, gradeFilter, statusFilter]);

  const statusCounts = useMemo(() => {
    const counts = { total: entries.length, draft: 0, review: 0, published: 0, archived: 0 };
    for (const e of entries) {
      if (counts[e.status] !== undefined) counts[e.status] += 1;
    }
    return counts;
  }, [entries]);

  const openCreateModal = () => {
    setConflictInfo(null);
    setBannerError(null);
    setFormState({
      ...EMPTY_FORM,
      scopeType: isTeacher ? 'class' : 'school',
      classId: isTeacher && classes.length > 0 ? classes[0].id : '',
    });
    setIsEditorOpen(true);
  };

  const openEditModal = (entry) => {
    setConflictInfo(null);
    setBannerError(null);
    setFormState({
      id: entry.id,
      version: entry.version,
      knowledgeCode: entry.knowledgeCode || '',
      subject: entry.subject || 'toan',
      gradeLevel: typeof entry.gradeLevel === 'number' ? entry.gradeLevel : 0,
      topic: entry.topic || '',
      scopeType: entry.scopeType || 'school',
      classId: entry.classId || '',
      canonicalQuestion: entry.canonicalQuestion || '',
      questionVariantsText: (entry.questionVariants || []).join('\n'),
      keywordsText: (entry.keywords || []).join(', '),
      answerMarkdown: entry.answerMarkdown || '',
      studyHint: entry.studyHint || '',
      sourceCitation: entry.sourceCitation || '',
    });
    setIsEditorOpen(true);
  };

  const handleSaveDraft = async (event) => {
    event.preventDefault();
    setSaving(true);
    setConflictInfo(null);
    setBannerError(null);

    const payload = {
      entryId: formState.id,
      expectedVersion: formState.id ? formState.version : null,
      knowledgeCode: formState.knowledgeCode.trim(),
      subject: formState.subject,
      gradeLevel: Number(formState.gradeLevel) || 0,
      topic: formState.topic.trim(),
      scopeType: isTeacher ? 'class' : formState.scopeType,
      classId:
        (isTeacher || formState.scopeType === 'class') && formState.classId
          ? formState.classId
          : null,
      canonicalQuestion: formState.canonicalQuestion.trim(),
      questionVariants: parseLineOrCommaList(formState.questionVariantsText),
      keywords: parseLineOrCommaList(formState.keywordsText),
      answerMarkdown: formState.answerMarkdown.trim(),
      studyHint: formState.studyHint.trim() || null,
      sourceCitation: formState.sourceCitation.trim(),
    };

    const res = useLocalFixture
      ? await fixtureServiceOverride.upsertDraft(payload, { role })
      : await upsertDraftKnowledge(payload, serviceOptions);

    setSaving(false);
    if (!res.ok) {
      if (res.error?.code === 'VERSION_CONFLICT') {
        setConflictInfo({
          message: res.error.message,
          currentVersion: res.error.currentVersion,
        });
      } else {
        setBannerError(res.error?.message || 'Không thể lưu bản nháp.');
      }
      return;
    }

    setIsEditorOpen(false);
    showToast(formState.id ? 'Đã cập nhật bản nháp thành công!' : 'Đã tạo bản nháp mới!');
    await loadEntries();
  };

  const handleTransition = async (entry, targetStatus, reviewNote = null) => {
    setBannerError(null);
    setConflictInfo(null);

    const payload = {
      entryId: entry.id,
      expectedVersion: entry.version,
      targetStatus,
      reviewNote,
    };

    const res = useLocalFixture
      ? await fixtureServiceOverride.transitionStatus(payload, { role })
      : await transitionKnowledgeStatus(payload, serviceOptions);

    if (!res.ok) {
      if (res.error?.code === 'VERSION_CONFLICT') {
        setConflictInfo({
          message: `Xung đột phiên bản ở mục ${entry.knowledgeCode} (đang xem bản ${entry.version}, máy chủ đã ở bản ${res.error.currentVersion || '?'}). Vui lòng tải lại danh sách.`,
          currentVersion: res.error.currentVersion,
        });
      } else {
        setBannerError(res.error?.message || 'Không thể chuyển trạng thái mục kiến thức.');
      }
      return;
    }

    showToast(`Đã chuyển ${entry.knowledgeCode} sang "${getStatusLabel(targetStatus)}" (bản ${res.data?.version || entry.version + 1})`);
    await loadEntries();
  };

  const openRevisionHistory = async (entry) => {
    setRevisionModalEntry(entry);
    setRevisions([]);
    setLoadingRevisions(true);
    const res = useLocalFixture
      ? await fixtureServiceOverride.getRevisions(entry.id, { role })
      : await getKnowledgeRevisions(entry.id, serviceOptions);
    setLoadingRevisions(false);
    if (res.ok && Array.isArray(res.data?.revisions)) {
      setRevisions(res.data.revisions);
    } else {
      setBannerError(res.error?.message || 'Không thể tải lịch sử chỉnh sửa.');
    }
  };

  return (
    <div className="space-y-4">
      {/* Header gọn gàng, sạch sẽ, bỏ chi tiết trang trí thừa */}
      <section className="bg-[#FFFDF5] rounded-2xl border border-amber-200 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <WiseBeeMascot size="md" />
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-black text-amber-950 leading-tight">
                Quản Lý Kho Tri Thức Ong Thông Thái
              </h2>
              <p className="text-xs font-medium text-slate-600 mt-0.5">
                {isAdmin
                  ? 'Quy trình duyệt: Bản nháp → Chờ duyệt → Đã xuất bản → Đã lưu trữ • Không tự xuất bản, chưa kết nối AI ngoài.'
                  : 'Soạn bản nháp cho lớp phụ trách và gửi Quản trị viên phê duyệt.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={loadEntries}
              className="px-3 py-2 rounded-xl bg-white hover:bg-amber-50 text-amber-950 font-bold text-xs border border-amber-200 flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Tải lại</span>
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="px-3.5 py-2 rounded-xl bg-[#FACC15] hover:bg-[#EAB308] text-amber-950 font-extrabold text-xs border border-amber-400 shadow-xs flex items-center gap-1.5 transition-all"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Thêm bản nháp</span>
            </button>
          </div>
        </div>

        {/* Thống kê gọn bằng tiếng Việt */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <div className="bg-white rounded-xl border border-amber-200/80 px-3 py-2">
            <div className="text-[11px] font-semibold text-slate-500">Tổng số mục</div>
            <div className="text-lg font-black text-amber-950">{statusCounts.total}</div>
          </div>
          <div className="bg-amber-50/70 rounded-xl border border-amber-200 px-3 py-2">
            <div className="text-[11px] font-semibold text-amber-900">Bản nháp</div>
            <div className="text-lg font-black text-amber-950">{statusCounts.draft}</div>
          </div>
          <div className="bg-sky-50/70 rounded-xl border border-sky-200 px-3 py-2">
            <div className="text-[11px] font-semibold text-sky-800">Chờ duyệt</div>
            <div className="text-lg font-black text-sky-950">{statusCounts.review}</div>
          </div>
          <div className="bg-emerald-50/70 rounded-xl border border-emerald-200 px-3 py-2">
            <div className="text-[11px] font-semibold text-emerald-800">Đã xuất bản</div>
            <div className="text-lg font-black text-emerald-950">{statusCounts.published}</div>
          </div>
          <div className="bg-slate-50 rounded-xl border border-slate-200 px-3 py-2">
            <div className="text-[11px] font-semibold text-slate-600">Đã lưu trữ</div>
            <div className="text-lg font-black text-slate-800">{statusCounts.archived}</div>
          </div>
        </div>
      </section>

      {toastMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
          <span>{toastMsg}</span>
        </div>
      )}

      {conflictInfo && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2 text-xs font-semibold">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{conflictInfo.message}</span>
          </div>
          <button
            type="button"
            onClick={loadEntries}
            className="px-3 py-1.5 rounded-lg bg-[#FACC15] hover:bg-[#EAB308] text-amber-950 font-bold text-xs border border-amber-400"
          >
            Tải phiên bản mới nhất
          </button>
        </div>
      )}

      {bannerError && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs font-semibold flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" aria-hidden="true" />
          <span>{bannerError}</span>
        </div>
      )}

      {/* Thanh tìm kiếm & lọc */}
      <section className="bg-white rounded-2xl border border-amber-200/90 p-3 flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-amber-600 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm theo chủ đề, câu hỏi, từ khóa hoặc mã..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-amber-200 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-yellow-300"
          />
        </div>

        <select
          value={subjectFilter}
          onChange={(e) => setSubjectFilter(e.target.value)}
          aria-label="Lọc theo môn học"
          className="px-3 py-2 rounded-xl border border-amber-200 text-xs font-semibold text-slate-800 bg-[#FFFDF9]"
        >
          <option value="ALL">Tất cả môn học</option>
          {WISE_BEE_OFFLINE_SUBJECT_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          value={gradeFilter}
          onChange={(e) => setGradeFilter(e.target.value)}
          aria-label="Lọc theo khối lớp"
          className="px-3 py-2 rounded-xl border border-amber-200 text-xs font-semibold text-slate-800 bg-[#FFFDF9]"
        >
          {GRADE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Lọc theo trạng thái"
          className="px-3 py-2 rounded-xl border border-amber-200 text-xs font-semibold text-slate-800 bg-[#FFFDF9]"
        >
          <option value="ALL">Tất cả trạng thái</option>
          <option value="draft">Bản nháp</option>
          <option value="review">Chờ duyệt</option>
          <option value="published">Đã xuất bản</option>
          <option value="archived">Đã lưu trữ</option>
        </select>
      </section>

      {/* Bảng danh sách kiến thức */}
      <section className="bg-white rounded-2xl border border-amber-200/90 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#FFFBEB] border-b border-amber-200 text-[11px] font-bold text-amber-950">
                <th className="py-2.5 px-3.5">Chủ đề & Câu hỏi</th>
                <th className="py-2.5 px-3">Môn / Khối</th>
                <th className="py-2.5 px-3">Phạm vi</th>
                <th className="py-2.5 px-3">Trạng thái</th>
                <th className="py-2.5 px-3 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-amber-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center font-semibold text-amber-900">
                    Đang tải danh sách kho tri thức...
                  </td>
                </tr>
              ) : filteredEntries.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center font-medium text-slate-500">
                    Chưa có mục kiến thức nào phù hợp bộ lọc hiện tại.
                  </td>
                </tr>
              ) : (
                filteredEntries.map((entry) => {
                  const statusMeta =
                    WISE_BEE_OFFLINE_STATUS_META[entry.status] || WISE_BEE_OFFLINE_STATUS_META.draft;
                  const canTeacherPublish = isTeacher && entry.scopeType === 'class' && entry.canPublishClass === true;
                  const canPublish = isAdmin || canTeacherPublish;
                  const subjectLabel = WISE_BEE_OFFLINE_SUBJECT_LABELS[entry.subject] || entry.subject;

                  return (
                    <tr key={entry.id} className="hover:bg-amber-50/30 transition-colors">
                      <td className="py-3 px-3.5 align-top max-w-xs">
                        <div className="font-bold text-slate-900">{entry.topic}</div>
                        <div className="text-[11px] text-slate-500 line-clamp-2 mt-0.5">
                          {entry.canonicalQuestion}
                        </div>
                        <div className="text-[10px] font-semibold text-slate-400 mt-1">
                          Mã: {entry.knowledgeCode} • Bản {entry.version}
                        </div>
                      </td>
                      <td className="py-3 px-3 align-top whitespace-nowrap">
                        <div className="font-semibold text-slate-800">{subjectLabel}</div>
                        <div className="text-[11px] text-slate-500">
                          {entry.gradeLevel === 0 ? 'Toàn trường' : `Khối ${entry.gradeLevel}`}
                        </div>
                      </td>
                      <td className="py-3 px-3 align-top whitespace-nowrap">
                        <span className="inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-900 border border-amber-200/80">
                          {entry.scopeType === 'school' ? 'Toàn trường' : 'Theo lớp'}
                        </span>
                      </td>
                      <td className="py-3 px-3 align-top whitespace-nowrap">
                        <span
                          className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${statusMeta.badgeClass}`}
                        >
                          {statusMeta.label}
                        </span>
                      </td>
                      <td className="py-3 px-3 align-top text-right">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          {entry.status === 'draft' && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditModal(entry)}
                                className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-50 text-amber-950 font-semibold border border-amber-200 inline-flex items-center gap-1"
                              >
                                <Edit3 className="w-3 h-3" aria-hidden="true" />
                                <span>Sửa</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleTransition(entry, 'review', 'Gửi duyệt nội dung')}
                                className="px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-900 font-semibold border border-sky-200 inline-flex items-center gap-1"
                              >
                                <Send className="w-3 h-3" aria-hidden="true" />
                                <span>Gửi duyệt</span>
                              </button>
                            </>
                          )}

                          {entry.status === 'review' && (
                            <>
                              {canPublish && (
                                <button
                                  type="button"
                                  onClick={() => handleTransition(entry, 'published', 'Phê duyệt xuất bản')}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-900 font-bold border border-emerald-300 inline-flex items-center gap-1"
                                >
                                  <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                                  <span>Duyệt & xuất bản</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleTransition(entry, 'draft', 'Trả về bản nháp để chỉnh sửa')}
                                className="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-950 font-semibold border border-amber-200 inline-flex items-center gap-1"
                              >
                                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                                <span>Trả về nháp</span>
                              </button>
                            </>
                          )}

                          {entry.status === 'published' && canPublish && (
                            <button
                              type="button"
                              onClick={() => handleTransition(entry, 'archived', 'Lưu trữ mục kiến thức')}
                              className="px-2.5 py-1 rounded-lg bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold border border-slate-200 inline-flex items-center gap-1"
                            >
                              <Archive className="w-3 h-3" aria-hidden="true" />
                              <span>Lưu trữ</span>
                            </button>
                          )}

                          {entry.status === 'archived' && isAdmin && (
                            <button
                              type="button"
                              onClick={() => handleTransition(entry, 'draft', 'Khôi phục về bản nháp')}
                              className="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-950 font-semibold border border-amber-200 inline-flex items-center gap-1"
                            >
                              <RotateCcw className="w-3 h-3" aria-hidden="true" />
                              <span>Khôi phục nháp</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => openRevisionHistory(entry)}
                            className="px-2.5 py-1 rounded-lg bg-white hover:bg-slate-50 text-slate-600 font-semibold border border-slate-200 inline-flex items-center gap-1"
                          >
                            <History className="w-3 h-3" aria-hidden="true" />
                            <span>Lịch sử</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Modal tạo / chỉnh sửa bản nháp */}
      {isEditorOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={formState.id ? 'Chỉnh sửa bản nháp kiến thức' : 'Thêm bản nháp kiến thức mới'}
        >
          <div className="bg-white rounded-2xl border border-amber-300 max-w-2xl w-full max-h-[90vh] overflow-y-auto p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b border-amber-100 pb-3">
              <h3 className="text-base font-black text-amber-950 flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-amber-600" aria-hidden="true" />
                <span>
                  {formState.id
                    ? `Chỉnh sửa bản nháp (${formState.knowledgeCode} • Bản ${formState.version})`
                    : 'Thêm bản nháp kiến thức mới'}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => setIsEditorOpen(false)}
                className="p-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-950"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveDraft} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <span className="font-bold text-amber-950">Mã quản lý *</span>
                  <input
                    required
                    disabled={Boolean(formState.id)}
                    value={formState.knowledgeCode}
                    onChange={(e) => setFormState((s) => ({ ...s, knowledgeCode: e.target.value }))}
                    placeholder="VD: MATH-21"
                    className="w-full px-3 py-2 rounded-xl border border-amber-200 font-semibold disabled:bg-slate-100"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-bold text-amber-950">Môn học *</span>
                  <select
                    value={formState.subject}
                    onChange={(e) => setFormState((s) => ({ ...s, subject: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl border border-amber-200 font-semibold"
                  >
                    {WISE_BEE_OFFLINE_SUBJECT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="font-bold text-amber-950">Khối lớp *</span>
                  <select
                    value={String(formState.gradeLevel)}
                    onChange={(e) => setFormState((s) => ({ ...s, gradeLevel: Number(e.target.value) }))}
                    className="w-full px-3 py-2 rounded-xl border border-amber-200 font-semibold"
                  >
                    {GRADE_OPTIONS.filter((g) => g.value !== 'ALL').map((g) => (
                      <option key={g.value} value={g.value}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-bold text-amber-950">Chủ đề *</span>
                  <input
                    required
                    value={formState.topic}
                    onChange={(e) => setFormState((s) => ({ ...s, topic: e.target.value }))}
                    placeholder="VD: Chu vi hình tam giác"
                    className="w-full px-3 py-2 rounded-xl border border-amber-200 font-medium"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-bold text-amber-950">Nguồn kiến thức *</span>
                  <input
                    required
                    value={formState.sourceCitation}
                    onChange={(e) => setFormState((s) => ({ ...s, sourceCitation: e.target.value }))}
                    placeholder="VD: SGK Toán 3 — Chương trình GDPT 2018"
                    className="w-full px-3 py-2 rounded-xl border border-amber-200 font-medium"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-bold text-amber-950">Câu hỏi chính *</span>
                <input
                  required
                  value={formState.canonicalQuestion}
                  onChange={(e) => setFormState((s) => ({ ...s, canonicalQuestion: e.target.value }))}
                  placeholder="VD: Muốn tính chu vi hình tam giác ta làm thế nào?"
                  className="w-full px-3 py-2 rounded-xl border border-amber-200 font-medium"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-bold text-amber-950">Từ khóa (cách nhau bằng dấu phẩy) *</span>
                  <input
                    required
                    value={formState.keywordsText}
                    onChange={(e) => setFormState((s) => ({ ...s, keywordsText: e.target.value }))}
                    placeholder="chu vi tam giác, tổng độ dài 3 cạnh"
                    className="w-full px-3 py-2 rounded-xl border border-amber-200 font-medium"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-bold text-amber-950">Cách hỏi khác (mỗi dòng 1 câu)</span>
                  <textarea
                    rows={2}
                    value={formState.questionVariantsText}
                    onChange={(e) => setFormState((s) => ({ ...s, questionVariantsText: e.target.value }))}
                    placeholder="cách tính chu vi hình tam giác"
                    className="w-full px-3 py-2 rounded-xl border border-amber-200 font-medium"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-bold text-amber-950">Câu trả lời chuẩn *</span>
                <textarea
                  required
                  rows={4}
                  value={formState.answerMarkdown}
                  onChange={(e) => setFormState((s) => ({ ...s, answerMarkdown: e.target.value }))}
                  placeholder="Muốn tính **chu vi hình tam giác**, ta tính tổng độ dài 3 cạnh (cùng đơn vị đo)..."
                  className="w-full px-3 py-2 rounded-xl border border-amber-200 font-medium"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-bold text-amber-950">Gợi ý tự học</span>
                <input
                  value={formState.studyHint}
                  onChange={(e) => setFormState((s) => ({ ...s, studyHint: e.target.value }))}
                  placeholder="VD: Nhớ đổi 3 cạnh về cùng đơn vị cm trước khi cộng nhé!"
                  className="w-full px-3 py-2 rounded-xl border border-amber-200 font-medium"
                />
              </label>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-amber-100">
                <button
                  type="button"
                  onClick={() => setIsEditorOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-xl bg-[#FACC15] hover:bg-[#EAB308] text-amber-950 font-extrabold border border-amber-400 disabled:opacity-50"
                >
                  {saving ? 'Đang lưu...' : 'Lưu bản nháp'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Lịch sử chỉnh sửa bằng tiếng Việt */}
      {revisionModalEntry && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Lịch sử chỉnh sửa mục kiến thức"
        >
          <div className="bg-white rounded-2xl border border-amber-300 max-w-xl w-full max-h-[85vh] overflow-y-auto p-5 space-y-3 shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b border-amber-100 pb-3">
              <h3 className="text-base font-black text-amber-950 flex items-center gap-2">
                <History className="w-4 h-4 text-amber-600" aria-hidden="true" />
                <span>Lịch sử chỉnh sửa • {revisionModalEntry.topic}</span>
              </h3>
              <button
                type="button"
                onClick={() => setRevisionModalEntry(null)}
                className="p-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-950"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {loadingRevisions ? (
              <p className="text-xs font-semibold text-amber-900 py-4 text-center">Đang tải lịch sử...</p>
            ) : revisions.length === 0 ? (
              <p className="text-xs font-medium text-slate-500 py-4 text-center">Chưa có bản ghi lịch sử.</p>
            ) : (
              <ol className="space-y-2">
                {revisions.map((rev) => (
                  <li
                    key={`${rev.version}-${rev.action}`}
                    className="p-3 rounded-xl bg-[#FFFDF7] border border-amber-200/80 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-bold text-amber-950">
                        Bản {rev.version} • {WISE_BEE_OFFLINE_ACTION_LABELS[rev.action] || rev.action}
                      </span>
                      <span className="text-[11px] font-medium text-slate-600">
                        {rev.fromStatus ? `${getStatusLabel(rev.fromStatus)} → ` : ''}
                        {getStatusLabel(rev.toStatus)} • {getRoleLabel(rev.actorRole)}
                      </span>
                    </div>
                    {rev.reviewNote && (
                      <p className="text-slate-600 font-medium">Ghi chú: {rev.reviewNote}</p>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
