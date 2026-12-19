import { useDoctors } from "../hooks/useDoctors";
import { Field, inputCls } from "./PricingFields";

interface AssignedDoctorFieldProps {
  /** Selected doctor id, "" = unassigned. */
  value: string;
  onChange: (id: string) => void;
  className?: string;
}

/** "Assigned Radiologist" dropdown: active doctors plus the unassigned pool. */
export function AssignedDoctorField({ value, onChange, className }: AssignedDoctorFieldProps) {
  const doctors = useDoctors();
  // Keep a currently assigned doctor visible even if they were deactivated since.
  const known = value === "" || doctors.some((d) => d.id === value);

  return (
    <Field label="Assigned Radiologist" className={className}>
      <select className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Unassigned / Any Doctor</option>
        {!known && <option value={value}>(current radiologist)</option>}
        {doctors.map((d) => (
          <option key={d.id} value={d.id}>
            {d.fullName}
          </option>
        ))}
      </select>
    </Field>
  );
}
