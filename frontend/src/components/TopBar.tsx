import { LogOut, Moon, Sun } from "lucide-react";
import { NavLink } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { ClinicLogo } from "../branding/ClinicLogo";
import { useBranding } from "../branding/BrandingContext";
import type { Theme } from "../hooks/useTheme";
import { ROLE_LABEL } from "../types/role";
import { PacsIndicator } from "./PacsIndicator";

interface TopBarProps {
  theme: Theme;
  themeLocked: boolean;
  onToggleTheme: () => void;
}

/** Workspaces an administrator can move between. */
const WORKSPACES = [
  { to: "/staff", label: "Reception" },
  { to: "/doctor", label: "Reporting" },
  { to: "/admin", label: "Admin" },
] as const;

export function TopBar({ theme, themeLocked, onToggleTheme }: TopBarProps) {
  const { branding } = useBranding();
  const { user, logout } = useAuth();

  return (
    <header className="z-10 shrink-0 border-b border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex h-11 items-center gap-3 px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <ClinicLogo className="h-6 w-6 shrink-0" iconSize={14} />
          <span className="truncate text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100" title={branding.clinicName}>
            {branding.clinicName}
          </span>
        </div>

        {user?.role === "ADMIN" && (
          <nav aria-label="Workspace" className="ms-1 flex shrink-0 items-center gap-1 border-s border-slate-200/80 ps-3 dark:border-slate-800">
            {WORKSPACES.map((w) => (
              <NavLink
                key={w.to}
                to={w.to}
                className={({ isActive }) =>
                  `rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    isActive
                      ? "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100"
                      : "text-slate-500 hover:bg-slate-100/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-slate-100"
                  }`
                }
              >
                {w.label}
              </NavLink>
            ))}
          </nav>
        )}

        <div className="ms-auto flex shrink-0 items-center gap-2">
          <PacsIndicator />
          {user && (
            <div className="hidden min-w-0 items-center gap-1.5 text-xs sm:flex" title={`${user.fullName} (${ROLE_LABEL[user.role]})`}>
              <span className="max-w-[14rem] truncate font-medium text-slate-800 dark:text-slate-200">{user.fullName}</span>
              <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500">{ROLE_LABEL[user.role]}</span>
            </div>
          )}
          <button
            type="button"
            onClick={onToggleTheme}
            disabled={themeLocked}
            title={themeLocked ? "The reporting workspace is always dark" : undefined}
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          <button
            type="button"
            onClick={() => void logout()}
            aria-label="Sign out"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <LogOut size={14} />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </div>
    </header>
  );
}
