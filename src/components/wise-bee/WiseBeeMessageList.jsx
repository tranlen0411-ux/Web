// src/components/wise-bee/WiseBeeMessageList.jsx
// Hiển thị danh sách hội thoại Ong Thông Thái (Markdown an toàn React-only chống XSS),
// dùng mascot 3D nhất quán, ẩn mã kỹ thuật với học sinh và hiển thị nguồn kiến thức tiếng Việt dễ hiểu.

import React, { useEffect, useRef } from 'react';
import { User, AlertTriangle, RefreshCw, Lightbulb, BookMarked, HelpCircle } from 'lucide-react';
import {
  getWiseBeeRoleConfig,
  WISE_BEE_MOCK_IDENTITY_LABEL,
  tokenizeWiseBeeFormattedText,
} from '../../services/wiseBeeClient.js';
import { WISE_BEE_LIVE_IDENTITY_LABEL } from '../../services/wiseBeeLiveClient.js';
import { formatFriendlySourceCitation } from '../../services/wiseBeeKnowledgeClient.js';
import { WiseBeeMascot } from './WiseBeeMascot.jsx';

function renderInlineSegments(segments, keyPrefix) {
  return segments.map((seg, idx) => {
    const key = `${keyPrefix}-seg-${idx}`;
    if (seg.type === 'bold') {
      return (
        <strong key={key} className="font-extrabold text-amber-950">
          {seg.value}
        </strong>
      );
    }
    if (seg.type === 'code') {
      return (
        <code
          key={key}
          className="px-1.5 py-0.5 rounded-md bg-[#FEF9C3] text-amber-950 font-mono text-xs border border-amber-200/80"
        >
          {seg.value}
        </code>
      );
    }
    return <React.Fragment key={key}>{seg.value}</React.Fragment>;
  });
}

export function renderSafeWiseBeeMarkdown(text, messageId = 'msg') {
  const blocks = tokenizeWiseBeeFormattedText(text);

  return (
    <div className="space-y-1.5 text-sm font-medium text-slate-800 leading-relaxed break-words">
      {blocks.map((block, lineIdx) => {
        const lineKey = `${messageId}-line-${lineIdx}`;

        if (block.type === 'empty') {
          return <div key={lineKey} className="h-1" aria-hidden="true" />;
        }

        if (block.type === 'heading') {
          return (
            <h3
              key={lineKey}
              className="text-sm font-extrabold text-amber-950 pt-0.5 leading-snug"
            >
              {renderInlineSegments(block.segments, lineKey)}
            </h3>
          );
        }

        if (block.type === 'code_block') {
          return (
            <pre
              key={lineKey}
              className="p-2.5 rounded-xl bg-slate-900 text-amber-100 text-xs font-mono overflow-x-auto border border-slate-700"
            >
              <code>{block.value}</code>
            </pre>
          );
        }

        if (block.type === 'bullet') {
          return (
            <div key={lineKey} className="flex items-start gap-2 pl-1">
              <span className="font-black text-amber-600 select-none shrink-0" aria-hidden="true">
                {block.marker}
              </span>
              <span className="flex-1">{renderInlineSegments(block.segments, lineKey)}</span>
            </div>
          );
        }

        if (block.type === 'numbered') {
          return (
            <div key={lineKey} className="flex items-start gap-2 pl-0.5">
              <span className="font-extrabold text-amber-800 select-none shrink-0">
                {block.marker}
              </span>
              <span className="flex-1">{renderInlineSegments(block.segments, lineKey)}</span>
            </div>
          );
        }

        return (
          <p key={lineKey} className="leading-relaxed">
            {renderInlineSegments(block.segments, lineKey)}
          </p>
        );
      })}
    </div>
  );
}

