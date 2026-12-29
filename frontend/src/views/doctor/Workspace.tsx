import {
  ArrowLeft,
  BookmarkPlus,
  Download,
  ExternalLink,
  ListChecks,
  Lock,
  Mic,
  MicOff,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  PenLine,
  RotateCw,
  Settings2,
  Signature,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useCurrentUser } from "../../auth/AuthContext";
import { useBranding } from "../../branding/BrandingContext";
import { ClinicMark } from "../../branding/ClinicMark";
import { SourceBadge, StatusBadge, UrgencyBadge } from "../../components/Badges";
import { CaseAttachments } from "../../components/CaseAttachments";
import { useConfirm } from "../../components/ConfirmDialog";
import { ButtonSpinner } from "../../components/Loading";
import { useToast } from "../../components/Toast";
import { useDictation } from "../../hooks/useDictation";
import { usePriors } from "../../hooks/usePriors";
import { createTemplate, getErrorMessage, signReport, studyDownloadUrl } from "../../lib/api";
import { accessionOf, formatAgeGender, formatStamp, splitDoctorName } from "../../lib/format";
import { hasVisibleReportText, sanitizeReportHtml, toEditorHtml } from "../../lib/reportFormat";
import type { CaseRecord, ReportTemplate } from "../../types/case";
import { AddendumSection } from "./AddendumSection";
import { DicomViewerFrame } from "./DicomViewerFrame";
import { MySignatureModal } from "./MySignatureModal";
import { PriorStudiesPanel } from "./PriorStudiesPanel";
import { ReportEditor, type ReportEditorHandle } from "./ReportEditor";
import { TemplateSelector } from "./TemplateSelector";
import { TemplatesManager } from "./TemplatesManager";

interface WorkspaceProps {
  caseRecord: CaseRecord;
  templates: ReportTemplate[];
  onBack: () => void;
  onOpenWorklist: () => void;
  onSigned: (updated: CaseRecord) => void;
  /** An addendum was added: the case now carries it. */
  onCaseUpdated: (updated: CaseRecord) => void;
  /** Reload the template list after the manager / "save as template" changed it. */
  onTemplatesChanged: () => Promise<void>;
  /** Notifies the parent whether the unlocked draft differs from what was loaded. */
  onDirtyChange?: (dirty: boolean) => void;
}

