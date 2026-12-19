import type { Role } from "../types/role";

const STYLES: Record<Role, string> = {
  STAFF:
    "bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20",
  DOCTOR: "bg-sky-50 text-sky-700 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-400/20",
  ADMIN:
    "bg-violet-50 text-violet-700 ring-violet-600/20 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-400/20",
};

const UNKNOWN = "bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-800 dark:text-slate-400";

export function RoleBadge({ role, title }: { role: Role | string | null; title?: string }) {
  if (!role) return null;
  const style = role === "STAFF" || role === "DOCTOR" || role === "ADMIN" ? STYLES[role] : UNKNOWN;
  return (
    <span
      title={title}
      className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold tracking-wide ring-1 ring-inset ${style}`}
    >
      {role}
    </span>
  );
}
