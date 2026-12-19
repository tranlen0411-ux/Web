// src/components/wise-bee/WiseBeeMascot.jsx
// Biểu tượng mascot Ong Thông Thái 3D đồng nhất toàn giao diện Wise Bee
// Hỗ trợ chuyển động nhẹ / vẫy cánh và tôn trọng tuyệt đối prefers-reduced-motion.

import React from 'react';
import './wiseBeeMascot.css';

export const WISE_BEE_MASCOT_SRC = '/images/wise-bee-mascot.png';

const SIZE_CLASSES = {
  xs: 'w-6 h-6 p-0.5',
  sm: 'w-7 h-7 p-0.5',
  md: 'w-10 h-10 p-0.5',
  lg: 'w-11 h-11 p-0.5',
};

export const WiseBeeMascot = ({
  size = 'md',
  animated = false,
  fluttering = false,
  decorative = true,
  className = '',
}) => {
  const sizeClass = SIZE_CLASSES[size] || SIZE_CLASSES.md;
  const motionClass = fluttering
    ? 'wise-bee-mascot-flutter'
    : animated
    ? 'wise-bee-mascot-float wise-bee-mascot-interactive'
    : 'wise-bee-mascot-interactive';

  return (
    <span
      className={`inline-flex items-center justify-center rounded-full bg-white border border-amber-200/90 shadow-xs overflow-hidden shrink-0 ${sizeClass} ${className}`}
      aria-hidden={decorative ? 'true' : undefined}
    >
      <img
        src={WISE_BEE_MASCOT_SRC}
        alt={decorative ? '' : 'Mascot Ong Thông Thái'}
        width={256}
        height={256}
        loading="eager"
        decoding="async"
        className={`w-full h-full object-contain select-none ${motionClass}`}
      />
    </span>
  );
};
