// src/components/wise-bee/WiseBeeDrawer.jsx
// Cửa sổ trò chuyện dạng Drawer (React Portal) dành cho Ong Thông Thái
// Quy tắc Ephemeral Chat: Chỉ lưu trong RAM của phiên; đóng Drawer, nhấn "Mới" hoặc đổi tài khoản là xóa sạch.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { X, Send, RotateCcw } from 'lucide-react';
import {
  getWiseBeeRoleConfig,
  MAX_QUESTION_LENGTH_BY_ROLE,
  MAX_TURNS_PER_SESSION,
  VALID_WISE_BEE_ROLES,
} from '../../services/wiseBeeClient.js';
import {
  MAX_HISTORY_TURNS_TO_SEND,
  requestWiseBeeAssistantReply,
} from '../../services/wiseBeeLiveClient.js';
import { queryWiseBeeOfflineKnowledge } from '../../services/wiseBeeKnowledgeClient.js';
import { WiseBeeSafetyBanner } from './WiseBeeSafetyBanner.jsx';
import { WiseBeePromptChips } from './WiseBeePromptChips.jsx';
import { WiseBeeMessageList } from './WiseBeeMessageList.jsx';
import { WiseBeeMascot } from './WiseBeeMascot.jsx';

export const FOCUSABLE_SELECTOR =
  'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

export function getDrawerFocusableElements(container) {
  if (!container || typeof container.querySelectorAll !== 'function') {
    return [];
  }
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
    if (!el || el.disabled) return false;
    if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    return true;
  });
}

