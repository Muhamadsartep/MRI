import { useEffect, useRef, useState } from "react";
import { BlockSkeleton } from "../../components/Loading";
import { api, getErrorMessage } from "../../lib/api";

type Settings = { showShiftSummaryToStaff: boolean };
const SETTINGS_URL = "/api/admin/settings";

// A save should finish even if the admin switches tabs. A newly mounted card reads after that save settles.
let pendingSave: Promise<boolean> | null = null;

async function loadSetting(signal: AbortSignal): Promise<boolean> {
  await pendingSave?.catch(() => undefined);
  const { data } = await api.get<Settings>(SETTINGS_URL, { signal });
  return data.showShiftSummaryToStaff;
}

function saveSetting(showShiftSummaryToStaff: boolean): Promise<boolean> {
  pendingSave = api.put<Settings>(SETTINGS_URL, { showShiftSummaryToStaff })
    .then(({ data }) => data.showShiftSummaryToStaff)
    .finally(() => { pendingSave = null; });
  return pendingSave;
}

export function SettingsCard() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const readController = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    readController.current = controller;
    void loadSetting(controller.signal).then(
      (value) => { if (!controller.signal.aborted) setEnabled(value); },
      (err: unknown) => { if (!controller.signal.aborted) setError(`Could not load setting: ${getErrorMessage(err)}`); },
    );
    return () => controller.abort();
  }, [loadAttempt]);

  async function toggle() {
    const signal = readController.current?.signal;
    if (!signal || signal.aborted || enabled === null || saving || pendingSave) return;
    const previous = enabled;
    setEnabled(!previous);
    setSaving(true);
    setError(null);
    try {
      const saved = await saveSetting(!previous);
      if (!signal.aborted) setEnabled(saved);
    } catch (err) {
      if (signal.aborted) return;
      setEnabled(previous);
      setError(`Could not confirm save: ${getErrorMessage(err)}`);
      // A timed-out request may have persisted. Re-read before enabling the toggle again.
      try {
        const current = await loadSetting(signal);
        if (!signal.aborted) setEnabled(current);
      } catch {
        if (!signal.aborted) setEnabled(null);
      }
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <h2 className="text-sm font-semibold">Settings</h2>
      <div className="mt-3 flex items-start justify-between gap-4">
        <div>
          <label htmlFor="shift-summary-setting" className="text-sm font-medium">
            Show Shift Summary to Reception / Staff
          </label>
          <p id="shift-summary-setting-help" className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Turning this off hides the Shift Summary button and blocks its API for Reception / Staff.
            Administrators keep access.
          </p>
        </div>
        <button
          id="shift-summary-setting"
          type="button"
          role="switch"
          aria-checked={enabled === true}
          aria-describedby="shift-summary-setting-help"
          disabled={enabled === null || saving}
          onClick={() => void toggle()}
          className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-60 ${
            enabled ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-600"
          }`}
        >
          <span className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform ${enabled ? "translate-x-4" : ""}`} />
        </button>
      </div>
      {saving && <p role="status" className="mt-2 text-xs text-slate-500 dark:text-slate-400">Saving…</p>}
      {enabled === null && !saving && !error && (
        <BlockSkeleton lines={1} label="Loading settings…" className="mt-2 max-w-xs" />
      )}
      {error && (
        <div className="mt-2 flex items-center gap-2 text-xs text-red-600 dark:text-red-400">
          <p role="alert">{error}</p>
          {enabled === null && !saving && (
            <button type="button" className="font-medium underline" onClick={() => {
              setError(null);
              setLoadAttempt((attempt) => attempt + 1);
            }}>
              Retry
            </button>
          )}
        </div>
      )}
    </section>
  );
}
