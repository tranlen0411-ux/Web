// src/components/wise-bee/WiseBeeSafetyBanner.jsx
// Thanh cảnh báo an toàn thông tin cá nhân & nhãn nhận diện Bản mô phỏng rút gọn (R1 UI Polish)

import React from 'react';
import { ShieldAlert, FlaskConical, Sparkles } from 'lucide-react';
import {
  getWiseBeeRoleConfig,
  WISE_BEE_MOCK_IDENTITY_LABEL,
} from '../../services/wiseBeeClient.js';
import { WISE_BEE_LIVE_IDENTITY_LABEL } from '../../services/wiseBeeLiveClient.js';

export const WiseBeeSafetyBanner = ({ role, isLiveMode = false, quotaSnapshot = null }) => {
  const roleConfig = getWiseBeeRoleConfig(role);
  if (!roleConfig) return null;

  const badgeLabel = isLiveMode ? WISE_BEE_LIVE_IDENTITY_LABEL : WISE_BEE_MOCK_IDENTITY_LABEL;
  const hasQuota =
    quotaSnapshot &&
    typeof quotaSnapshot.dailyRemaining === 'number' &&
    typeof quotaSnapshot.dailyLimit === 'number';

  return (
    <div
      className="px-3.5 py-2 bg-amber-50/90 border-b border-amber-200 space-y-1"
      role="region"
      aria-label="Cảnh báo an toàn và trạng thái hoạt động"
    >
      {/* Dòng 1: Nhãn chế độ + Hạn mức còn lại trong ngày */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black border ${
            isLiveMode
              ? 'bg-emerald-100 text-emerald-950 border-emerald-400'
              : 'bg-amber-200/80 text-amber-950 border-amber-400'
          }`}
        >
          {isLiveMode ? (
            <Sparkles className="w-3 h-3 text-emerald-800 shrink-0" aria-hidden="true" />
          ) : (
            <FlaskConical className="w-3 h-3 text-amber-800 shrink-0" aria-hidden="true" />
          )}
          <span>{badgeLabel}</span>
        </span>

        {hasQuota && (
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black bg-white text-amber-950 border border-amber-300">
            Còn {quotaSnapshot.dailyRemaining}/{quotaSnapshot.dailyLimit} lượt hôm nay
          </span>
        )}
      </div>

      {/* Dòng 2: Cảnh báo an toàn rút gọn */}
      <div className="flex items-start gap-1.5 text-[11px] text-amber-950 leading-snug">
        <ShieldAlert className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
        <p className="font-semibold">{roleConfig.safetyNotice}</p>
      </div>
    </div>
  );
};
