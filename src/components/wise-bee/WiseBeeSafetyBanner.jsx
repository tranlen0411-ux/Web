// src/components/wise-bee/WiseBeeSafetyBanner.jsx
// Thanh trạng thái & cảnh báo bảo vệ thông tin cá nhân rút gọn, nhẹ mắt, rõ ràng không dùng AI bên ngoài

import React from 'react';
import { ShieldAlert, FlaskConical, Sparkles, BookOpenCheck } from 'lucide-react';
import {
  getWiseBeeRoleConfig,
  WISE_BEE_MOCK_IDENTITY_LABEL,
} from '../../services/wiseBeeClient.js';
import { WISE_BEE_LIVE_IDENTITY_LABEL } from '../../services/wiseBeeLiveClient.js';
import { WISE_BEE_OFFLINE_IDENTITY_LABEL } from '../../services/wiseBeeKnowledgeClient.js';

export const WiseBeeSafetyBanner = ({
  role,
  isLiveMode = false,
  isOfflineKnowledgeMode = false,
  quotaSnapshot = null,
}) => {
  const roleConfig = getWiseBeeRoleConfig(role);
  if (!roleConfig) return null;

  const badgeLabel = isOfflineKnowledgeMode
    ? WISE_BEE_OFFLINE_IDENTITY_LABEL
    : isLiveMode
    ? WISE_BEE_LIVE_IDENTITY_LABEL
    : WISE_BEE_MOCK_IDENTITY_LABEL;

  const hasQuota =
    quotaSnapshot &&
    typeof quotaSnapshot.dailyRemaining === 'number' &&
    typeof quotaSnapshot.dailyLimit === 'number';

  return (
    <div
      className="px-3.5 py-2 bg-[#FFFDF4] border-b border-amber-200/70 space-y-1.5"
      role="region"
      aria-label="Trạng thái kho tri thức và cảnh báo bảo mật"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
            isOfflineKnowledgeMode
              ? 'bg-[#FEF9C3] text-amber-950 border-amber-300/80'
              : isLiveMode
              ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
              : 'bg-amber-100/80 text-amber-950 border-amber-200'
          }`}
        >
          {isOfflineKnowledgeMode ? (
            <BookOpenCheck className="w-3 h-3 text-amber-700 shrink-0" aria-hidden="true" />
          ) : isLiveMode ? (
            <Sparkles className="w-3 h-3 text-emerald-700 shrink-0" aria-hidden="true" />
          ) : (
            <FlaskConical className="w-3 h-3 text-amber-700 shrink-0" aria-hidden="true" />
          )}
          <span>{badgeLabel}</span>
        </span>

        {hasQuota && (
          <span
            className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-white text-amber-900 border border-amber-200"
            title="Số câu hỏi còn lại trong ngày hôm nay"
          >
            Hôm nay còn {quotaSnapshot.dailyRemaining}/{quotaSnapshot.dailyLimit} câu
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 text-[11px] text-amber-900/85 leading-snug">
        <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0" aria-hidden="true" />
        <p className="font-medium">
          {isOfflineKnowledgeMode
            ? 'Không nhập mật khẩu, SĐT hay thông tin cá nhân. Chỉ tra cứu bài có trong kho nhà trường.'
            : roleConfig.safetyNotice}
        </p>
      </div>
    </div>
  );
};