export const WiseBeeMessageList = ({
  role,
  messages = [],
  isLoading = false,
  isLiveMode = false,
  isOfflineKnowledgeMode = false,
  error = null,
  onRetryLastQuestion,
  onSelectClarification,
}) => {
  const bottomAnchorRef = useRef(null);
  const roleConfig = getWiseBeeRoleConfig(role);
  const isStudent = role === 'student';

  useEffect(() => {
    if (bottomAnchorRef.current && typeof bottomAnchorRef.current.scrollIntoView === 'function') {
      bottomAnchorRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages.length, isLoading, error]);

  if (!roleConfig) return null;

  const greetingText = isOfflineKnowledgeMode
    ? 'Chào bạn nhỏ! Mình là **Ong Thông Thái** — trợ lý tra cứu **Kho tri thức nhà trường** (chưa kết nối AI ngoài). Em muốn hỏi Toán, Tiếng Việt hay cách dùng Học Vui nào?'
    : roleConfig.greeting;

  return (
    <div
      className="flex-1 overflow-y-auto p-3.5 sm:p-4 space-y-3 bg-[#FFFDF8]"
      role="log"
      aria-live="polite"
      aria-label="Lịch sử cuộc trò chuyện tạm thời trong phiên"
    >
      {/* Lời chào mở đầu gọn nhẹ với mascot 3D */}
      <article
        className="p-3.5 rounded-2xl bg-white border border-amber-200/90 shadow-xs text-slate-800"
        aria-label="Lời chào từ Ong Thông Thái"
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="inline-flex items-center gap-2">
            <WiseBeeMascot size="sm" />
            <span className="text-xs font-extrabold text-amber-950">
              {isOfflineKnowledgeMode
                ? 'Ong Thông Thái'
                : isLiveMode
                ? 'Ong Thông Thái'
                : 'Ong Thông Thái (Mô phỏng)'}
            </span>
          </div>

          {!isOfflineKnowledgeMode && (
            <span className="text-[10px] font-bold text-amber-900 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
              {isLiveMode ? WISE_BEE_LIVE_IDENTITY_LABEL : WISE_BEE_MOCK_IDENTITY_LABEL}
            </span>
          )}
        </div>

        {renderSafeWiseBeeMarkdown(greetingText, 'greeting')}
      </article>

      {/* Danh sách tin nhắn trong phiên (Chỉ lưu trong RAM) */}
      {messages.map((msg) => {
        const isUser = msg.sender === 'user';
        const isOfflineMsg = msg.mode === 'offline_knowledge_v1';
        const friendlyCitation = formatFriendlySourceCitation(msg.sourceCitation, role);

        return (
          <article
            key={msg.id}
            className={`p-3.5 rounded-2xl border transition-all ${
              isUser
                ? 'ml-8 bg-[#FEF3C7] text-amber-950 border-amber-300/90 shadow-xs'
                : 'mr-1.5 bg-white text-slate-800 border-amber-200/90 shadow-xs'
            }`}
            aria-label={isUser ? 'Câu hỏi của bạn' : 'Câu trả lời từ Ong Thông Thái'}
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              {isUser ? (
                <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-amber-900/80">
                  <User className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Câu hỏi của bạn</span>
                </span>
              ) : (
                <div className="inline-flex items-center gap-2">
                  <WiseBeeMascot size="sm" />
                  <span className="text-xs font-extrabold text-amber-950">
                    {isOfflineMsg
                      ? 'Ong Thông Thái'
                      : msg.mode === 'gemini_live'
                      ? 'Ong Thông Thái'
                      : 'Ong Thông Thái (Mô phỏng)'}
                  </span>
                </div>
              )}

              {/* Ẩn mã kỹ thuật (MATH-06...) khỏi giao diện Học sinh; chỉ hiện cho Giáo viên & Admin */}
              {!isUser && !isStudent && msg.matchedKnowledgeCode && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-200">
                  {msg.matchedKnowledgeCode}
                </span>
              )}
            </div>

            {isUser ? (
              <p className="text-sm font-bold text-amber-950 whitespace-pre-line break-words leading-relaxed">
                {msg.text}
              </p>
            ) : (
              renderSafeWiseBeeMarkdown(msg.text, msg.id)
            )}

            {/* Gợi ý tự học */}
            {!isUser && msg.studyHint && (
              <div className="mt-2.5 p-2.5 rounded-xl bg-[#FFFBEB] border border-amber-200/80 flex items-start gap-2 text-xs text-amber-950">
                <Lightbulb className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <span className="font-extrabold">Gợi ý nhỏ: </span>
                  <span className="font-medium">{msg.studyHint}</span>
                </div>
              </div>
            )}

            {/* Lựa chọn làm rõ khi câu hỏi mơ hồ */}
            {!isUser && Array.isArray(msg.clarificationSuggestions) && msg.clarificationSuggestions.length > 0 && (
              <div className="mt-2.5 pt-2.5 border-t border-amber-100 space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-900">
                  <HelpCircle className="w-3.5 h-3.5 text-amber-500 shrink-0" aria-hidden="true" />
                  <span>Em muốn xem mục nào dưới đây?</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {msg.clarificationSuggestions.map((sug) => (
                    <button
                      key={sug.knowledgeCode || sug.canonicalQuestion}
                      type="button"
                      disabled={isLoading}
                      onClick={() =>
                        typeof onSelectClarification === 'function' &&
                        onSelectClarification(sug.canonicalQuestion || sug.topic)
                      }
                      className="text-left text-xs font-bold px-3 py-1.5 rounded-xl bg-[#FEF9C3] hover:bg-[#FDE047] text-amber-950 border border-amber-300 transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-50"
                    >
                      {sug.topic || sug.canonicalQuestion}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Nguồn kiến thức tiếng Việt thân thiện */}
            {!isUser && (
              <div className="mt-2.5 pt-2 border-t border-amber-100/90 flex items-center gap-1.5 text-[11px] text-slate-500 font-medium">
                {friendlyCitation ? (
                  <>
                    <BookMarked className="w-3.5 h-3.5 text-amber-600 shrink-0" aria-hidden="true" />
                    <span>Nguồn: {friendlyCitation}</span>
                  </>
                ) : (
                  <span>
                    {isOfflineMsg
                      ? 'Tra cứu từ kho tri thức nhà trường (không dùng AI ngoài).'
                      : msg.mode === 'gemini_live'
                      ? 'Gợi ý hỗ trợ học tập — hãy kiểm tra lại cùng Thầy Cô.'
                      : roleConfig.disclaimerText}
                  </span>
                )}
              </div>
            )}
          </article>
        );
      })}

      {/* Trạng thái đang tìm với hiệu ứng vẫy cánh nhẹ (tôn trọng prefers-reduced-motion) */}
      {isLoading && (
        <div
          className="mr-4 p-3 rounded-2xl bg-[#FFFBEB] border border-amber-200 flex items-center gap-2.5 text-xs font-bold text-amber-950"
          role="status"
          aria-label="Ong Thông Thái đang tìm câu trả lời"
        >
          <WiseBeeMascot size="sm" fluttering={true} />
          <span>Ong Thông Thái đang tìm trong kho tri thức...</span>
        </div>
      )}

      {/* Trạng thái lỗi / thông báo thân thiện */}
      {error && (
        <div
          className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 space-y-2"
          role="alert"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" aria-hidden="true" />
            <p className="text-xs font-semibold leading-relaxed">{error.message}</p>
          </div>
          {error.retryable && typeof onRetryLastQuestion === 'function' && (
            <button
              type="button"
              onClick={onRetryLastQuestion}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-rose-100 text-rose-900 font-bold text-xs border border-rose-200 transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Thử gửi lại</span>
            </button>
          )}
        </div>
      )}

      <div ref={bottomAnchorRef} />
    </div>
  );
};
