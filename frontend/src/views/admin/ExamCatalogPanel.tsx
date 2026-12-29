import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ButtonSpinner, TableSkeleton } from "../../components/Loading";
import { Modal } from "../../components/Modal";
import { Field, formatIqd, inputCls } from "../../components/PricingFields";
import { useToast } from "../../components/Toast";
import { createExam, deleteExam, getErrorMessage, listExams, updateExam, type RequestOptions } from "../../lib/api";
import { MODALITIES, type ExamCatalogItem, type Modality } from "../../types/case";
import { useAdminLoad } from "./useAdminLoad";

const th = "bg-slate-50/80 dark:bg-slate-800/50 px-3 py-1.5 text-start text-[11px] font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400";

interface Draft {
  id: string | null;
  name: string;
  modality: Modality;
  defaultPrice: string;
  active: boolean;
}

const EMPTY: Draft = { id: null, name: "", modality: "MRI", defaultPrice: "", active: true };

function loadExams(options: RequestOptions) {
  return listExams(true, options);
}

/** Admin: the price list that staff pick from when uploading, and that DICOM auto-push matches against. */
export function ExamCatalogPanel() {
  const toast = useToast();
  const { data: exams, initialLoading, refreshing, error, load: refresh } = useAdminLoad(loadExams);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const price = draft ? Number(draft.defaultPrice) : NaN;
  const priceInvalid =
    draft !== null &&
    draft.defaultPrice.trim() !== "" &&
    (!Number.isInteger(price) || price < 0 || price > 1_000_000_000);
  const valid =
    draft !== null &&
    draft.name.trim() !== "" &&
    draft.defaultPrice.trim() !== "" &&
    Number.isInteger(price) &&
    price >= 0 &&
    price <= 1_000_000_000;

  function setRowBusy(id: string, on: boolean) {
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function edit(e: ExamCatalogItem) {
    if (busyIds.has(e.id)) return;
    setFormError(null);
    setDraft({ id: e.id, name: e.name, modality: e.modality, defaultPrice: String(e.defaultPrice), active: e.active });
  }

  async function handleSave(ev: FormEvent) {
    ev.preventDefault();
    if (!draft || !valid || busy) return;
    setBusy(true);
    setFormError(null);
    try {
      const body = { name: draft.name.trim(), modality: draft.modality, defaultPrice: price, active: draft.active };
      if (draft.id) await updateExam(draft.id, body);
      else await createExam(body);
      toast.success(`Exam saved: ${body.name}`);
      setDraft(null);
      await refresh();
    } catch (err) {
      setFormError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(e: ExamCatalogItem) {
    if (busyIds.has(e.id)) return;
    setRowBusy(e.id, true);
    try {
      await updateExam(e.id, { active: !e.active });
      await refresh();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setRowBusy(e.id, false);
    }
  }

  async function handleDelete(e: ExamCatalogItem) {
    if (busyIds.has(e.id)) return;
    setRowBusy(e.id, true);
    try {
      await deleteExam(e.id);
      toast.success(`Exam deleted: ${e.name}`);
      setConfirmDeleteId(null);
      await refresh();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setRowBusy(e.id, false);
    }
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 className="text-sm font-semibold">Exam catalog</h2>
        <button
          type="button"
          onClick={() => {
            setFormError(null);
            setDraft(EMPTY);
          }}
          className="inline-flex shrink-0 items-center gap-2 rounded-md bg-sky-600 px-3 py-2 text-sm font-semibold text-white hover:bg-sky-700"
        >
          <Plus size={16} />
          Add exam
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 px-4 py-3 text-sm text-red-600 dark:text-red-400">
          <p role="alert">{error}</p>
          <button type="button" disabled={refreshing} onClick={() => void refresh()} className="inline-flex items-center gap-1 font-medium underline disabled:opacity-60">
            {refreshing && <ButtonSpinner />} Retry
          </button>
        </div>
      )}
      {(!error || !!exams?.length) && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className={th}>Exam</th>
                <th className={th}>Modality</th>
                <th className={`${th} text-end`}>Default price</th>
                <th className={th}>Active</th>
                <th className={`${th} text-end`}>Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {initialLoading && <TableSkeleton columns={5} label="Loading exam catalog…" />}
              {exams?.map((e) => {
                const rowBusy = busyIds.has(e.id);
                return (
                <tr key={e.id} className={e.active ? undefined : "opacity-60"}>
                  <td className="px-3 py-1.5 font-medium">{e.name}</td>
                  <td className="px-3 py-1.5">{e.modality}</td>
                  <td className="px-3 py-1.5 text-end num">{formatIqd(e.defaultPrice)}</td>
                  <td className="px-3 py-1.5">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={e.active}
                      aria-label={`${e.name} active`}
                      disabled={rowBusy}
                      onClick={() => void toggleActive(e)}
                      className={`relative h-5 w-9 rounded-full transition-colors disabled:opacity-50 ${e.active ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-600"}`}
                    >
                      <span
                        className={`absolute top-0.5 start-0.5 h-4 w-4 rounded-full bg-white transition-transform ${e.active ? "translate-x-4 rtl:-translate-x-4" : ""}`}
                      />
                    </button>
                  </td>
                  <td className="px-3 py-1.5 text-end whitespace-nowrap">
                    <button
                      type="button"
                      disabled={rowBusy}
                      onClick={() => edit(e)}
                      aria-label={`Edit ${e.name}`}
                      className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-800"
                    >
                      <Pencil size={15} />
                    </button>
                    {confirmDeleteId === e.id ? (
                      <>
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => void handleDelete(e)}
                          className="ms-1 rounded-md bg-red-600 px-2 py-1 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => setConfirmDeleteId(null)}
                          className="ms-1 rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-800"
                        >
                          Keep
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={rowBusy}
                        onClick={() => setConfirmDeleteId(e.id)}
                        aria-label={`Delete ${e.name}`}
                        className="rounded-md p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-50 dark:hover:bg-red-500/10"
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </td>
                </tr>
                );
              })}
              {exams?.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-sm text-slate-500">
                    No exams yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {draft && (
        <Modal
          title={draft.id ? "Edit exam" : "Add exam"}
          onClose={() => { if (!busy) setDraft(null); }}
          widthClass="max-w-md"
          footer={
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => setDraft(null)}
                className="rounded-md px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="exam-form"
                disabled={!valid || busy}
                className="inline-flex items-center gap-2 rounded-md bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy && <ButtonSpinner />}
                {busy ? "Saving…" : "Save"}
              </button>
            </>
          }
        >
          <form id="exam-form" onSubmit={(ev) => void handleSave(ev)} className="space-y-4">
            <Field label="Name *">
              <input
                className={inputCls}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="e.g. MRI Brain"
                autoFocus
              />
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Modality *">
                <select
                  className={inputCls}
                  value={draft.modality}
                  onChange={(e) => setDraft({ ...draft, modality: e.target.value as Modality })}
                >
                  {MODALITIES.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Default price (IQD) *">
                <input
                  className={`${inputCls} ${priceInvalid ? "border-red-500" : ""}`}
                  type="number"
                  min={0}
                  max={1_000_000_000}
                  step={250}
                  inputMode="numeric"
                  value={draft.defaultPrice}
                  onChange={(e) => setDraft({ ...draft, defaultPrice: e.target.value })}
                />
              </Field>
            </div>
            {priceInvalid && (
              <p role="alert" className="-mt-2 text-xs text-red-600 dark:text-red-400">
                Default price must be a whole IQD amount (0 – 1,000,000,000).
              </p>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.active}
                onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
              />
              Active
            </label>
            {formError && (
              <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">
                {formError}
              </p>
            )}
          </form>
        </Modal>
      )}
    </section>
  );
}
