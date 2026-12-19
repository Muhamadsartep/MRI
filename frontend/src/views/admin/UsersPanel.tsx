import { KeyRound, Pencil, UserPlus } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { useAuth } from "../../auth/AuthContext";
import { ButtonSpinner, TableSkeleton } from "../../components/Loading";
import { Modal } from "../../components/Modal";
import { RoleBadge } from "../../components/RoleBadge";
import { SignatureField } from "../../components/SignatureField";
import { useToast } from "../../components/Toast";
import {
  createUser,
  getErrorMessage,
  listUsers,
  updateUser,
  type ManagedUser,
  type UpdateUserInput,
} from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { ROLES, ROLE_LABEL, type Role } from "../../types/role";
import { useAdminLoad } from "./useAdminLoad";

const inputCls =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950";
const th = "bg-slate-100 dark:bg-slate-900 px-3 py-1.5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400";
const primaryBtn =
  "inline-flex items-center justify-center gap-2 rounded-md bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50";
const ghostBtn =
  "rounded-md border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800";

const ROLE_HELP: Record<Role, string> = {
  STAFF: "Reception: studies, receipts, printing.",
  DOCTOR: "Radiologist: reporting.",
  ADMIN: "All workspaces, users, accounting.",
};

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">{hint}</span>}
    </label>
  );
}

function RoleSelect({ value, onChange, disabled }: { value: Role; onChange: (r: Role) => void; disabled?: boolean }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as Role)}
      disabled={disabled}
      className={inputCls}
    >
      {ROLES.map((r) => (
        <option key={r} value={r}>
          {ROLE_LABEL[r]}
        </option>
      ))}
    </select>
  );
}

