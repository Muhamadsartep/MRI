import { FileImage, FileText, Paperclip, Trash2, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getErrorMessage } from "../lib/api";
import {
  ATTACHMENT_ACCEPT,
  MAX_ATTACHMENTS_PER_CASE,
  attachmentFileError,
  deleteAttachment,
  formatAttachmentSize,
  listAttachments,
  uploadAttachments,
  type CaseAttachment,
} from "../lib/attachments";
import { AttachmentPreview } from "./AttachmentPreview";
import { BlockSkeleton, ButtonSpinner } from "./Loading";

interface CaseAttachmentsProps {
  caseId: string;
  attachmentCount?: number;
  canUpload: boolean;
  canDelete: boolean;
  onAttachmentsChanged?: (count: number) => void;
  onClose?: () => void;
}

const buttonClass =
  "inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800";

export function CaseAttachments({
  caseId,
  attachmentCount,
  canUpload,
  canDelete,
  onAttachmentsChanged,
  onClose,
}: CaseAttachmentsProps) {
  const [items, setItems] = useState<CaseAttachment[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [operation, setOperation] = useState<"upload" | "delete" | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const observer = useRef(onAttachmentsChanged);
  const lifetime = useRef<AbortController | null>(null);

  useEffect(() => {
    observer.current = onAttachmentsChanged;
  }, [onAttachmentsChanged]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, [caseId]);

  useEffect(() => {
    const controller = new AbortController();
    void listAttachments(caseId, controller.signal).then(
      (loaded) => {
        if (controller.signal.aborted) return;
        setItems(loaded);
        observer.current?.(loaded.length);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLoadError(getErrorMessage(error));
      },
    );
    return () => controller.abort();
  }, [caseId, retry]);

  useEffect(() => {
    if (selectedId) previewRef.current?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  async function addFiles(files: File[]) {
    if (!canUpload || !items || operation || files.length === 0) return;
    const signal = lifetime.current?.signal;
    setOperation("upload");
    setIssues([]);
    setNotice(null);
    setConfirmId(null);
    const added: CaseAttachment[] = [];
    const failures: string[] = [];
    for (const file of files) {
      const error = attachmentFileError(file) ??
        (items.length + added.length >= MAX_ATTACHMENTS_PER_CASE ? "The study already has 10 attachments." : null);
      if (error) {
        failures.push(`${file.name}: ${error}`);
        continue;
      }
      try {
        added.push(...await uploadAttachments(caseId, [file]));
      } catch (err) {
        failures.push(`${file.name}: ${getErrorMessage(err)}`);
      }
    }
    if (signal?.aborted) return;
    if (added.length) {
      const updated = [...added.reverse(), ...items];
      setItems(updated);
      observer.current?.(updated.length);
      setNotice(added.length === 1 ? "1 attachment added." : `${added.length} attachments added.`);
    }
    setIssues(failures);
    setOperation(null);
  }

  async function removeFile(attachment: CaseAttachment) {
    if (!canDelete || !items || operation) return;
    const signal = lifetime.current?.signal;
    setOperation("delete");
    setIssues([]);
    setNotice(null);
    try {
      await deleteAttachment(caseId, attachment.id);
      if (signal?.aborted) return;
      const updated = items.filter((item) => item.id !== attachment.id);
      setItems(updated);
      setSelectedId((id) => id === attachment.id ? null : id);
      setNotice("Attachment deleted.");
      observer.current?.(updated.length);
    } catch (err) {
      if (!signal?.aborted) setIssues([`Could not delete ${attachment.originalName}. ${getErrorMessage(err)}`]);
    } finally {
      if (!signal?.aborted) {
        setConfirmId(null);
        setOperation(null);
      }
    }
  }

  const selected = items?.find((item) => item.id === selectedId);
  const count = items?.length ?? attachmentCount;
  return (
    <section aria-label="Study attachments" className="@container space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-semibold">
          <Paperclip size={15} className="shrink-0" />
          Attachments
          {count !== undefined && <span className="num text-xs font-normal text-slate-500">{count}</span>}
        </h3>
        {canUpload && (
          <>
            <input
              ref={inputRef}
              type="file"
              multiple
              accept={ATTACHMENT_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.currentTarget.files ?? []);
                e.currentTarget.value = "";
                void addFiles(files);
              }}
            />
            <button
              type="button"
              disabled={!items || items.length >= MAX_ATTACHMENTS_PER_CASE || operation !== null}
              onClick={() => inputRef.current?.click()}
              className={buttonClass}
            >
              {operation === "upload" ? <ButtonSpinner /> : <Upload size={14} />} Add files
            </button>
          </>
        )}
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close attachments panel" className={buttonClass}>
            <X size={14} />
          </button>
        )}
      </div>
      {canUpload && <p className="text-xs text-slate-500 dark:text-slate-400">PNG, JPEG, WebP or PDF · 10 MiB each · Up to 10 files</p>}
      {operation && <p role="status" className="text-sm text-slate-500 dark:text-slate-400">{operation === "upload" ? "Uploading files…" : "Deleting attachment…"}</p>}
      {notice && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{notice}</p>}
      {issues.length > 0 && (
        <ul role="alert" className="space-y-1 break-words rounded-md bg-red-50 p-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">
          {issues.map((message, index) => <li key={index}>{message}</li>)}
        </ul>
      )}
      {loadError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">Could not load attachments. {loadError}</p>
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              setLoadError(null);
              setRetry((n) => n + 1);
            }}
          >
            Retry
          </button>
        </div>
      ) : items === null ? (
        <BlockSkeleton label="Loading attachments…" />
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">No attachments yet.</p>
      ) : (
        <div className={`grid min-w-0 items-start gap-2 ${selected ? "@2xl:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)]" : ""}`}>
          <ul className="min-w-0 space-y-1">
            {items.map((item) => {
              const Icon = item.mimeType === "application/pdf" ? FileText : FileImage;
              return (
                <li key={item.id} className="rounded-md border border-slate-200 dark:border-slate-800">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-pressed={selectedId === item.id}
                      aria-label={`Preview ${item.originalName}`}
                      onClick={() => {
                        setSelectedId((id) => id === item.id ? null : item.id);
                        setConfirmId(null);
                      }}
                      className={`flex min-w-0 flex-1 items-center gap-2 rounded-md p-2 text-left text-sm ${
                        selectedId === item.id ? "bg-sky-50 dark:bg-sky-500/10" : "hover:bg-slate-50 dark:hover:bg-slate-800"
                      }`}
                    >
                      <Icon size={16} className="shrink-0 text-slate-500" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate" title={item.originalName}>{item.originalName}</span>
                        <span className="block text-xs text-slate-500 dark:text-slate-400">{formatAttachmentSize(item.sizeBytes)}</span>
                      </span>
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        disabled={operation !== null}
                        aria-label={`Delete ${item.originalName}`}
                        onClick={() => setConfirmId(item.id)}
                        className="mr-1 shrink-0 rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-700 disabled:opacity-40 dark:hover:bg-red-500/10 dark:hover:text-red-300"
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </div>
                  {canDelete && confirmId === item.id && (
                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 p-2 dark:border-slate-800">
                      <span className="mr-auto text-xs">Delete this attachment?</span>
                      <button type="button" className={buttonClass} onClick={() => setConfirmId(null)} disabled={operation !== null}>
                        Keep
                      </button>
                      <button
                        type="button"
                        className="rounded-md bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-40"
                        disabled={operation !== null}
                        onClick={() => void removeFile(item)}
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {selected && (
            <div ref={previewRef} className="min-w-0">
              <AttachmentPreview key={selected.id} attachment={selected} onClose={() => setSelectedId(null)} />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
