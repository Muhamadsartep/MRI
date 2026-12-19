import { lazy, Suspense, type ComponentType } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import { RedirectToPortal, RequireRole } from "./auth/guards";
import { BrandingProvider } from "./branding/BrandingContext";
import { ConfirmProvider } from "./components/ConfirmDialog";
import { BlockingFallback, LoadingFrame } from "./components/Loading";
import { RouteLoadBoundary } from "./components/RouteLoadBoundary";
import { ToastProvider } from "./components/Toast";
import { TopBar } from "./components/TopBar";
import { useTheme } from "./hooks/useTheme";
import { requestLoading } from "./lib/loading";
import { LoginPage } from "./views/login/LoginPage";

// Each portal is its own chunk: a receptionist never downloads the doctor workstation, and a patient scanning
// the QR code on a report only loads the small public page.
function lazyPortal<T extends ComponentType>(load: () => Promise<T>) {
  // React may keep the previous route mounted during a transition. Track the import even
  // when Suspense chooses not to commit its fallback.
  return lazy(async () => {
    const done = requestLoading.begin();
    try {
      return { default: await load() };
    } finally {
      done();
    }
  });
}

const StaffView = lazyPortal(() => import("./views/staff/StaffView").then((m) => m.StaffView));
const DoctorView = lazyPortal(() => import("./views/doctor/DoctorView").then((m) => m.DoctorView));
const AdminView = lazyPortal(() => import("./views/admin/AdminView").then((m) => m.AdminView));
const PublicReportPage = lazyPortal(() => import("./views/public/PublicReportPage").then((m) => m.PublicReportPage));

function AppShell() {
  const { user, sessionError, retrySession } = useAuth();
  const { pathname } = useLocation();
  // The reporting workspace is always the dark reading room (for admins too); everything else follows the
  // user's preference, light by default.
  const { theme, locked, toggleTheme } = useTheme(pathname.startsWith("/doctor"));

  return (
    <div className="flex h-dvh flex-col overflow-x-hidden">
      {user && <TopBar theme={theme} themeLocked={locked} onToggleTheme={toggleTheme} />}
      {sessionError && (
        <div role="alert" className="flex flex-wrap items-center justify-center gap-2 border-b border-slate-200 px-4 py-2 text-sm dark:border-slate-800">
          <span>Could not check your session. {sessionError}</span>
          <button type="button" className="font-medium text-primary underline dark:text-sky-400" onClick={retrySession}>
            Retry
          </button>
        </div>
      )}
      <main className="min-h-0 flex-1 overflow-y-auto">
        <RouteLoadBoundary key={pathname}>
          <Suspense fallback={<BlockingFallback />}>
            <Routes>
              <Route path="/login" element={<RedirectToPortal><LoginPage /></RedirectToPortal>} />
              <Route path="/staff" element={<RequireRole role="STAFF"><StaffView /></RequireRole>} />
              <Route path="/doctor" element={<RequireRole role="DOCTOR"><DoctorView /></RequireRole>} />
              <Route path="/admin" element={<RequireRole role="ADMIN"><AdminView /></RequireRole>} />
              {/* "/" and anything unknown: the user's own portal, or the login page. */}
              <Route path="/" element={<RedirectToPortal />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </RouteLoadBoundary>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <LoadingFrame>
        <Routes>
          {/* Public QR verification page: no sign-in, branding provider, or portal chrome. */}
          <Route
            path="/report/:token"
            element={
              <RouteLoadBoundary>
                <Suspense fallback={<BlockingFallback label="Opening report…" />}>
                  <PublicReportPage />
                </Suspense>
              </RouteLoadBoundary>
            }
          />
          <Route
            path="*"
            element={
              <BrandingProvider>
                <ToastProvider>
                  <ConfirmProvider>
                    <AuthProvider>
                      <AppShell />
                    </AuthProvider>
                  </ConfirmProvider>
                </ToastProvider>
              </BrandingProvider>
            }
          />
        </Routes>
      </LoadingFrame>
    </BrowserRouter>
  );
}
