import type { Role } from "../types/role";

const STYLES: Record<Role, string> = {
  STAFF: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  DOCTOR: "bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
  ADMIN: "bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
};

const UNKNOWN = "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400";

export function RoleBadge({ role, title }: { role: Role | string | null; title?: string }) {
  if (!role) return null;
  const style = role === "STAFF" || role === "DOCTOR" || role === "ADMIN" ? STYLES[role] : UNKNOWN;
  return (
    <span
      title={title}
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium ${style}`}
    >
      {role}
    </span>
  );
}
