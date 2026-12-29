import { ArrowLeft, Plus, Save, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { ButtonSpinner } from "../../components/Loading";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { createTemplate, deleteTemplate, getErrorMessage, updateTemplate, type TemplateInput } from "../../lib/api";
import { hasVisibleReportText, sanitizeReportHtml, toEditorHtml } from "../../lib/reportFormat";
import { MODALITIES, type Modality, type ReportTemplate } from "../../types/case";
import { ReportEditor } from "./ReportEditor";

type Filter = "ALL" | Modality;
type Selection = { kind: "none" } | { kind: "new" } | { kind: "existing"; id: string };

interface TemplatesManagerProps {
  templates: ReportTemplate[];
  defaultModality: Modality;
  /** Called after any create/update/delete so the parent can reload the list. */
  onChanged: () => Promise<void>;
  onClose: () => void;
}

const fieldCls =
  "w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-300 outline-none placeholder:text-slate-600 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 disabled:opacity-60";

export function TemplatesManager({ templates, defaultModality, onChanged, onClose }: TemplatesManagerProps) {
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>("ALL");
  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState<Selection>({ kind: "none" });
  const [draft, setDraft] = useState<TemplateInput>({ title: "", modality: defaultModality, content: "" });
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter(
      (t) => (filter === "ALL" || t.modality === filter) && t.title.toLowerCase().includes(q),
    );
  }, [templates, filter, search]);

  const counts = {
    ALL: templates.length,
    MRI: templates.filter((t) => t.modality === "MRI").length,
    CT: templates.filter((t) => t.modality === "CT").length,
    XRAY: templates.filter((t) => t.modality === "XRAY").length,
  };

  function openExisting(t: ReportTemplate) {
    if (busy) return;
    setSelection({ kind: "existing", id: t.id });
    setDraft({ title: t.title, modality: t.modality, content: toEditorHtml(t.content) });
    setConfirmDelete(false);
  }

  function openNew() {
    if (busy) return;
    setSelection({ kind: "new" });
    setDraft({ title: "", modality: filter === "ALL" ? defaultModality : filter, content: "" });
    setConfirmDelete(false);
  }

  const valid = draft.title.trim() !== "" && hasVisibleReportText(draft.content);

  async function handleSave() {
    if (!valid || selection.kind === "none" || busy) return;
    setBusy(true);
    try {
      const payload: TemplateInput = {
        title: draft.title.trim(),
        modality: draft.modality,
        content: sanitizeReportHtml(draft.content),
      };
      if (selection.kind === "new") {
        const created = await createTemplate(payload);
        setSelection({ kind: "existing", id: created.id });
        toast.success(`Template saved: ${created.title}`);
      } else {
        const updated = await updateTemplate(selection.id, payload);
        toast.success(`Template saved: ${updated.title}`);
      }
      await onChanged();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (selection.kind !== "existing") return;
    setBusy(true);
    try {
      await deleteTemplate(selection.id);
      toast.success("Template deleted");
      setSelection({ kind: "none" });
      setConfirmDelete(false);
      await onChanged();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const filters: Filter[] = ["ALL", ...MODALITIES];

  return (
    <Modal title="Manage report templates" onClose={onClose} widthClass="max-w-5xl">
      {/* Phones: list and editor are separate screens. md+: side by side. */}
      <div className="grid h-[70dvh] min-h-[320px] grid-cols-1 gap-4 text-slate-300 md:h-[62vh] md:min-h-[360px] md:grid-cols-[260px_minmax(0,1fr)]">
        {/* List */}
        <div className={`${selection.kind === "none" ? "flex" : "hidden md:flex"} min-h-0 min-w-0 flex-col gap-2`}>
          <button
            type="button"
            disabled={busy}
            onClick={openNew}
            className="inline-flex items-center justify-center gap-2 rounded-md bg-sky-600 px-3 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus size={16} />
            Add New Template
          </button>

          <div role="tablist" className="flex gap-1 rounded-lg bg-slate-950 p-1">
            {filters.map((f) => (
              <button
                key={f}
                type="button"
                role="tab"
                aria-selected={filter === f}
                onClick={() => setFilter(f)}
                className={`flex-1 rounded-md px-2 py-1 text-xs font-medium ${
                  filter === f ? "bg-slate-700 text-white" : "text-slate-400 hover:text-slate-300"
                }`}
              >
                {f === "ALL" ? "All" : f} <span className="opacity-60">{counts[f]}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5">
            <Search size={14} className="text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search…"
              aria-label="Search templates"
              className="w-full bg-transparent text-sm outline-none placeholder:text-slate-500"
            />
          </div>

          <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
            {visible.length === 0 && (
              <li className="px-2 py-6 text-center text-sm text-slate-500">No templates found.</li>
            )}
            {visible.map((t) => {
              const selected = selection.kind === "existing" && selection.id === t.id;
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => openExisting(t)}
                    className={`flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-60 ${
                      selected
                        ? "border-sky-500 bg-sky-500/10"
                        : "border-transparent hover:border-slate-700 hover:bg-slate-800/70"
                    }`}
                  >
                    <span className="truncate">{t.title}</span>
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">
                      {t.modality}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        {/* Editor */}
        {selection.kind === "none" ? (
          <div className="hidden items-center justify-center rounded-lg border border-dashed border-slate-700 text-sm text-slate-500 md:flex">
            Select a template.
          </div>
        ) : (
          <form
            className="flex min-h-0 min-w-0 flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSave();
            }}
          >
            <button
              type="button"
              disabled={busy}
              onClick={() => setSelection({ kind: "none" })}
              className="inline-flex items-center gap-1.5 self-start rounded-md px-1 py-0.5 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50 md:hidden"
            >
              <ArrowLeft size={14} />
              All templates
            </button>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-400">Title</span>
                <input
                  className={fieldCls}
                  value={draft.title}
                  onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
                  disabled={busy}
                  placeholder="e.g. Brain MRI – Acute Infarct"
                  maxLength={200}
                />
              </label>
              <div>
                <span className="mb-1 block text-xs font-medium text-slate-400">Modality</span>
                <div role="radiogroup" aria-label="Modality" className="flex rounded-md bg-slate-950 p-1">
                  {MODALITIES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="radio"
                      aria-checked={draft.modality === m}
                      disabled={busy}
                      onClick={() => setDraft((prev) => ({ ...prev, modality: m }))}
                      className={`rounded px-3 py-1.5 text-sm font-medium ${
                        draft.modality === m ? "bg-slate-600 text-white" : "text-slate-400 hover:text-slate-300"
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <span className="mb-1 block text-xs font-medium text-slate-400">Content</span>
              <ReportEditor
                key={selection.kind === "existing" ? `existing:${selection.id}` : selection.kind}
                id="template-content-editor"
                value={draft.content}
                onChange={(content) => setDraft((prev) => ({ ...prev, content }))}
                readOnly={busy}
                minHeightClass="min-h-[12rem]"
                placeholder="TECHNIQUE / FINDINGS / IMPRESSION"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              {selection.kind === "existing" ? (
                confirmDelete ? (
                  <div className="flex items-center gap-2 text-sm">
                    <span className="text-red-300">Delete this template?</span>
                    <button
                      type="button"
                      onClick={() => void handleDelete()}
                      disabled={busy}
                      className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                    >
                      Yes, delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="rounded-md px-2 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-md border border-red-500/40 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/10 disabled:opacity-50"
                  >
                    <Trash2 size={14} />
                    Delete
                  </button>
                )
              ) : (
                <span />
              )}

              <button
                type="submit"
                disabled={!valid || busy}
                className="inline-flex items-center gap-2 rounded-md bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? <ButtonSpinner /> : <Save size={16} />}
                {selection.kind === "new" ? "Create template" : "Save changes"}
              </button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