export const WiseBeeDrawer = ({
  isOpen,
  role,
  activeUserId,
  isLiveMode = false,
  isOfflineKnowledgeMode = false,
  offlineQueryOverride = null, // Chỉ dùng trong Local Dev Visual Harness với fixture tổng hợp
  onClose,
  launcherButtonRef,
}) => {
  const [messages, setMessages] = useState([]);
  const [inputText, setInputText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState('');
  const [quotaSnapshot, setQuotaSnapshot] = useState(null);

  const drawerAsideRef = useRef(null);
  const inputRef = useRef(null);
  const closeButtonRef = useRef(null);
  const requestCounterRef = useRef(0);
  const currentUserIdRef = useRef(activeUserId);
  const currentRoleRef = useRef(role);

  const isValidRole = VALID_WISE_BEE_ROLES.includes(role);
  const roleConfig = getWiseBeeRoleConfig(role);
  const maxLength = isOfflineKnowledgeMode
    ? role === 'student'
      ? 300
      : 600
    : MAX_QUESTION_LENGTH_BY_ROLE[role] || 400;

  const userTurnCount = messages.filter((m) => m.sender === 'user').length;
  const isSessionTurnLimitReached = userTurnCount >= MAX_TURNS_PER_SESSION;

  const clearEphemeralSession = useCallback(() => {
    requestCounterRef.current += 1;
    setMessages([]);
    setInputText('');
    setIsLoading(false);
    setError(null);
    setLastFailedQuestion('');
    setQuotaSnapshot(null);
  }, []);

  const handleCloseAndWipe = useCallback(() => {
    clearEphemeralSession();
    if (typeof onClose === 'function') {
      onClose();
    }
    setTimeout(() => {
      if (
        launcherButtonRef?.current &&
        launcherButtonRef.current.isConnected !== false &&
        typeof launcherButtonRef.current.focus === 'function'
      ) {
        launcherButtonRef.current?.focus();
      }
    }, 0);
  }, [clearEphemeralSession, onClose, launcherButtonRef]);

  // Cách ly tài khoản & vai trò: Đổi tài khoản, đăng xuất hoặc đóng Drawer -> xóa sạch RAM
  useEffect(() => {
    if (
      !isOpen ||
      !activeUserId ||
      !isValidRole ||
      currentUserIdRef.current !== activeUserId ||
      currentRoleRef.current !== role
    ) {
      clearEphemeralSession();
    }
    currentUserIdRef.current = activeUserId;
    currentRoleRef.current = role;
  }, [isOpen, activeUserId, role, isValidRole, clearEphemeralSession]);

  // Quản lý phím ESC & Focus Trap
  useEffect(() => {
    if (!isOpen || !isValidRole) return undefined;

    const focusTimer = setTimeout(() => {
      if (inputRef.current && typeof inputRef.current.focus === 'function') {
        inputRef.current.focus();
      } else if (closeButtonRef.current && typeof closeButtonRef.current.focus === 'function') {
        closeButtonRef.current.focus();
      }
    }, 30);

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        handleCloseAndWipe();
        return;
      }

      if (event.key === 'Tab') {
        const container = drawerAsideRef.current;
        const focusables = getDrawerFocusableElements(container);
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const firstEl = focusables[0];
        const lastEl = focusables[focusables.length - 1];
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        const isInsideDrawer =
          activeEl &&
          container &&
          typeof container.contains === 'function' &&
          container.contains(activeEl);

        if (event.shiftKey) {
          if (!isInsideDrawer || activeEl === firstEl) {
            event.preventDefault();
            lastEl.focus();
          }
        } else if (!isInsideDrawer || activeEl === lastEl) {
          event.preventDefault();
          firstEl.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, isValidRole, handleCloseAndWipe]);

  const submitQuestion = async (rawQuestionText) => {
    if (!isOpen || !isValidRole || !activeUserId || isLoading) return;

    if (isSessionTurnLimitReached) {
      setError({
        code: 'SESSION_LIMIT_REACHED',
        message: `Cuộc trò chuyện này đã đủ ${MAX_TURNS_PER_SESSION} câu. Bấm "Mới" ở góc trên để tiếp tục hỏi nhé!`,
        retryable: false,
      });
      return;
    }

    const cleanQuestion = typeof rawQuestionText === 'string' ? rawQuestionText.trim() : '';
    if (!cleanQuestion) {
      setError({
        code: 'EMPTY_INPUT',
        message: 'Em hãy nhập câu hỏi hoặc bấm chọn một gợi ý nhé!',
        retryable: false,
      });
      return;
    }

    const currentReqId = ++requestCounterRef.current;
    const expectedUserId = activeUserId;
    const expectedRole = role;

    setError(null);
    setLastFailedQuestion('');
    setIsLoading(true);

    let res;
    if (isOfflineKnowledgeMode) {
      if (typeof offlineQueryOverride === 'function' && import.meta.env?.DEV) {
        res = await offlineQueryOverride({ question: cleanQuestion, role: expectedRole });
      } else {
        res = await queryWiseBeeOfflineKnowledge(
          { question: cleanQuestion },
          { featureEnabled: true }
        );
      }
    } else {
      const recentHistory = messages.slice(-MAX_HISTORY_TURNS_TO_SEND).map((m) => ({
        sender: m.sender,
        text: m.text,
      }));
      res = await requestWiseBeeAssistantReply({
        useLiveMode: isLiveMode,
        role: expectedRole,
        question: cleanQuestion,
        conversationHistory: recentHistory,
      });
    }

    if (
      currentReqId !== requestCounterRef.current ||
      currentUserIdRef.current !== expectedUserId ||
      currentRoleRef.current !== expectedRole
    ) {
      return;
    }

    setIsLoading(false);

    if (!res.ok) {
      const isRetryable = Boolean(res.error?.retryable);
      if (isRetryable) {
        setLastFailedQuestion(cleanQuestion);
      }
      setError({
        code: res.error?.code || 'WISE_BEE_ERROR',
        message: res.error?.message || 'Ong Thông Thái tạm thời chưa trả lời được lúc này.',
        retryable: isRetryable,
      });
      return;
    }

    if (res.data?.quota) {
      setQuotaSnapshot(res.data.quota);
    }

    const nowId = `${Date.now()}-${currentReqId}`;
    setInputText('');
    setMessages((prev) => [
      ...prev,
      {
        id: `user-${nowId}`,
        sender: 'user',
        text: cleanQuestion,
      },
      {
        id: `bee-${nowId}`,
        sender: 'assistant',
        text: res.data.reply,
        studyHint: res.data.studyHint || null,
        sourceCitation: res.data.sourceCitation || null,
        matchedKnowledgeCode: res.data.matchedKnowledgeCode || null,
        clarificationSuggestions: Array.isArray(res.data.clarificationSuggestions)
          ? res.data.clarificationSuggestions
          : [],
        mode:
          res.data.mode ||
          (isOfflineKnowledgeMode
            ? 'offline_knowledge_v1'
            : res.data.isMock
            ? 'mock_r2_b1'
            : 'gemini_live'),
      },
    ]);
  };

  const handleFormSubmit = (event) => {
    event.preventDefault();
    submitQuestion(inputText);
  };

  const handlePromptChipSelect = (promptText) => {
    setInputText(promptText);
    submitQuestion(promptText);
  };

  const handleRetryLast = () => {
    if (!lastFailedQuestion) return;
    submitQuestion(lastFailedQuestion);
  };

  if (!isOpen || !isValidRole || !roleConfig || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      data-wise-bee-portal="true"
      className="fixed inset-0 z-50 overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wise-bee-drawer-title"
    >
      <div
        className="fixed inset-0 bg-slate-900/35 backdrop-blur-xs transition-opacity"
        onClick={handleCloseAndWipe}
        aria-hidden="true"
      />

      <div className="fixed inset-y-0 right-0 max-w-full flex pl-0 sm:pl-10">
        <aside
          ref={drawerAsideRef}
          className="w-screen sm:max-w-md bg-[#FFFDF8] shadow-2xl border-l-0 sm:border-l border-amber-200 flex flex-col h-[100dvh]"
        >
          {/* Header vàng mật ong dịu nhẹ với mascot Ong Thông Thái 3D */}
          <header className="px-3.5 sm:px-4 py-2.5 bg-gradient-to-r from-[#FEF08A] via-[#FDE047] to-[#FEF9C3] border-b border-amber-300/80 flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1 flex items-center gap-2.5">
              <WiseBeeMascot size="md" animated={true} />
              <div className="min-w-0">
                <h2
                  id="wise-bee-drawer-title"
                  className="text-base font-black text-amber-950 leading-tight truncate"
                >
                  Ong Thông Thái
                </h2>
                <p className="text-[11px] font-bold text-amber-900/85 mt-0.5 leading-snug truncate">
                  {isOfflineKnowledgeMode
                    ? `${roleConfig.badgeText} • Kho tri thức nhà trường`
                    : roleConfig.roleSubtitle || roleConfig.badgeText}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={clearEphemeralSession}
                title="Bắt đầu cuộc trò chuyện mới và xóa nội dung hiện tại"
                aria-label="Cuộc trò chuyện mới"
                className="px-2.5 py-1.5 rounded-xl bg-white/90 hover:bg-white text-amber-950 font-bold text-xs border border-amber-300 flex items-center gap-1 transition-colors focus:outline-none focus:ring-2 focus:ring-amber-500"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Mới</span>
              </button>

              <button
                ref={closeButtonRef}
                type="button"
                onClick={handleCloseAndWipe}
                aria-label="Đóng Ong Thông Thái và xóa cuộc trò chuyện tạm thời"
                title="Đóng cửa sổ (ESC)"
                className="p-1.5 rounded-xl bg-white/90 hover:bg-white text-amber-950 border border-amber-300 transition-colors focus:outline-none focus:ring-2 focus:ring-amber-500"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </header>

          <WiseBeeSafetyBanner
            role={role}
            isLiveMode={isLiveMode}
            isOfflineKnowledgeMode={isOfflineKnowledgeMode}
            quotaSnapshot={quotaSnapshot}
          />

          <WiseBeePromptChips
            role={role}
            isOfflineKnowledgeMode={isOfflineKnowledgeMode}
            hasConversation={messages.length > 0}
            onSelectPrompt={handlePromptChipSelect}
            disabled={isLoading || isSessionTurnLimitReached}
          />

          <WiseBeeMessageList
            role={role}
            messages={messages}
            isLoading={isLoading}
            isLiveMode={isLiveMode}
            isOfflineKnowledgeMode={isOfflineKnowledgeMode}
            error={error}
            onRetryLastQuestion={handleRetryLast}
            onSelectClarification={handlePromptChipSelect}
          />

          <footer className="p-3 bg-white border-t border-amber-200/80">
            <form onSubmit={handleFormSubmit} className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 px-1 gap-2">
                <span title="Giới hạn số câu hỏi trong một cuộc trò chuyện hiện tại">
                  Phiên này: <strong className="text-amber-900">{userTurnCount}/{MAX_TURNS_PER_SESSION} câu</strong> • Tự xóa khi đóng khung
                </span>
                <span className="shrink-0">
                  {inputText.length}/{maxLength}
                </span>
              </div>

              <div className="flex items-end gap-2">
                <label htmlFor="wise-bee-question-input" className="sr-only">
                  Nhập câu hỏi cho Ong Thông Thái
                </label>
                <textarea
                  id="wise-bee-question-input"
                  ref={inputRef}
                  rows={2}
                  maxLength={maxLength}
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  disabled={isLoading || isSessionTurnLimitReached}
                  placeholder={
                    isSessionTurnLimitReached
                      ? 'Phiên này đã đủ lượt. Nhấn "Mới" để bắt đầu cuộc trò chuyện mới.'
                      : 'Nhập câu hỏi Toán, Tiếng Việt hoặc cách dùng Học Vui...'
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      submitQuestion(inputText);
                    }
                  }}
                  className="flex-1 resize-none rounded-2xl border border-amber-300 bg-[#FFFDF9] px-3 py-2 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-amber-400 focus:ring-2 focus:ring-yellow-300/70 disabled:bg-slate-100 disabled:text-slate-500"
                />

                <button
                  type="submit"
                  disabled={isLoading || isSessionTurnLimitReached || !inputText.trim()}
                  aria-label="Gửi câu hỏi cho Ong Thông Thái"
                  className="px-4 py-3 rounded-2xl bg-[#FACC15] hover:bg-[#EAB308] text-amber-950 font-extrabold text-xs border border-amber-400 shadow-xs flex items-center gap-1.5 transition-all active:scale-95 focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                >
                  <Send className="w-4 h-4" aria-hidden="true" />
                  <span>Gửi</span>
                </button>
              </div>
            </form>
          </footer>
        </aside>
      </div>
    </div>,
    document.body
  );
};
