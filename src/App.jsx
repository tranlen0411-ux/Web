import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { SoundProvider } from './context/SoundContext';
import { Navbar } from './components/common/Navbar';
import { Footer } from './components/common/Footer';
import { AuthPage } from './pages/AuthPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { StudentDashboard } from './pages/StudentDashboard';
import { TeacherDashboard } from './pages/TeacherDashboard';
import { AdminDashboard } from './pages/AdminDashboard';
import { GamePlayView } from './pages/GamePlayView';
import { LeaderboardView } from './pages/LeaderboardView';
import { MaterialsView } from './pages/MaterialsView';
import { Phase2DeviceTestHarnessPage } from './pages/Phase2DeviceTestHarnessPage';
import { CompetitionHostPage } from './pages/CompetitionHostPage';
import { CompetitionStudentPage } from './pages/CompetitionStudentPage';
import { CompetitionSpectatorPage } from './pages/CompetitionSpectatorPage';

// Công tắc build-time cho Wise Bee:
// Mặc định TẮT (false) trên mọi bản build triển khai (Production trừ khi bật cờ tường minh).
// Bật Mock trong Vite DEV (import.meta.env.DEV === true) hoặc Live qua VITE_ENABLE_WISE_BEE_LIVE === 'true'.
const isWiseBeeLauncherEnabled =
  import.meta.env.DEV ||
  import.meta.env.VITE_ENABLE_WISE_BEE_MOCK === 'true' ||
  import.meta.env.VITE_ENABLE_WISE_BEE_LIVE === 'true' ||
  import.meta.env.VITE_ENABLE_WISE_BEE_OFFLINE === 'true';

const WiseBeeLauncher =
  import.meta.env.DEV ||
  import.meta.env.VITE_ENABLE_WISE_BEE_MOCK === 'true' ||
  import.meta.env.VITE_ENABLE_WISE_BEE_LIVE === 'true' ||
  import.meta.env.VITE_ENABLE_WISE_BEE_OFFLINE === 'true'
    ? React.lazy(() =>
        import('./components/wise-bee/WiseBeeLauncher').then((m) => ({
          default: m.WiseBeeLauncher,
        }))
      )
    : null;

const WiseBeeLocalTestPage = import.meta.env.DEV
  ? React.lazy(() => import('./pages/WiseBeeLocalTestPage'))
  : null;

// Cờ kiểm tra môi trường kích hoạt test harness
const isHarnessEnabled = Boolean(
  import.meta.env.DEV ||
  import.meta.env.VITE_ENABLE_PHASE2_TEST_HARNESS === 'true'
);

// Protected Route Component theo Role từ Supabase
const ProtectedRoute = ({ children, allowedRoles }) => {
  const { user, profile, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-amber-50">
        <div className="text-center font-black text-amber-900 animate-bounce text-lg">
          🎮 Đang tải hệ thống học vui... 🌟
        </div>
      </div>
    );
  }

  // Cho phép bypass auth cho /phase2-device-test khi harness được bật
  if (isHarnessEnabled && typeof window !== 'undefined' && window.location.pathname.startsWith('/phase2-device-test')) {
    return children;
  }

  if (!user) {
    return <Navigate to="/auth" replace />;
  }

  // Nếu vai trò không nằm trong allowedRoles -> Điều hướng về đúng Dashboard của vai trò đó
  if (allowedRoles && profile && !allowedRoles.includes(profile.role)) {
    const targetPath = profile.role === 'admin' ? '/admin' : profile.role === 'teacher' ? '/teacher' : '/student';
    return <Navigate to={targetPath} replace />;
  }

  return children;
};

