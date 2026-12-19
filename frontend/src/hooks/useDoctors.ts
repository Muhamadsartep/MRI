import { useEffect, useState } from "react";
import { listDoctors, type DoctorOption } from "../lib/api";

/** Active radiologists for the "Assigned Radiologist" dropdowns (empty until loaded or if the call fails). */
export function useDoctors(): DoctorOption[] {
  const [doctors, setDoctors] = useState<DoctorOption[]>([]);
  useEffect(() => {
    let cancelled = false;
    listDoctors({ silent: true })
      .then((d) => {
        if (!cancelled) setDoctors(d);
      })
      .catch(() => {
        /* the dropdown simply offers "Unassigned" only */
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return doctors;
}
