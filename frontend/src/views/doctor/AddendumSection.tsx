import { MessageSquarePlus } from "lucide-react";
import { useState, type FormEvent, type KeyboardEvent } from "react";
import { ButtonSpinner } from "../../components/Loading";
import { useToast } from "../../components/Toast";
import { addAddendum, getErrorMessage } from "../../lib/api";
import { formatDateTime, splitDoctorName } from "../../lib/format";
import type { CaseRecord } from "../../types/case";

interface AddendumSectionProps {
  caseRecord: CaseRecord;
  /** Receives the case with its new addendum. */
  onUpdated: (updated: CaseRecord) => void;
}

/** Addenda of a signed & locked report (oldest first) plus the form to add another. */
export function AddendumSection({ caseRecord: c, onUpdated }: AddendumSectionProps) {
  const toast = useToast();
  const addendums = c.addendums ?? [];
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      onUpdated(await addAddendum(c.id, trimmed));
      setText("");
      toast.success("Addendum added");
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void submit();
    }
  }

  return (
    <section aria-label="Addenda" className="mt-3 space-y-2">
      <h3 className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
        Addenda{addendums.length > 0 && <span className="ml-1.5 text-slate-600">{addendums.length}</span>}
      </h3>

      {addendums.length === 0 ? (
        <p className="text-sm text-slate-500">No addenda.</p>
      ) : (
        <ol className="space-y-2">
          {addendums.map((a, i) => (
            <li key={a.id} className="rounded-lg border-l-2 border-sky-500 bg-slate-900 px-3 py-2">
              <p className="text-xs font-semibold text-slate-400">
                Addendum {i + 1} · {formatDateTime(a.createdAt)} · {splitDoctorName(a.doctorName).name}
              </p>
              <p className="mt-1 text-sm leading-relaxed whitespace-pre-wrap text-slate-300">{a.text}</p>
            </li>
          ))}
        </ol>
      )}

      <form onSubmit={(e) => void submit(e)} className="space-y-2">
        <label htmlFor="addendum-text" className="sr-only">
          New addendum
        </label>
        <textarea
          id="addendum-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          rows={3}
          maxLength={10_000}
          placeholder="Addendum text"
          className="w-full resize-y rounded-lg border border-slate-800 bg-slate-900 p-2.5 text-sm leading-relaxed text-slate-300 outline-none placeholder:text-slate-600 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30"
        />
        <button
          type="submit"
          disabled={busy || text.trim() === ""}
          className="inline-flex items-center gap-2 rounded-md bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? <ButtonSpinner /> : <MessageSquarePlus size={15} />}
          Add Addendum
        </button>
      </form>
    </section>
  );
}
