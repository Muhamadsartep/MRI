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
    <header className="z-10 shrink-0 border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex h-11 items-center gap-3 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <ClinicLogo className="h-6 w-6 shrink-0" iconSize={14} />
          <span className="truncate text-sm font-semibold" title={branding.clinicName}>
            {branding.clinicName}
          </span>
        </div>

        {user?.role === "ADMIN" && (
          <nav aria-label="Workspace" className="ml-1 flex shrink-0 items-center gap-0.5 border-l border-slate-200 pl-3 dark:border-slate-800">
            {WORKSPACES.map((w) => (
              <NavLink
                key={w.to}
                to={w.to}
                className={({ isActive }) =>
                  `rounded px-2 py-1 text-xs font-medium ${
                    isActive
                      ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                      : "text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                  }`
                }
              >
                {w.label}
              </NavLink>
            ))}
          </nav>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <PacsIndicator />
          {user && (
            <div className="hidden min-w-0 items-center gap-1.5 text-xs sm:flex" title={`${user.fullName} (${ROLE_LABEL[user.role]})`}>
              <span className="max-w-[14rem] truncate font-medium text-slate-800 dark:text-slate-300">{user.fullName}</span>
              <span className="text-[10px] font-semibold tracking-wide text-slate-500 uppercase">{ROLE_LABEL[user.role]}</span>
            </div>
          )}
          <button
            type="button"
            onClick={onToggleTheme}
            disabled={themeLocked}
            title={themeLocked ? "The reporting workspace is always dark" : undefined}
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent dark:text-slate-400 dark:hover:bg-slate-800"
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          <button
            type="button"
            onClick={() => void logout()}
            aria-label="Sign out"
            className="inline-flex items-center gap-1.5 rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <LogOut size={13} />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </div>
    </header>
  );
}
