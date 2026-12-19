import { useEffect, useState } from "react";
import { useAuth } from "../auth/AuthContext";
import { api } from "../lib/api";

const POLL_MS = 15_000;

/** Whether the current user can open Shift Summary. Staff access is hidden until confirmed. */
export function useShowShiftSummary(): boolean {
  const { user } = useAuth();
  const staffId = user?.role === "STAFF" ? user.id : null;
  const [allowedStaffId, setAllowedStaffId] = useState<string | null>(null);

  useEffect(() => {
    if (staffId === null) return;
    const controller = new AbortController();
    let checking = false;

    async function refresh() {
      if (checking || document.visibilityState === "hidden") return;
      checking = true;
      try {
        const { data } = await api.get<{ showShiftSummaryToStaff: boolean }>("/api/auth/shift-summary", {
          silent: true,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setAllowedStaffId(data.showShiftSummaryToStaff === true ? staffId : null);
        }
      } catch {
        if (!controller.signal.aborted) setAllowedStaffId(null);
      } finally {
        checking = false;
      }
    }

    function onReturn() {
      void refresh();
    }

    onReturn();
    const timer = window.setInterval(onReturn, POLL_MS);
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [staffId]);

  return user?.role === "ADMIN" || (staffId !== null && allowedStaffId === staffId);
}
