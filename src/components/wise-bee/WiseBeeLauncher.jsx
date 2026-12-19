// src/components/wise-bee/WiseBeeLauncher.jsx
// Nút nổi mascot Ong Thông Thái 3D ở góc dưới bên phải
// Tự động ẩn khi người dùng chưa đăng nhập, bị khóa, sai vai trò, đang ở trang thi đấu/chơi game/SCORM hoặc khi có modal/drawer khác đang mở.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  resolveWiseBeeRole,
  getWiseBeeRoleConfig,
  isWiseBeeSuppressedRoute,
  detectExternalBlockingOverlay,
} from '../../services/wiseBeeClient.js';
import {
  isWiseBeeAppMountEnabled,
  isWiseBeeLiveFeatureEnabled,
} from '../../services/wiseBeeLiveClient.js';
import { isWiseBeeOfflineFeatureEnabled } from '../../services/wiseBeeKnowledgeClient.js';
import { WiseBeeDrawer } from './WiseBeeDrawer.jsx';
import { WiseBeeMascot } from './WiseBeeMascot.jsx';

export { isWiseBeeSuppressedRoute, detectExternalBlockingOverlay };

const DEFAULT_WISE_BEE_ENABLED =
  typeof import.meta !== 'undefined' && import.meta.env
    ? isWiseBeeAppMountEnabled(import.meta.env) || isWiseBeeOfflineFeatureEnabled(import.meta.env)
    : true;

export const WiseBeeLauncher = ({
  mockAuthOverride = null,
  featureEnabled = DEFAULT_WISE_BEE_ENABLED,
  forceMockMode = false,
  forceOfflineKnowledgeMode = false,
  offlineQueryOverride = null,
  initialOpen = false,
} = {}) => {
  const realAuth = useAuth();
  const isDevMockFixture = Boolean(
    import.meta.env.DEV && mockAuthOverride && typeof mockAuthOverride === 'object'
  );
  const activeAuth = isDevMockFixture ? mockAuthOverride : realAuth;
  const { user, profile, loading } = activeAuth;
  const location = useLocation();

  const [isDrawerOpen, setIsDrawerOpen] = useState(Boolean(initialOpen));
  const [hasBlockingOverlay, setHasBlockingOverlay] = useState(false);

  const launcherButtonRef = useRef(null);
  const previousUserIdRef = useRef(user?.id || null);

  const validRole = featureEnabled && !loading ? resolveWiseBeeRole(user, profile) : null;
  const roleConfig = validRole ? getWiseBeeRoleConfig(validRole) : null;
  const isRouteSuppressed = isWiseBeeSuppressedRoute(location?.pathname || '');

  const isOfflineKnowledgeMode =
    forceOfflineKnowledgeMode ||
    (!forceMockMode &&
      typeof import.meta !== 'undefined' &&
      import.meta.env &&
      isWiseBeeOfflineFeatureEnabled(import.meta.env));

  const isLiveMode =
    !isOfflineKnowledgeMode &&
    !forceMockMode &&
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    isWiseBeeLiveFeatureEnabled(import.meta.env);

  // Chốt an toàn Phase 4: Ở chế độ Offline Knowledge thật (ngoài local DEV fixture preview),
  // chưa mở cho Student (phòng thủ kép cùng chặn phía server Edge Function + DB gate).
  const isStudentBlockedInPhase4 =
    isOfflineKnowledgeMode && validRole === 'student' && !isDevMockFixture;

  useEffect(() => {
    const currentUserId = user?.id || null;
    if (
      !featureEnabled ||
      !validRole ||
      isRouteSuppressed ||
      isStudentBlockedInPhase4 ||
      previousUserIdRef.current !== currentUserId
    ) {
      setIsDrawerOpen(false);
    }
    previousUserIdRef.current = currentUserId;
  }, [featureEnabled, validRole, isRouteSuppressed, isStudentBlockedInPhase4, user?.id]);

  const syncOverlayState = useCallback(() => {
    const blocked = detectExternalBlockingOverlay();
    setHasBlockingOverlay(blocked);
    if (blocked) {
      setIsDrawerOpen(false);
    }
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined' || !document.body) return undefined;

    syncOverlayState();

    let observer = null;
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => {
        syncOverlayState();
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['role', 'aria-modal', 'data-wise-bee-suppress', 'class'],
      });
    }

    document.addEventListener('fullscreenchange', syncOverlayState);
    return () => {
      if (observer) observer.disconnect();
      document.removeEventListener('fullscreenchange', syncOverlayState);
    };
  }, [syncOverlayState, location?.pathname]);

  if (
    !featureEnabled ||
    !validRole ||
    !roleConfig ||
    isRouteSuppressed ||
    hasBlockingOverlay ||
    isStudentBlockedInPhase4
  ) {
    return null;
  }

  const modeShortLabel = isOfflineKnowledgeMode
    ? 'Kho tri thức'
    : isLiveMode
    ? 'Gemini AI'
    : 'Mô phỏng';

  return (
    <>
      {!isDrawerOpen && (
        <div className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-30 pointer-events-none">
          <button
            ref={launcherButtonRef}
            type="button"
            onClick={() => setIsDrawerOpen(true)}
            aria-label="Mở Ong Thông Thái"
            aria-haspopup="dialog"
            aria-expanded={isDrawerOpen}
            title={`Mở Ong Thông Thái (${modeShortLabel})`}
            className="pointer-events-auto group flex items-center gap-2.5 pl-2 pr-4 py-2 rounded-full bg-gradient-to-tr from-[#FDE047] via-[#FEF08A] to-[#FEF9C3] hover:from-[#FACC15] hover:to-[#FEF08A] text-amber-950 font-black text-xs sm:text-sm border-2 border-amber-300 shadow-md hover:shadow-lg transition-all active:scale-95 focus:outline-none focus:ring-4 focus:ring-yellow-300/70"
          >
            <WiseBeeMascot size="md" animated={true} />
            <span className="flex flex-col items-start leading-tight">
              <span className="font-black text-amber-950">Ong Thông Thái</span>
              <span className="text-[11px] font-bold text-amber-900/80">
                {modeShortLabel}
              </span>
            </span>
          </button>
        </div>
      )}

      <WiseBeeDrawer
        isOpen={isDrawerOpen}
        role={validRole}
        activeUserId={user?.id || null}
        isLiveMode={isLiveMode}
        isOfflineKnowledgeMode={isOfflineKnowledgeMode}
        offlineQueryOverride={isDevMockFixture ? offlineQueryOverride : null}
        onClose={() => setIsDrawerOpen(false)}
        launcherButtonRef={launcherButtonRef}
      />
    </>
  );
};
