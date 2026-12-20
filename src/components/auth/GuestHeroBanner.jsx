import React from 'react';
import { Sparkles } from 'lucide-react';

/**
 * GuestHeroBanner — Dedicated Banner for unauthenticated /auth screen (Phase UI-2C)
 * - Matches Guest Header width 1:1 (1600px on 1920px Desktop via .hv-guest-container).
 * - Centers the approved 3:1 fairy-tale illustration inside the blue/pink polka-dot pastel frame with 0% distortion.
 * - Renders crisp, scaled-up HTML brand copy in the open center zone without burning text onto the image or claiming AI.
 */
export const GuestHeroBanner = () => {
  return (
    <section
      aria-label="Banner Học Vui Tiểu Học"
      className="hv-guest-container hv-banner-frame"
    >
      <div className="hv-banner-dot-stage w-full px-0 sm:px-3 lg:px-6">
        <div className="relative z-10 mx-auto w-full max-w-[960px] xl:max-w-[1020px] 2xl:max-w-[1050px] aspect-[3/1]">
          <img
            src="/images/hocvui-hero-banner.webp"
            alt="Minh họa Vương Quốc Tri Thức Học Vui Tiểu Học"
            width={1800}
            height={600}
            loading="eager"
            decoding="async"
            className="w-full h-full object-contain select-none block"
          />

          {/* CHỮ THƯƠNG HIỆU HTML NỔI BẬT Ở VÙNG TRỐNG GIỮA BANNER (TABLET & DESKTOP >= md) */}
          <div className="hidden md:flex absolute inset-0 items-center justify-center pointer-events-none px-4">
            <div className="text-center w-[41%] max-w-[430px] flex flex-col items-center">
              <span className="inline-flex items-center gap-1.5 px-3 py-0.5 lg:px-4 lg:py-1 rounded-full bg-white/95 border-2 border-amber-300 text-amber-800 text-[11px] lg:text-xs xl:text-sm font-black tracking-wide shadow-sm mb-1.5">
                <Sparkles className="w-3.5 h-3.5 lg:w-4 lg:h-4 text-amber-500 shrink-0" />
                HỌC VUI TIỂU HỌC
              </span>

              <h1 className="hv-banner-headline-shadow text-lg lg:text-[24px] xl:text-[28px] 2xl:text-[31px] font-black leading-[1.12] tracking-tight text-slate-800">
                <span className="block text-[#e11d48]">Khám Phá</span>
                <span className="block whitespace-nowrap">
                  <span className="text-[#0284c7]">Vương Quốc</span>{' '}
                  <span className="text-[#059669]">Tri Thức!</span>
                </span>
              </h1>

              <p className="hv-banner-headline-shadow text-[11px] lg:text-xs xl:text-sm font-extrabold text-slate-700 mt-1">
                Học mà chơi, chơi mà học!
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* KHỐI CHỮ GỌN CHO MOBILE (< md): ĐẶT DƯỚI ẢNH 3:1, KHÔNG CHE NHÂN VẬT */}
      <div className="md:hidden bg-white/95 border-t border-sky-100 px-3 py-2 text-center">
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-300 text-amber-800 text-[10px] font-black tracking-wide mb-0.5">
          <Sparkles className="w-3 h-3 text-amber-500 shrink-0" />
          HỌC VUI TIỂU HỌC
        </span>
        <h1 className="text-[15px] font-black leading-tight tracking-tight text-slate-800">
          <span className="text-[#e11d48]">Khám Phá</span>{' '}
          <span className="whitespace-nowrap">
            <span className="text-[#0284c7]">Vương Quốc</span>{' '}
            <span className="text-[#059669]">Tri Thức!</span>
          </span>
        </h1>
        <p className="text-[11px] font-extrabold text-slate-600 mt-0.5">
          Học mà chơi, chơi mà học!
        </p>
      </div>
    </section>
  );
};