function CreateUserModal({ onClose, onCreated }: { onClose: () => void; onCreated: (u: ManagedUser) => void }) {
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState<Role>("STAFF");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valid = username.trim().length >= 3 && fullName.trim() !== "" && password.length >= 8;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await createUser({ username: username.trim(), fullName: fullName.trim(), role, password }));
    } catch (err) {
      setError(getErrorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Add user"
      onClose={onClose}
      widthClass="max-w-md"
      footer={
        <>
          <button type="button" onClick={onClose} className={ghostBtn}>
            Cancel
          </button>
          <button type="submit" form="create-user-form" disabled={!valid || busy} className={primaryBtn}>
            {busy && <ButtonSpinner />}
            Create user
          </button>
        </>
      }
    >
      <form id="create-user-form" onSubmit={(e) => void submit(e)} className="space-y-4">
        <Field label="Full name">
          <input
            className={inputCls}
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            autoFocus
            maxLength={200}
            placeholder="Dr. Jane Doe - Consultant Radiologist"
          />
        </Field>
        <Field label="Username" hint="Letters, digits, dot, dash or underscore. Used to sign in.">
          <input
            className={inputCls}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={50}
          />
        </Field>
        <Field label="Role" hint={ROLE_HELP[role]}>
          <RoleSelect value={role} onChange={setRole} />
        </Field>
        <Field label="Initial password" hint="At least 8 characters. Share it with the user securely.">
          <input
            className={inputCls}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            maxLength={200}
          />
        </Field>
        {error && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

function EditUserModal({
  user,
  isSelf,
  onClose,
  onSaved,
  onSignatureChanged,
}: {
  user: ManagedUser;
  isSelf: boolean;
  onClose: () => void;
  onSaved: (u: ManagedUser, passwordReset: boolean) => void;
  /** The signature image was uploaded or removed (saved immediately, independent of "Save changes"). */
  onSignatureChanged: (userId: string) => void;
}) {
  const [fullName, setFullName] = useState(user.fullName);
  const [role, setRole] = useState<Role>(user.role);
  const [active, setActive] = useState(user.active);
  const [medicalTitle, setMedicalTitle] = useState(user.medicalTitle ?? "");
  const [signatureUrl, setSignatureUrl] = useState(user.signatureUrl);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Only radiologists (and admins, who may also sign) carry a signature and title; the server enforces it too.
  const signs = user.role !== "STAFF" && role !== "STAFF";

  const changes: UpdateUserInput = {};
  if (fullName.trim() !== user.fullName) changes.fullName = fullName.trim();
  if (role !== user.role) changes.role = role;
  if (active !== user.active) changes.active = active;
  if (medicalTitle.trim() !== (user.medicalTitle ?? "")) changes.medicalTitle = medicalTitle.trim() || null;
  if (password !== "") changes.password = password;

  const dirty = Object.keys(changes).length > 0;
  const valid = fullName.trim() !== "" && (password === "" || password.length >= 8);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!dirty || !valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await updateUser(user.id, changes), changes.password !== undefined);
    } catch (err) {
      setError(getErrorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Edit ${user.username}`}
      onClose={onClose}
      widthClass="max-w-md"
      footer={
        <>
          <button type="button" onClick={onClose} className={ghostBtn}>
            Cancel
          </button>
          <button type="submit" form="edit-user-form" disabled={!dirty || !valid || busy} className={primaryBtn}>
            {busy && <ButtonSpinner />}
            Save changes
          </button>
        </>
      }
    >
      <form id="edit-user-form" onSubmit={(e) => void submit(e)} className="space-y-4">
        <Field label="Full name">
          <input className={inputCls} value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={200} />
        </Field>
        <Field
          label="Role"
          hint={isSelf ? "You can't change your own role." : `${ROLE_HELP[role]} Changing it signs the user out.`}
        >
          <RoleSelect value={role} onChange={setRole} disabled={isSelf} />
        </Field>

        {signs && (
          <>
            <Field
              label="Medical title"
              hint="Printed under the signature on reports and the public verification page."
            >
              <input
                className={inputCls}
                value={medicalTitle}
                onChange={(e) => setMedicalTitle(e.target.value)}
                maxLength={100}
                placeholder="Consultant Radiologist"
              />
            </Field>
            <div>
              <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">
                Signature &amp; stamp
              </span>
              <SignatureField
                userId={user.id}
                signatureUrl={signatureUrl}
                onChanged={(r) => {
                  setSignatureUrl(r.signatureUrl);
                  onSignatureChanged(user.id);
                }}
              />
            </div>
          </>
        )}

        <label className="flex items-start gap-3 rounded-md border border-slate-200 px-3 py-2.5 dark:border-slate-800">
          <input
            type="checkbox"
            checked={active}
            onChange={(e) => setActive(e.target.checked)}
            disabled={isSelf}
            className="mt-0.5 h-4 w-4 accent-sky-600"
          />
          <span>
            <span className="block text-sm font-medium">Account active</span>
            <span className="block text-xs text-slate-500 dark:text-slate-400">
              {isSelf
                ? "You can't deactivate your own account."
                : "Deactivated users can't sign in and are signed out immediately."}
            </span>
          </span>
        </label>

        <Field label="Reset password" hint="Leave empty to keep the current password. The user is signed out everywhere.">
          <div className="relative">
            <KeyRound size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-400" />
            <input
              className={`${inputCls} pl-9`}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              placeholder="New password (min. 8 characters)"
              maxLength={200}
            />
          </div>
        </Field>

        {error && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

export function UsersPanel() {
  const toast = useToast();
  const { user: me, refreshUser } = useAuth();
  const { data: users, initialLoading, refreshing, error, load } = useAdminLoad(listUsers);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ManagedUser | null>(null);

  return (
    <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div>
          <h2 className="text-sm font-semibold">Users &amp; permissions</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Each account belongs to one role and only sees that role&rsquo;s portal.
          </p>
        </div>
        <button type="button" onClick={() => setCreating(true)} className={primaryBtn}>
          <UserPlus size={16} />
          Add user
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 px-4 py-3 text-sm text-red-600 dark:text-red-400">
          <p role="alert">{error}</p>
          <button type="button" disabled={refreshing} onClick={() => void load()} className="inline-flex items-center gap-1 font-medium underline disabled:opacity-60">
            {refreshing && <ButtonSpinner />} Retry
          </button>
        </div>
      )}
      {(!error || !!users?.length) && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className={`${th} text-left`}>User</th>
                <th className={`${th} text-left`}>Role</th>
                <th className={`${th} text-left`}>Status</th>
                <th className={`${th} text-left whitespace-nowrap`}>Created</th>
                <th className={`${th} text-right`}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {initialLoading && <TableSkeleton columns={5} label="Loading users…" />}
              {users?.map((u) => (
                <tr key={u.id} className={u.active ? "" : "opacity-60"}>
                  <td className="px-3 py-1.5">
                    <div className="font-medium">
                      {u.fullName}
                      {u.id === me?.id && (
                        <span className="ml-2 text-xs font-normal text-slate-500 dark:text-slate-400">(you)</span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">@{u.username}</div>
                  </td>
                  <td className="px-3 py-1.5">
                    <RoleBadge role={u.role} />
                  </td>
                  <td className="px-3 py-1.5">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
                        u.active
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300"
                          : "bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {u.active ? "Active" : "Disabled"}
                    </span>
                  </td>
                  <td className="px-3 py-1.5 whitespace-nowrap text-slate-500 dark:text-slate-400">
                    {formatDateTime(u.createdAt)}
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <button
                      type="button"
                      onClick={() => setEditing(u)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                    >
                      <Pencil size={13} />
                      Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {creating && (
        <CreateUserModal
          onClose={() => setCreating(false)}
          onCreated={(u) => {
            setCreating(false);
            toast.success(`User created: ${u.username}`);
            void load();
          }}
        />
      )}
      {editing && (
        <EditUserModal
          user={editing}
          isSelf={editing.id === me?.id}
          onClose={() => setEditing(null)}
          onSignatureChanged={(id) => {
            void load();
            if (id === me?.id) void refreshUser();
          }}
          onSaved={(u, passwordReset) => {
            setEditing(null);
            toast.success(passwordReset ? `${u.username}: saved, password reset` : `${u.username}: saved`);
            void load();
          }}
        />
      )}
    </section>
  );
}