/** Split-screen reporting workspace: OHIF viewer (left) + report editor (right). */
export function Workspace({
  caseRecord: c,
  templates,
  onBack,
  onOpenWorklist,
  onSigned,
  onCaseUpdated,
  onTemplatesChanged,
  onDirtyChange,
}: WorkspaceProps) {
  const toast = useToast();
  const confirm = useConfirm();
  const user = useCurrentUser();
  const { branding } = useBranding();
  // A signed report is locked immediately (the server enforces it too): only addenda can follow.
  const locked = c.lockedAt !== null;

  const initialReportRef = useRef(toEditorHtml(c.reportText));
  const [reportText, setReportText] = useState(() => initialReportRef.current);
  // The reporting doctor is the signed-in user (accounting is attributed by this name).
  const [doctorName, setDoctorName] = useState(user.fullName);
  const [submitting, setSubmitting] = useState(false);
  const signBusyRef = useRef(false);
  const [signatureOpen, setSignatureOpen] = useState(false);

  const editorRef = useRef<ReportEditorHandle>(null);

  // Below lg only one pane is visible at a time. On lg+ the right-hand report panel can be collapsed.
  const [mobileTab, setMobileTab] = useState<"viewer" | "report">("viewer");
  const [reportHidden, setReportHidden] = useState(false);
  const reportPanelId = useId();
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const [observedAttachments, setObservedAttachments] = useState<{ baseline?: number; count: number }>();
  const attachmentsPanelId = useId();
  const attachmentCount = observedAttachments && observedAttachments.baseline === c.attachmentCount
    ? observedAttachments.count
    : c.attachmentCount;
  const attachmentLabel = attachmentCount === undefined
    ? "Attachments"
    : `Attachments (${attachmentCount})`;

  const [managerOpen, setManagerOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [newTemplateTitle, setNewTemplateTitle] = useState("");
  const [savingTemplate, setSavingTemplate] = useState(false);

  // Bumping this remounts only the OHIF iframe (a clean reset after an unsupported series / hanging-protocol
  // error); the draft report, dictation and all other state of this workspace are untouched.
  const [viewerKey, setViewerKey] = useState(0);
  const reloadViewer = () => setViewerKey((k) => k + 1);

  // Earlier studies of the same patient, matched on the server (patient code, or exact name + phone).
  const { priors, error: priorsError, reload: reloadPriors } = usePriors(c.id);

  const dictation = useDictation({
    onFinal: (text) => {
      editorRef.current?.insertDictationText(text);
    },
    onError: (message) => toast.error(message),
  });
  const { stop: stopDictation } = dictation;

  // If another session locks/finalizes this study in the background, stop dictation and display the finalized text.
  const prevLockedRef = useRef(locked);
  useEffect(() => {
    if (locked && !prevLockedRef.current) {
      stopDictation();
      const canonical = toEditorHtml(c.reportText);
      initialReportRef.current = canonical;
      setReportText(canonical);
    }
    prevLockedRef.current = locked;
  }, [locked, c.reportText, stopDictation]);

  const isDirty = !locked && !submitting && reportText !== initialReportRef.current;
  const onDirtyChangeRef = useRef(onDirtyChange);
  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange;
  });
  useEffect(() => {
    onDirtyChangeRef.current?.(isDirty);
  }, [isDirty]);
  useEffect(() => () => onDirtyChangeRef.current?.(false), []);
  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  const hasReportContent = hasVisibleReportText(reportText);
  const canSign = !locked && !submitting && hasReportContent && doctorName.trim() !== "";

  /**
   * Inserts a template at the active caret/selection (or replaces a non-blank selection after confirmation).
   * Plain-text templates are converted to sanitized HTML preserving all line breaks and section headings.
   */
  async function applyTemplate(t: ReportTemplate) {
    if (locked) return;
    if (editorRef.current?.hasNonEmptySelection()) {
      const ok = await confirm({
        title: "Replace the selected text?",
        message: `The selected text will be replaced by the template “${t.title}”.`,
        confirmLabel: "Replace",
        tone: "danger",
      });
      if (!ok) return;
    }

    editorRef.current?.insertTemplateContent(t.content);
  }

  function openSaveAsTemplate() {
    setNewTemplateTitle(`${c.bodyPart} ${c.modality} (custom)`);
    setSaveOpen(true);
  }

  async function handleSaveAsTemplate() {
    const title = newTemplateTitle.trim();
    const content = sanitizeReportHtml(reportText);
    if (savingTemplate || !title || !hasVisibleReportText(content)) return;
    setSavingTemplate(true);
    try {
      const created = await createTemplate({ title, modality: c.modality, content });
      await onTemplatesChanged();
      setSaveOpen(false);
      toast.success(`Template saved: ${created.title}`);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSavingTemplate(false);
    }
  }

  async function handleSign() {
    if (!canSign || signBusyRef.current) return;
    signBusyRef.current = true;
    stopDictation();
    // Signing is final: the text locks immediately and can only be extended by addenda.
    try {
      const ok = await confirm({
        title: "Finalize report?",
        message: "The report will be locked. Later changes can only be added as an addendum.",
        confirmLabel: "Finalize",
      });
      if (!ok) return;
      setSubmitting(true);
      const updated = await signReport(c.id, sanitizeReportHtml(reportText), doctorName.trim());
      initialReportRef.current = toEditorHtml(updated.reportText);
      toast.success(`Report finalized: ${c.patientName}`);
      onSigned(updated);
    } catch (err) {
      toast.error(getErrorMessage(err));
      setSubmitting(false);
    } finally {
      signBusyRef.current = false;
    }
  }

  // Ctrl/Cmd+Enter signs from anywhere in the workspace (not only inside the editor), e.g. after picking a template.
  const signRef = useRef(handleSign);
  useEffect(() => {
    signRef.current = handleSign;
  });
  useEffect(() => {
    if (locked) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.key !== "Enter") return;
      e.preventDefault();
      void signRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [locked]);

  const toggleReportPanel = useCallback(() => {
    if (typeof window !== "undefined" && !window.matchMedia("(min-width: 1024px)").matches) {
      setMobileTab((t) => (t === "viewer" ? "report" : "viewer"));
      return;
    }
    setReportHidden((hidden) => !hidden);
  }, []);

  // Ctrl/Cmd+B toggles the right-hand Report panel when focus is outside an editable field (inside TipTap it toggles Bold).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "b") return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.closest(".ProseMirror"))) {
        return;
      }
      e.preventDefault();
      toggleReportPanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleReportPanel]);

  const iconBtn =
    "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-white";

  const mobileIconBtn =
    "inline-flex shrink-0 items-center justify-center rounded-md p-1.5 text-slate-300 transition-colors hover:bg-slate-800 hover:text-white";

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950 text-slate-300">
      {/* Phone / tablet (< lg): compact bar with a Viewer | Report toggle */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900 px-2 py-1.5 lg:hidden">
        <button type="button" onClick={onBack} aria-label="Back to worklist" className={mobileIconBtn}>
          <ArrowLeft size={16} />
        </button>
        <button type="button" onClick={onOpenWorklist} aria-label="Open worklist" className={mobileIconBtn}>
          <ListChecks size={16} />
        </button>
        <div role="tablist" aria-label="Workspace view" className="flex min-w-0 flex-1 rounded-lg bg-slate-950 p-0.5 max-[400px]:order-last max-[400px]:basis-full">
          {(["viewer", "report"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={mobileTab === t}
              onClick={() => setMobileTab(t)}
              className={`flex-1 rounded-md px-3 py-1 text-sm font-medium capitalize transition-colors ${
                mobileTab === t ? "bg-slate-700 text-white" : "text-slate-400 hover:text-slate-300"
              }`}
            >
              {t === "viewer" && attachmentsOpen ? "Attachments" : t}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => {
            setAttachmentsOpen(!(attachmentsOpen && mobileTab === "viewer"));
            setMobileTab("viewer");
          }}
          aria-label={attachmentLabel}
          aria-expanded={attachmentsOpen && mobileTab === "viewer"}
          aria-controls={attachmentsPanelId}
          className={`${mobileIconBtn} gap-1`}
        >
          <Paperclip size={16} />
          {attachmentCount !== undefined && <span className="num text-xs" aria-hidden>{attachmentCount}</span>}
        </button>
        <button
          type="button"
          onClick={() => setSignatureOpen(true)}
          aria-label="My signature"
          className={mobileIconBtn}
        >
          <Signature size={16} />
        </button>
        {c.ohifUrl && (
          <button type="button" onClick={reloadViewer} aria-label="Reload viewer" className={mobileIconBtn}>
            <RotateCw size={16} />
          </button>
        )}
        {c.orthancStudyId && (
          <a
            href={studyDownloadUrl(c.id)}
            target="_blank"
            rel="noreferrer"
            download
            aria-label="Download DICOM study as ZIP (RadiAnt)"
            className={mobileIconBtn}
          >
            <Download size={16} />
          </a>
        )}
        {c.ohifUrl ? (
          <a
            href={c.ohifUrl}
            target="_blank"
            rel="noreferrer"
            aria-label="Open viewer in new tab"
            className={mobileIconBtn}
          >
            <ExternalLink size={16} />
          </a>
        ) : (
          <span className="w-[30px] shrink-0" aria-hidden />
        )}
      </div>

      {/* Split screen from lg up; one pane at a time below */}
      <div
        className={`relative min-h-0 flex-1 lg:grid ${
          reportHidden ? "lg:grid-cols-[minmax(0,1fr)]" : "lg:grid-cols-[minmax(0,68fr)_minmax(340px,32fr)]"
        }`}
      >
        {/* LEFT: viewer */}
        <section
          className={`${mobileTab === "viewer" ? "" : "invisible lg:visible"} absolute inset-0 flex min-h-0 min-w-0 flex-col lg:static ${
            reportHidden ? "" : "lg:border-e lg:border-slate-800"
          }`}
        >
          <div className="hidden shrink-0 items-center justify-between gap-3 border-b border-slate-800 bg-slate-900 px-3 py-1.5 lg:flex">
            <div className="flex min-w-0 items-center gap-2">
              <button type="button" onClick={onBack} className={iconBtn} title="Back to worklist">
                <ArrowLeft size={14} />
                Back
              </button>
              <button type="button" onClick={onOpenWorklist} className={iconBtn} title="Switch to another study">
                <ListChecks size={14} />
                Worklist
              </button>
              <button
                type="button"
                onClick={() => setAttachmentsOpen((open) => !open)}
                aria-label={attachmentLabel}
                aria-expanded={attachmentsOpen}
                aria-controls={attachmentsPanelId}
                title={attachmentLabel}
                className={`${iconBtn} shrink-0 ${attachmentsOpen ? "bg-slate-800 text-white" : ""}`}
              >
                <Paperclip size={14} />
                {attachmentCount !== undefined && <span className="num" aria-hidden>{attachmentCount}</span>}
              </button>
              <span className="ms-1 truncate text-xs text-slate-500">
                {c.modality} · {c.bodyPart}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setSignatureOpen(true)}
                className={iconBtn}
                title={user.signatureUrl ? "Your signature / stamp is set. Click to change it." : "Upload your signature / stamp"}
              >
                <Signature size={14} />
                My signature
                {!user.signatureUrl && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" aria-label="Not set" />}
              </button>
              {c.ohifUrl && (
                <button
                  type="button"
                  onClick={reloadViewer}
                  className={iconBtn}
                  title="Reload the viewer. The report draft is kept."
                >
                  <RotateCw size={14} />
                  Reload viewer
                </button>
              )}
              {c.ohifUrl && (
                <a href={c.ohifUrl} target="_blank" rel="noreferrer" className={iconBtn}>
                  <ExternalLink size={14} />
                  New tab
                </a>
              )}
              {c.orthancStudyId && (
                <a
                  href={studyDownloadUrl(c.id)}
                  target="_blank"
                  rel="noreferrer"
                  download
                  title="Download the DICOM study as a ZIP (for RadiAnt or another desktop viewer)"
                  className={iconBtn}
                >
                  <Download size={14} />
                  DICOM ZIP
                </a>
              )}
              <button
                type="button"
                onClick={toggleReportPanel}
                aria-expanded={!reportHidden}
                aria-controls={reportPanelId}
                aria-label={reportHidden ? "Show report panel" : "Hide report panel"}
                title={reportHidden ? "Show report panel (Ctrl+B)" : "Hide report panel (Ctrl+B)"}
                className={
                  reportHidden
                    ? "inline-flex items-center gap-1.5 rounded-md border border-sky-500/60 bg-sky-500/15 px-2.5 py-0.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25"
                    : iconBtn
                }
              >
                {reportHidden ? (
                  <>
                    <PanelRightOpen size={14} />
                    Show Report
                  </>
                ) : (
                  <PanelRightClose size={14} />
                )}
              </button>
            </div>
          </div>
          <div className="relative min-h-0 flex-1">
            <div id={attachmentsPanelId} hidden={!attachmentsOpen} className="absolute inset-0 overflow-y-auto p-3">
              {attachmentsOpen && (
                <CaseAttachments
                  key={c.id}
                  caseId={c.id}
                  attachmentCount={attachmentCount}
                  canUpload={user.role === "ADMIN" || (user.role === "DOCTOR" && (!c.assignedDoctorId || c.assignedDoctorId === user.id))}
                  canDelete={user.role === "ADMIN"}
                  onAttachmentsChanged={(count) => setObservedAttachments({ baseline: c.attachmentCount, count })}
                  onClose={() => setAttachmentsOpen(false)}
                />
              )}
            </div>
            {c.ohifUrl ? (
              <DicomViewerFrame
                key={`${c.id}:${c.ohifUrl}:${viewerKey}`}
                src={c.ohifUrl}
                title={`OHIF Viewer – ${c.patientName}`}
                active={!attachmentsOpen}
                onRetry={reloadViewer}
              >
                {/* Keep the existing OHIF badge clear of the sidebar toggle and tool buttons. */}
                <div
                  className="absolute top-0 left-[18px] z-20 flex h-[25px] w-[65px] items-center gap-1.5 overflow-hidden bg-[#090c29] px-1.5 select-none md:left-[38px] md:h-[52px] md:w-[134px] md:@[860px]:w-[175px]"
                  title={branding.clinicName}
                >
                  <ClinicMark
                    className="h-3.5 w-3.5 shrink-0 rounded-sm md:h-7 md:w-7 md:rounded-md"
                    textClass="text-[7px] md:text-[11px]"
                  />
                  <span className="min-w-0 truncate text-[8px] leading-none font-semibold text-white md:text-[12px]">
                    {branding.clinicName}
                  </span>
                </div>
              </DicomViewerFrame>
            ) : (
              <div className={`${attachmentsOpen ? "hidden" : "flex"} absolute inset-0 items-center justify-center text-sm text-slate-500`}>
                No images linked.
              </div>
            )}
          </div>
        </section>

        {/* RIGHT: report */}
        <aside
          id={reportPanelId}
          className={`${mobileTab === "report" ? "" : "invisible lg:visible"} ${reportHidden ? "lg:hidden" : ""} absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-y-auto lg:static`}
        >
          {/* Patient header */}
          <div className="shrink-0 border-b border-slate-800 px-4 py-2.5">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-base font-semibold">{c.patientName}</h2>
              <div className="flex shrink-0 items-center gap-2.5">
                <UrgencyBadge urgency={c.urgency} pulse={c.urgency === "STAT" && c.status === "PENDING"} />
                <StatusBadge status={c.status} />
              </div>
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              <span className="num">{accessionOf(c)}</span> · {formatAgeGender(c)} · {c.modality} · {c.bodyPart}
              <span className="ms-1.5 align-middle">
                <SourceBadge source={c.source} />
              </span>
            </p>
            {c.referringDoctor && (
              <p className="mt-0.5 text-xs text-slate-500">
                Referring Physician: <span className="text-slate-400">{c.referringDoctor}</span>
              </p>
            )}
            <PriorStudiesPanel priors={priors} error={priorsError} onRetry={reloadPriors} />
            {c.clinicalNotes && (
              <p className="mt-2 max-h-20 overflow-y-auto rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-[13px] leading-relaxed text-slate-300">
                <span className="me-1.5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                  Clinical history
                </span>
                {c.clinicalNotes}
              </p>
            )}
          </div>

          {/* Templates */}
          {!locked && (
            <div className="flex shrink-0 items-center gap-2 border-b border-slate-800 px-4 py-2.5">
              <TemplateSelector
                templates={templates}
                modality={c.modality}
                onSelect={(t) => void applyTemplate(t)}
              />
              <button
                type="button"
                onClick={() => setManagerOpen(true)}
                title="Manage report templates"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                <Settings2 size={14} />
                Templates
              </button>
            </div>
          )}

          {/* Editor */}
          <div className="flex min-h-[18rem] min-w-0 flex-1 flex-col px-4 py-3">
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor="report-editor" className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                Report
              </label>
              {locked && c.lockedAt && (
                <span
                  className="inline-flex items-center gap-1.5 text-xs text-slate-400"
                  title="Finalized. Changes go in as an addendum."
                >
                  <Lock size={12} className="text-emerald-400" />
                  <span className="num">{formatStamp(c.lockedAt)}</span>
                </span>
              )}
              <div className={`flex items-center gap-1.5 ${locked ? "hidden" : ""}`}>
                <button
                  type="button"
                  onClick={dictation.toggle}
                  disabled={locked || !dictation.supported}
                  aria-pressed={dictation.listening}
                  title={
                    !dictation.supported
                      ? "Dictation needs Chrome or Edge"
                      : dictation.listening
                        ? "Stop dictation"
                        : "Dictate (English)"
                  }
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    dictation.listening
                      ? "border-red-500/60 bg-red-500/15 text-red-300 hover:bg-red-500/25"
                      : "border-slate-700 text-slate-300 hover:bg-slate-800 disabled:hover:bg-transparent"
                  }`}
                >
                  {dictation.listening ? (
                    <>
                      <span className="relative flex h-2 w-2" aria-hidden>
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-red-500" />
                      </span>
                      <MicOff size={14} />
                      Stop
                    </>
                  ) : (
                    <>
                      <Mic size={14} />
                      Dictate
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={openSaveAsTemplate}
                  disabled={locked || !hasReportContent}
                  title="Save the current text as a template"
                  className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-40 disabled:hover:bg-transparent"
                >
                  <BookmarkPlus size={14} />
                  Save template
                </button>
              </div>
            </div>
            {saveOpen && (
              <form
                className="mb-2 flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSaveAsTemplate();
                }}
              >
                <input
                  autoFocus
                  value={newTemplateTitle}
                  onChange={(e) => setNewTemplateTitle(e.target.value)}
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setSaveOpen(false);
                  }}
                  maxLength={200}
                  aria-label="New template title"
                  placeholder={`Template title (${c.modality})`}
                  className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-sm text-slate-300 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30"
                />
                <button
                  type="submit"
                  disabled={savingTemplate || newTemplateTitle.trim() === ""}
                  className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  {savingTemplate && <ButtonSpinner />}
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setSaveOpen(false)}
                  className="rounded-md px-2 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
              </form>
            )}
            <ReportEditor
              id="report-editor"
              ref={editorRef}
              value={reportText}
              onChange={setReportText}
              readOnly={locked}
              listening={dictation.listening}
              placeholder="Findings and impression"
              minHeightClass={locked ? "min-h-[10rem]" : "min-h-[14rem]"}
              onSubmitShortcut={() => void handleSign()}
            />
            {locked && <AddendumSection caseRecord={c} onUpdated={onCaseUpdated} />}
            {dictation.listening && (
              <div
                role="status"
                aria-live="polite"
                className="mt-2 flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm"
              >
                <span className="relative mt-1.5 flex h-2.5 w-2.5 shrink-0" aria-hidden>
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-red-500" />
                </span>
                <p className="min-w-0 break-words text-slate-300">
                  <span className="me-1.5 text-xs font-semibold tracking-wide text-red-300 uppercase">Listening</span>
                  {dictation.interim ? (
                    <span className="text-slate-400 italic">{dictation.interim}</span>
                  ) : (
                    <span className="text-slate-500">Say “new line” or “period” to format.</span>
                  )}
                </p>
              </div>
            )}
          </div>

          {/* Sign */}
          <div className="sticky bottom-0 shrink-0 space-y-2 border-t border-slate-800 bg-slate-950 px-4 py-3">
            {locked ? (
              <p className="text-center text-xs text-slate-400">
                Finalized by {c.doctorName ? splitDoctorName(c.doctorName).name : "radiologist"}
              </p>
            ) : (
              <>
                <label className="block">
                  <span className="mb-1 block text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                    Radiologist
                  </span>
                  <input
                    value={doctorName}
                    onChange={(e) => setDoctorName(e.target.value)}
                    className="w-full rounded-md border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-300 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void handleSign()}
                  disabled={!canSign}
                  className="flex w-full items-center justify-center gap-2 rounded-md bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {submitting ? <ButtonSpinner /> : <PenLine size={16} />}
                  Finalize report
                  <kbd className="num ms-1 hidden rounded bg-sky-700/60 px-1.5 py-0.5 text-[10px] font-medium xl:inline">
                    Ctrl ↵
                  </kbd>
                </button>
              </>
            )}
          </div>
        </aside>
      </div>

      {signatureOpen && <MySignatureModal onClose={() => setSignatureOpen(false)} />}

      {managerOpen && (
        <TemplatesManager
          templates={templates}
          defaultModality={c.modality}
          onChanged={onTemplatesChanged}
          onClose={() => setManagerOpen(false)}
        />
      )}
    </div>
  );
}
