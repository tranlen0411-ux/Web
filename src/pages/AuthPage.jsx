import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Gamepad2, Sparkles, User, ShieldCheck, GraduationCap, BookOpen, Lock, KeyRound, Camera, Eye, EyeOff, CheckCircle2, ArrowLeft, Mail } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { useSound } from '../context/SoundContext';
import { ParentReportModal } from '../components/parent/ParentReportModal';
import { StudentQrScannerModal } from '../components/auth/StudentQrScannerModal';
import { GuestHeroBanner } from '../components/auth/GuestHeroBanner';

export const AuthPage = () => {
  const { signIn, signUp, signInWithGoogle, quickStudentSignIn, qrStudentSignIn } = useAuth();
  const { triggerSound } = useSound();
  const navigate = useNavigate();
  const location = useLocation();

  const [mode, setMode] = useState('student_quick'); // 'student_quick' | 'email_login' | 'email_signup' | 'forgot_password'
  const [role, setRole] = useState('student');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [gradeLevel, setGradeLevel] = useState(1);
  const [studentCode, setStudentCode] = useState('');
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const [isQrScannerOpen, setIsQrScannerOpen] = useState(false);
  const [scannedQrId, setScannedQrId] = useState(null);
  const [isParentModalOpen, setIsParentModalOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const loginCardRef = useRef(null);

  const selectLoginMode = (nextMode, shouldScroll = false) => {
    setMode(nextMode);
    setScannedQrId(null);
    setErrorMsg('');
    setSuccessMsg('');
    triggerSound('click');
    if (shouldScroll && loginCardRef.current) {
      loginCardRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  useEffect(() => {
    if (location.state?.message) {
      setSuccessMsg(location.state.message);
    }
  }, [location.state]);

  const handleSubmit = async (e) => {
    e?.preventDefault();
    setErrorMsg('');
    triggerSound('click');
    setLoading(true);

    try {
      if (mode === 'student_quick') {
        if (scannedQrId) {
          // Luồng 1: Đăng nhập bằng Thẻ QR + Mã PIN
          if (!pin.trim()) {
            setErrorMsg('Vui lòng nhập mã PIN bí mật!');
            setLoading(false);
            return;
          }
          const res = await qrStudentSignIn(scannedQrId, pin.trim());
          setPin(''); // Xóa PIN khỏi state ngay sau khi xử lý
          if (res.error) throw res.error;
          setScannedQrId(null); // Xóa QR ID khỏi bộ nhớ sau khi đăng nhập thành công
          triggerSound('victory');
          navigate('/student');
        } else {
          // Luồng 2: Đăng nhập bằng Mã Học Sinh + Mã PIN truyền thống
          if (!studentCode.trim() || !pin.trim()) {
            setErrorMsg('Vui lòng nhập đủ Mã Học Sinh và Mã PIN!');
            setLoading(false);
            return;
          }
          const res = await quickStudentSignIn(studentCode.trim(), pin.trim());
          setPin(''); // Xóa PIN khỏi state ngay sau khi xử lý
          if (res.error) throw res.error;
          triggerSound('victory');
          navigate('/student');
        }
      } else if (mode === 'email_login') {
        const res = await signIn({ email: email.trim(), password });
        if (res.error) throw res.error;
        triggerSound('victory');
        navigate('/');
      } else if (mode === 'email_signup') {
        const res = await signUp({ email: email.trim(), password, fullName: fullName.trim(), role, gradeLevel });
        if (res.error) throw res.error;
        triggerSound('victory');
        navigate('/');
      } else if (mode === 'forgot_password') {
        const cleanEmail = email.trim().toLowerCase();
        if (!cleanEmail) {
          setErrorMsg('Vui lòng nhập email đăng ký.');
          setLoading(false);
          return;
        }
        const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
          redirectTo: `${window.location.origin}/reset-password`
        });

        if (error) {
          setErrorMsg('Hiện chưa thể gửi liên kết đặt lại mật khẩu. Vui lòng thử lại sau.');
        } else {
          setSuccessMsg('Nếu email tồn tại trong hệ thống, hướng dẫn đặt lại mật khẩu đã được gửi đến hộp thư của bạn.');
          setEmail('');
        }
      }
    } catch (err) {
      console.error('Auth error:', err?.message || 'Authentication failed');
      setErrorMsg(err?.message || (scannedQrId ? 'Mã QR hoặc PIN không hợp lệ.' : 'Mã học sinh hoặc PIN không hợp lệ.'));
      setPin('');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    triggerSound('click');
    setLoading(true);
    const res = await signInWithGoogle();
    if (res.error) {
      setErrorMsg(res.error.message || 'Lỗi đăng nhập bằng Google.');
      setLoading(false);
    }
  };

  return (
    <div className="py-3 sm:py-4 lg:py-5 flex flex-col gap-3.5 sm:gap-4 lg:gap-5">
      {/* 1. BANNER LỚN BẰNG ĐÚNG HEADER (~1600px TRÊN 1920px, TỶ LỆ 3:1 KHÔNG MÉO) */}
      <GuestHeroBanner />

      {/* 2. KHUNG CHÀO MỪNG MÀU XANH NHẠT BO TRÒN — RỘNG BẰNG ĐÚNG KHUNG BANNER, CĂN GIỮA */}
      <section
        aria-label="Khung chào mừng Học Vui Tiểu Học"
        className="hv-guest-container hv-welcome-box px-3.5 sm:px-7 lg:px-10 py-3.5 sm:py-5 lg:py-6 text-center flex flex-col items-center"
      >
        <div className="flex items-center justify-center gap-1.5 sm:gap-2.5 mb-1.5 sm:mb-2">
          <span aria-hidden="true" className="text-xl sm:text-2xl lg:text-3xl leading-none shrink-0">👋</span>
          <h2 className="text-[18px] sm:text-2xl lg:text-[28px] font-black text-[#1e40af] tracking-tight leading-snug">
            Chào mừng đến với Học Vui!
          </h2>
        </div>

        <p className="text-[14px] sm:text-[15px] lg:text-[16px] font-bold text-[#1e3a8a] leading-snug max-w-2xl mb-3 sm:mb-4">
          Chọn vai trò đăng nhập để học tập, chơi trò chơi và tích lũy Sao Thưởng nhé!
        </p>

        {/* CÁC NÚT LỰA CHỌN ĐĂNG NHẬP CÂN ĐỐI TRONG KHUNG CHÀO MỪNG (SỬ DỤNG ĐÚNG LUỒNG HIỆN CÓ) */}
        <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-2.5 lg:gap-3">
          <button
            type="button"
            onClick={() => selectLoginMode('student_quick', true)}
            className={`hv-role-student min-h-[44px] px-3.5 sm:px-5 py-2 sm:py-2.5 rounded-full text-[13px] sm:text-[14px] font-black inline-flex items-center justify-center gap-1.5 sm:gap-2 border-2 border-white transition-all hover:-translate-y-0.5 cursor-pointer ${
              mode === 'student_quick' ? 'ring-4 ring-sky-300/75' : 'opacity-95 hover:opacity-100'
            }`}
          >
            🎒 Học Sinh Đăng Nhập
          </button>

          <button
            type="button"
            onClick={() => selectLoginMode('email_login', true)}
            className={`hv-role-teacher min-h-[44px] px-3.5 sm:px-5 py-2 sm:py-2.5 rounded-full text-[13px] sm:text-[14px] font-black inline-flex items-center justify-center gap-1.5 sm:gap-2 border-2 border-white transition-all hover:-translate-y-0.5 cursor-pointer ${
              mode !== 'student_quick' && mode !== 'forgot_password' ? 'ring-4 ring-purple-300/75' : 'opacity-95 hover:opacity-100'
            }`}
          >
            👩‍🏫 Giáo Viên Đăng Nhập
          </button>

          <button
            type="button"
            onClick={() => selectLoginMode('email_login', true)}
            className="hv-role-admin min-h-[44px] px-3.5 sm:px-5 py-2 sm:py-2.5 rounded-full text-[13px] sm:text-[14px] font-black inline-flex items-center justify-center gap-1.5 sm:gap-2 border-2 border-white transition-all hover:-translate-y-0.5 opacity-95 hover:opacity-100 cursor-pointer"
          >
            🛡️ Quản Trị Viên
          </button>

          <button
            type="button"
            onClick={() => { triggerSound('click'); setIsParentModalOpen(true); }}
            className="min-h-[44px] px-3.5 sm:px-5 py-2 sm:py-2.5 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white font-black text-[13px] sm:text-[14px] rounded-full border-2 border-white shadow-md inline-flex items-center justify-center gap-1.5 sm:gap-2 transition-all hover:-translate-y-0.5 active:translate-y-0 cursor-pointer"
          >
            👨‍👩‍👧 Phụ Huynh Tra Cứu Báo Cáo
          </button>
        </div>
      </section>

      {/* 3. KHUNG NHẬP THÔNG TIN ĐĂNG NHẬP ĐẶT BÊN DƯỚI, CĂN GIỮA MÀN HÌNH (KHÔNG CHIA 2 CỘT) */}
      <div ref={loginCardRef} className="hv-guest-container flex justify-center">
        <section
          aria-label="Biểu mẫu đăng nhập Học Vui"
          className="w-full max-w-[560px] hv-white-panel p-6 sm:p-8 relative overflow-hidden"
        >
          {/* TIÊU ĐỀ NHỎ TRONG KHUNG ĐĂNG NHẬP KÈM LOGO ONG */}
          <div className="flex items-center justify-center gap-3 mb-5">
            <div className="w-12 h-12 rounded-full border-[2.5px] border-[#f59e0b] bg-white overflow-hidden shadow-sm shrink-0">
              <img
                src="/images/hocvui-logo-bee.webp"
                alt="Logo Ong Học Vui"
                width={48}
                height={48}
                className="w-full h-full object-cover"
              />
            </div>
            <div className="text-left">
              <h3 className="text-lg sm:text-xl font-black tracking-tight leading-tight">
                <span className="text-[#F43F5E]">HỌC</span>{' '}
                <span className="text-[#0284C7]">VUI</span>{' '}
                <span className="text-[#10B981]">TIỂU HỌC</span>
              </h3>
              <p className="text-xs font-bold text-slate-500">
                {mode === 'student_quick'
                  ? 'Đăng nhập nhanh bằng Thẻ QR hoặc Mã Học Sinh + PIN'
                  : mode === 'forgot_password'
                  ? 'Khôi phục mật khẩu tài khoản qua Email'
                  : 'Đăng nhập dành cho Giáo viên, Quản trị viên & Tài khoản Email'}
              </p>
            </div>
          </div>

          {/* TAB CHUYỂN ĐỔI CHẾ ĐỘ ĐĂNG NHẬP (Chỉ hiện khi không ở chế độ Quên mật khẩu) */}
          {mode !== 'forgot_password' && (
            <div className="flex bg-sky-50/95 p-1.5 rounded-full mb-5 border-2 border-sky-100 gap-1.5">
              <button
                type="button"
                onClick={() => selectLoginMode('student_quick')}
                className={`flex-1 py-2.5 px-3 text-xs sm:text-sm font-black rounded-full transition-all cursor-pointer ${
                  mode === 'student_quick'
                    ? 'hv-role-student text-white shadow-sm'
                    : 'text-slate-600 hover:bg-white'
                }`}
              >
                🎒 Học Sinh Đăng Nhập Nhanh
              </button>
              <button
                type="button"
                onClick={() => selectLoginMode('email_login')}
                className={`flex-1 py-2.5 px-3 text-xs sm:text-sm font-black rounded-full transition-all cursor-pointer ${
                  mode !== 'student_quick'
                    ? 'hv-role-teacher text-white shadow-sm'
                    : 'text-slate-600 hover:bg-white'
                }`}
              >
                📧 Giáo Viên / Quản Trị
              </button>
            </div>
          )}

          {/* THÔNG BÁO LỖI */}
          {errorMsg && (
            <div className="mb-4 p-3.5 bg-rose-50 border-2 border-rose-200 text-rose-700 text-xs sm:text-sm font-bold rounded-2xl text-center">
              ⚠️ {errorMsg}
            </div>
          )}

          {/* THÔNG BÁO THÀNH CÔNG (TRUNG TÍNH) */}
          {successMsg && (
            <div className="mb-4 p-3.5 bg-emerald-50 border-2 border-emerald-200 text-emerald-800 text-xs sm:text-sm font-bold rounded-2xl text-center flex items-center justify-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* GOOGLE OAUTH (Chỉ hiện khi ở tab email thông thường) */}
          {mode !== 'student_quick' && mode !== 'forgot_password' && (
            <div className="mb-4">
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={loading}
                className="w-full py-3 bg-white hover:bg-slate-50 text-slate-800 font-black text-xs sm:text-sm rounded-full border-2 border-slate-200 shadow-sm flex items-center justify-center gap-3 transition-all active:translate-y-0.5 cursor-pointer"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
                </svg>
                ĐĂNG NHẬP NHANH VỚI GOOGLE
              </button>

              <div className="relative my-4">
                <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-slate-200" /></div>
                <div className="relative flex justify-center text-[11px] uppercase font-black tracking-widest text-slate-400">
                  <span className="bg-white px-3">Hoặc Đăng Nhập Email</span>
                </div>
              </div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">

            {/* LUỒNG ĐĂNG NHẬP NHANH CHO HỌC SINH THẬT KÈM MÃ PIN BẢO MẬT */}
            {mode === 'student_quick' && (
              <>
                {/* NÚT QUÉT MÃ QR HOẶC TRẠNG THÁI ĐÃ NHẬN QR */}
                {!scannedQrId ? (
                  <button
                    type="button"
                    onClick={() => { triggerSound('click'); setIsQrScannerOpen(true); }}
                    className="w-full py-3.5 bg-[#fef08a] hover:bg-[#fde047] text-[#854d0e] font-black text-xs sm:text-sm rounded-full border-2 border-[#facc15] shadow-sm flex items-center justify-center gap-2 active:translate-y-0.5 transition-all cursor-pointer"
                  >
                    <Camera className="w-4 h-4 text-[#854d0e]" /> 📷 QUÉT THẺ QR ĐĂNG NHẬP
                  </button>
                ) : (
                  <div className="p-3.5 bg-emerald-50 border-2 border-emerald-300 rounded-2xl flex items-center justify-between text-emerald-900 text-xs sm:text-sm font-black shadow-sm">
                    <div className="flex items-center gap-2">
                      <span className="text-base">✅</span>
                      <div className="text-left">
                        <p className="font-black text-emerald-950">Đã nhận thẻ QR — hãy nhập mã PIN</p>
                        <p className="text-[11px] font-bold text-emerald-700">Mã học sinh đã được điền tự động</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setScannedQrId(null);
                        setErrorMsg('');
                      }}
                      className="px-3 py-1 bg-white border border-emerald-300 rounded-xl text-xs text-rose-600 hover:bg-rose-50 font-bold transition-colors"
                    >
                      Quét lại
                    </button>
                  </div>
                )}

                {/* ẨN TRƯỜNG MÃ HỌC SINH NẾU ĐÃ NHẬN MÃ QR */}
                {!scannedQrId && (
                  <div>
                    <label className="block text-xs sm:text-sm font-black text-slate-700 mb-1.5">
                      Mã Học Sinh / Tên Đăng Nhập:
                    </label>
                    <input
                      type="text"
                      placeholder="Nhập Mã Học Sinh..."
                      value={studentCode}
                      onChange={(e) => setStudentCode(e.target.value)}
                      className="w-full p-3.5 sm:px-4 bg-sky-50/70 border-2 border-sky-200 rounded-2xl font-black text-sm sm:text-base text-slate-800 focus:outline-none focus:border-sky-400 focus:bg-white shadow-inner uppercase"
                      required={!scannedQrId}
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs sm:text-sm font-black text-slate-700 mb-1.5 flex items-center gap-1.5">
                    <KeyRound className="w-4 h-4 text-amber-600" /> Mã PIN Bí Mật:
                  </label>
                  <div className="relative">
                    <input
                      type={showPin ? 'text' : 'password'}
                      maxLength={6}
                      placeholder="Nhập mã PIN..."
                      value={pin}
                      onChange={(e) => setPin(e.target.value)}
                      className="w-full p-3.5 sm:px-4 pr-12 bg-sky-50/70 border-2 border-sky-200 rounded-2xl font-black text-sm sm:text-base text-slate-800 focus:outline-none focus:border-sky-400 focus:bg-white shadow-inner tracking-widest"
                      required
                      autoFocus={Boolean(scannedQrId)}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPin(!showPin)}
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-sky-700 rounded-xl transition-colors"
                      aria-label={showPin ? 'Ẩn mã PIN' : 'Hiện mã PIN'}
                      title={showPin ? 'Ẩn mã PIN' : 'Hiện mã PIN'}
                    >
                      {showPin ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* LUỒNG QUÊN MẬT KHẨU (RESET PASSWORD V1) */}
            {mode === 'forgot_password' && (
              <>
                <div className="mb-2 text-center">
                  <div className="w-11 h-11 bg-sky-100 rounded-2xl flex items-center justify-center mx-auto mb-2 border border-sky-200">
                    <Mail className="w-5 h-5 text-sky-700" />
                  </div>
                  <h3 className="text-base font-black text-slate-800 uppercase tracking-tight">Quên Mật Khẩu</h3>
                  <p className="text-xs sm:text-sm font-semibold text-slate-500 mt-0.5">
                    Nhập địa chỉ email tài khoản để nhận liên kết đặt lại mật khẩu mới.
                  </p>
                </div>

                <div>
                  <label className="block text-xs sm:text-sm font-black text-slate-700 mb-1.5">Email tài khoản:</label>
                  <input
                    type="email"
                    placeholder="co.hoa@hoclapvui.edu.vn"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full p-3.5 bg-sky-50/70 border-2 border-sky-200 rounded-2xl font-bold text-sm sm:text-base focus:outline-none focus:border-sky-400 focus:bg-white"
                    required
                  />
                </div>
              </>
            )}

            {/* LUỒNG EMAIL PASS FOR TEACHER / ADMIN / PARENTS */}
            {mode !== 'student_quick' && mode !== 'forgot_password' && (
              <>
                {mode === 'email_signup' && (
                  <>
                    <div>
                      <label className="block text-xs sm:text-sm font-black text-slate-700 mb-1.5">Họ và Tên:</label>
                      <input
                        type="text"
                        placeholder="Nguyễn Văn A"
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        className="w-full p-3.5 bg-sky-50/70 border-2 border-sky-200 rounded-2xl font-bold text-sm sm:text-base focus:outline-none focus:border-sky-400 focus:bg-white"
                        required
                      />
                    </div>

                    <div>
                      <label className="block text-xs sm:text-sm font-black text-slate-700 mb-1.5">Đăng ký vai trò:</label>
                      <select
                        value={role}
                        onChange={(e) => setRole(e.target.value)}
                        className="w-full p-3.5 bg-sky-50/70 border-2 border-sky-200 rounded-2xl font-bold text-sm sm:text-base focus:outline-none focus:border-sky-400 focus:bg-white"
                      >
                        <option value="teacher">👩‍🏫 Giáo Viên Tiểu Học</option>
                        <option value="student">🎒 Học Sinh Tiểu Học</option>
                      </select>
                    </div>
                  </>
                )}

                <div>
                  <label className="block text-xs sm:text-sm font-black text-slate-700 mb-1.5">Email đăng nhập:</label>
                  <input
                    type="email"
                    placeholder="co.hoa@hoclapvui.edu.vn"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full p-3.5 bg-sky-50/70 border-2 border-sky-200 rounded-2xl font-bold text-sm sm:text-base focus:outline-none focus:border-sky-400 focus:bg-white"
                    required
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs sm:text-sm font-black text-slate-700">Mật khẩu:</label>
                    {mode === 'email_login' && (
                      <button
                        type="button"
                        onClick={() => selectLoginMode('forgot_password')}
                        className="text-xs font-bold text-sky-600 hover:underline"
                      >
                        Quên mật khẩu?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      placeholder="••••••••"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full p-3.5 pr-12 bg-sky-50/70 border-2 border-sky-200 rounded-2xl font-bold text-sm sm:text-base text-slate-800 focus:outline-none focus:border-sky-400 focus:bg-white"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-sky-700 rounded-xl transition-colors"
                      aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      title={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                    >
                      {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                    </button>
                  </div>
                </div>
              </>
            )}

            <button
              type="submit"
              disabled={loading}
              className="hv-btn-cta-orange w-full py-3.5 sm:py-4 font-black text-base sm:text-lg rounded-full flex items-center justify-center gap-2 mt-4 cursor-pointer disabled:opacity-60"
            >
              {loading ? 'Đang Xử Lý...' : mode === 'forgot_password' ? 'GỬI LIÊN KẾT ĐẶT LẠI MẬT KHẨU 📨' : mode === 'email_signup' ? 'ĐĂNG KÝ TÀI KHOẢN 🚀' : 'VÀO HỌC NGAY 🚀'}
            </button>
          </form>

          {/* FOOTER SWITCH MODES */}
          {mode === 'forgot_password' ? (
            <div className="mt-5 text-center">
              <button
                type="button"
                onClick={() => selectLoginMode('email_login')}
                className="text-xs sm:text-sm font-bold text-sky-600 hover:underline inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" /> Quay lại Đăng nhập
              </button>
            </div>
          ) : mode !== 'student_quick' && (
            <div className="mt-5 text-center">
              {mode === 'email_login' ? (
                <button
                  type="button"
                  onClick={() => selectLoginMode('email_signup')}
                  className="text-xs sm:text-sm font-bold text-sky-600 hover:underline"
                >
                  Chưa có tài khoản? Tạo tài khoản Giáo viên / Học sinh mới
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => selectLoginMode('email_login')}
                  className="text-xs sm:text-sm font-bold text-sky-600 hover:underline"
                >
                  Đã có tài khoản? Đăng nhập ngay
                </button>
              )}
            </div>
          )}

        </section>
      </div>

      {/* MODAL AUTH-04 PHỤ HUYNH */}
      <ParentReportModal
        isOpen={isParentModalOpen}
        onClose={() => setIsParentModalOpen(false)}
      />

      {/* MODAL QUÉT QR HỌC SINH (PHASE 2C UI) */}
      {isQrScannerOpen && (
        <StudentQrScannerModal
          onClose={() => setIsQrScannerOpen(false)}
          onScanSuccess={(qrId) => {
            setScannedQrId(qrId);
            setIsQrScannerOpen(false);
          }}
        />
      )}
    </div>
  );
};