// Home Dispatcher phân luồng điều hướng trang chủ '/' chính xác theo role
const HomeDispatcher = () => {
  const { user, profile, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-amber-50">
        <div className="text-center font-black text-amber-900 animate-bounce text-lg">
          🎮 Đang tải hệ thống học vui... 🌟
        </div>
      </div>
    );
  }

  // Nếu đang ở đường dẫn test harness và được kích hoạt -> Giữ nguyên trang test không chuyển hướng
  if (isHarnessEnabled && typeof window !== 'undefined' && window.location.pathname.startsWith('/phase2-device-test')) {
    return <Phase2DeviceTestHarnessPage />;
  }

  if (!user) {
    return <Navigate to="/auth" replace />;
  }

  // Phân luồng theo vai trò người dùng:
  // Admin -> Điều hướng về Kho Trò Chơi Quản Trị (/admin?tab=games)
  // Teacher -> Điều hướng về Bảng Quản Lý Lớp & Game (/teacher)
  // Student -> Điều hướng về Góc Học Tập / Kho Game Học Sinh (/student)
  if (profile?.role === 'admin') {
    return <Navigate to="/admin?tab=games" replace />;
  }
  if (profile?.role === 'teacher') {
    return <Navigate to="/teacher?tab=classes" replace />;
  }
  return <Navigate to="/student?tab=games" replace />;
};

function AppRoutes() {
  const location = useLocation();
  const isSpectator = location.pathname.startsWith('/competition/spectator');
  const isLocalWiseBeeTest =
    import.meta.env.DEV && location.pathname.startsWith('/wise-bee-local-test');

  return (
    <div className={`min-h-screen flex flex-col justify-between ${isSpectator ? 'bg-slate-950 text-slate-100' : 'bg-amber-50/60 font-sans'}`}>
      {!isSpectator && <Navbar />}

      <main className="flex-grow">
        <Routes>
          <Route path="/" element={<HomeDispatcher />} />
          <Route path="/auth" element={<AuthPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/leaderboard" element={<LeaderboardView />} />
          <Route path="/competition/join" element={<CompetitionStudentPage isPublicJoin={true} />} />

          <Route
            path="/materials"
            element={
              <ProtectedRoute allowedRoles={['student', 'teacher', 'admin']}>
                <MaterialsView />
              </ProtectedRoute>
            }
          />

          <Route
            path="/student"
            element={
              <ProtectedRoute allowedRoles={['student']}>
                <StudentDashboard />
              </ProtectedRoute>
            }
          />

          <Route
            path="/teacher"
            element={
              <ProtectedRoute allowedRoles={['teacher', 'admin']}>
                <TeacherDashboard />
              </ProtectedRoute>
            }
          />

          <Route
            path="/admin"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <AdminDashboard />
              </ProtectedRoute>
            }
          />

                    <Route
            path="/competition/spectator"
            element={
              <ProtectedRoute allowedRoles={['admin', 'teacher']}>
                <CompetitionSpectatorPage />
              </ProtectedRoute>
            }
          />

          <Route
            path="/competition/host"
            element={
              <ProtectedRoute allowedRoles={['admin', 'teacher']}>
                <CompetitionHostPage />
              </ProtectedRoute>
            }
          />

          <Route
            path="/competition"
            element={
              <ProtectedRoute allowedRoles={['student', 'teacher', 'admin']}>
                <CompetitionStudentPage />
              </ProtectedRoute>
            }
          />

          <Route path="/play/:id" element={<GamePlayView />} />
          <Route path="/phase2-device-test" element={<Phase2DeviceTestHarnessPage />} />
          <Route path="/phase2-device-test/*" element={<Phase2DeviceTestHarnessPage />} />
          {import.meta.env.DEV && WiseBeeLocalTestPage && (
            <Route
              path="/wise-bee-local-test"
              element={
                <React.Suspense fallback={null}>
                  <WiseBeeLocalTestPage />
                </React.Suspense>
              }
            />
          )}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>

      {!isSpectator && <Footer />}
      {isWiseBeeLauncherEnabled && !isSpectator && !isLocalWiseBeeTest && WiseBeeLauncher && (
        <React.Suspense fallback={null}>
          <WiseBeeLauncher />
        </React.Suspense>
      )}
    </div>
  );
}

export default function App() {
  return (
    <Router>
      <AuthProvider>
        <SoundProvider>
          <AppRoutes />
        </SoundProvider>
      </AuthProvider>
    </Router>
  );
}
