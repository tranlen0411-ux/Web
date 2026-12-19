// src/components/wise-bee/WiseBeePromptChips.jsx
// Gợi ý câu hỏi theo 4 chủ đề tiểu học — tự động thu gọn sau khi bắt đầu trò chuyện để ưu tiên không gian đọc trên điện thoại

import React, { useState, useEffect } from 'react';
import { Sparkles, ChevronDown, ChevronUp } from 'lucide-react';
import { getWiseBeeRoleConfig } from '../../services/wiseBeeClient.js';
import { WISE_BEE_OFFLINE_TOPIC_CHIPS } from '../../services/wiseBeeKnowledgeClient.js';

export const WiseBeePromptChips = ({
  role,
  isOfflineKnowledgeMode = false,
  hasConversation = false,
  onSelectPrompt,
  disabled = false,
}) => {
  const [selectedSubject, setSelectedSubject] = useState('toan');
  const [isExpanded, setIsExpanded] = useState(!hasConversation);
  const roleConfig = getWiseBeeRoleConfig(role);

  // Tự động thu gọn khi cuộc trò chuyện bắt đầu, tự mở lại khi nhấn "Mới"
  useEffect(() => {
    setIsExpanded(!hasConversation);
  }, [hasConversation]);

  if (!roleConfig) return null;

  const handleChipClick = (promptText) => {
    if (disabled || typeof onSelectPrompt !== 'function') return;
    onSelectPrompt(promptText);
  };

  if (isOfflineKnowledgeMode) {
    const activeGroup =
      WISE_BEE_OFFLINE_TOPIC_CHIPS.find((g) => g.subject === selectedSubject) ||
      WISE_BEE_OFFLINE_TOPIC_CHIPS[0];

    return (
      <div
        className="px-3.5 py-2 bg-white border-b border-amber-200/70"
        role="region"
        aria-label="Gợi ý câu hỏi theo 4 chủ đề kiến thức"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-900">
            <Sparkles className="w-3.5 h-3.5 text-amber-500 shrink-0" aria-hidden="true" />
            <span>Gợi ý câu hỏi nhanh</span>
          </div>

          <button
            type="button"
            onClick={() => setIsExpanded((prev) => !prev)}
            aria-expanded={isExpanded}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-bold text-amber-900/80 hover:bg-amber-50 transition-colors focus:outline-none focus:ring-2 focus:ring-amber-300"
          >
            <span>{isExpanded ? 'Thu gọn' : 'Mở gợi ý'}</span>
            {isExpanded ? (
              <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
            )}
          </button>
        </div>

        {isExpanded && (
          <div className="mt-2 space-y-2">
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Nhóm chủ đề">
              {WISE_BEE_OFFLINE_TOPIC_CHIPS.map((group) => {
                const isActive = group.subject === activeGroup.subject;
                return (
                  <button
                    key={group.subject}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setSelectedSubject(group.subject)}
                    className={`text-[11px] font-bold px-2.5 py-1 rounded-full border transition-all focus:outline-none focus:ring-2 focus:ring-amber-300 ${
                      isActive
                        ? 'bg-[#FDE047] text-amber-950 border-amber-400/90 shadow-xs'
                        : 'bg-[#FFFDF7] text-amber-900/90 border-amber-200 hover:bg-amber-50'
                    }`}
                  >
                    {group.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {activeGroup.prompts.map((chipText) => (
                <button
                  key={chipText}
                  type="button"
                  disabled={disabled}
                  onClick={() => handleChipClick(chipText)}
                  className="text-left text-xs font-semibold px-3 py-1.5 rounded-xl bg-[#FFFDF7] hover:bg-[#FEF9C3]/80 text-amber-950 border border-amber-200 hover:border-amber-400 transition-all active:scale-[0.99] focus:outline-none focus:ring-2 focus:ring-amber-300 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {chipText}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (!Array.isArray(roleConfig.promptChips) || roleConfig.promptChips.length === 0) {
    return null;
  }

  return (
    <div
      className="px-4 py-2 bg-white border-b border-amber-200/70"
      role="region"
      aria-label="Gợi ý câu hỏi nhanh theo vai trò"
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-900">
          <Sparkles className="w-3.5 h-3.5 text-amber-500 shrink-0" aria-hidden="true" />
          <span>Gợi ý câu hỏi mẫu ({roleConfig.badgeText})</span>
        </div>
        {hasConversation && (
          <button
            type="button"
            onClick={() => setIsExpanded((prev) => !prev)}
            aria-expanded={isExpanded}
            className="text-[11px] font-bold text-amber-900/80 hover:underline"
          >
            {isExpanded ? 'Thu gọn' : 'Mở gợi ý'}
          </button>
        )}
      </div>

      {isExpanded && (
        <div className="flex flex-wrap gap-1.5">
          {roleConfig.promptChips.map((chipText) => (
            <button
              key={chipText}
              type="button"
              disabled={disabled}
              onClick={() => handleChipClick(chipText)}
              className="text-left text-xs font-semibold px-3 py-1.5 rounded-xl bg-[#FFFDF7] hover:bg-amber-50 text-amber-950 border border-amber-200 hover:border-amber-400 transition-all focus:outline-none focus:ring-2 focus:ring-amber-300 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {chipText}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
