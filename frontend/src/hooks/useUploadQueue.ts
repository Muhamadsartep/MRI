import axios from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "../components/Toast";
import { getErrorMessage, uploadCase, type UploadedCase } from "../lib/api";
import { uploadAttachments, type UploadCaseWithAttachmentsInput } from "../lib/attachments";

/** How many studies are sent to the server at the same time. */
export const MAX_CONCURRENT_UPLOADS = 2;

export type UploadState = "queued" | "uploading" | "indexing" | "attaching" | "error";

/** An optimistic "case" row that lives only on the client until the backend returns the saved Case. */
export interface UploadJob {
  /** Temporary id, e.g. `tmp-3`. */
  id: string;
  status: "UPLOADING";
  state: UploadState;
  /** 0-100, share of the ZIP that has been sent. */
  progress: number | null;
  error: string | null;
  input: UploadCaseWithAttachmentsInput;
  createdAt: string;
}

export interface UploadCompletionMeta {
  /** Number of queued attachments skipped because the study already existed and was merged. */
  skippedAttachmentCount: number;
}

interface UseUploadQueueOptions {
  /** Called with the real saved Case, right before the temporary row is removed. */
  onCompleted: (created: UploadedCase, meta: UploadCompletionMeta) => void;
  onFailed?: (job: UploadJob, message: string) => void;
  /** One callback per failed attachment after the case is saved; defaults to a summary toast. */
  onAttachmentFailed?: (job: UploadJob, file: File, message: string) => void;
}

interface UseUploadQueue {
  jobs: UploadJob[];
  enqueue: (input: UploadCaseWithAttachmentsInput) => void;
  retry: (id: string) => void;
  dismiss: (id: string) => void;
}

let nextTempId = 1;

/**
 * Background upload queue: runs at most MAX_CONCURRENT_UPLOADS requests at once and starts queued ones as
 * slots free up. Lives in the component that calls it (not in the modal) so closing the modal never cancels
 * an upload.
 */
export function useUploadQueue({ onCompleted, onFailed, onAttachmentFailed }: UseUploadQueueOptions): UseUploadQueue {
  const toast = useToast();
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  const started = useRef(new Set<string>());
  const controllers = useRef(new Map<string, AbortController>());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const activeControllers = controllers.current;
    const activeStarted = started.current;
    return () => {
      mounted.current = false;
      for (const controller of activeControllers.values()) controller.abort();
      activeControllers.clear();
      activeStarted.clear();
    };
  }, []);

  // Always call the latest callbacks without re-creating the runner.
  const callbacks = useRef({ onCompleted, onFailed, onAttachmentFailed, toast });
  useEffect(() => {
    callbacks.current = { onCompleted, onFailed, onAttachmentFailed, toast };
  });

  const patch = useCallback((id: string, changes: Partial<UploadJob>) => {
    setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...changes } : j)));
  }, []);

  const run = useCallback(
    async (job: UploadJob) => {
      const controller = new AbortController();
      controllers.current.set(job.id, controller);
      try {
        const { attachmentFiles, ...zipInput } = job.input;
        let created: UploadedCase;
        try {
          created = await uploadCase(
            zipInput,
            (percent) => patch(job.id, percent >= 100 ? { progress: 100, state: "indexing" } : { progress: percent }),
            controller.signal,
          );
        } catch (err) {
          if (axios.isCancel(err)) return;
          const message = getErrorMessage(err);
          patch(job.id, { state: "error", error: message });
          callbacks.current.onFailed?.(job, message);
          return;
        }

        // The case is already saved. Do not upload attachments onto a deduplicated/merged study from another patient,
        // and keep attachment errors separate from retryable ZIP failures.
        const isDuplicate = Boolean(created.deduplicated || created.merged);
        const skippedAttachmentCount = isDuplicate ? (attachmentFiles?.length ?? 0) : 0;
        const failures: string[] = [];
        let added = 0;
        try {
          if (!isDuplicate && attachmentFiles?.length) {
            patch(job.id, { state: "attaching" });
            for (const file of attachmentFiles) {
              if (controller.signal.aborted) break;
              try {
                const items = await uploadAttachments(created.id, [file], { signal: controller.signal, silent: true });
                added += items.length;
              } catch (err) {
                if (axios.isCancel(err)) break;
                const message = getErrorMessage(err);
                const report = callbacks.current.onAttachmentFailed;
                if (report) {
                  try {
                    report(job, file, message);
                    continue;
                  } catch {
                    // Keep sending the remaining files even if the caller's notification fails.
                  }
                }
                failures.push(`${file.name}: ${message}`);
              }
            }
          }
        } finally {
          if (mounted.current) {
            // Add the real case first, then drop the temporary row, in the same render.
            try {
              const completed = added > 0
                ? { ...created, attachmentCount: (created.attachmentCount ?? 0) + added }
                : created;
              callbacks.current.onCompleted(completed, { skippedAttachmentCount });
            } finally {
              setJobs((prev) => prev.filter((j) => j.id !== job.id));
              started.current.delete(job.id);
              if (failures.length) {
                callbacks.current.toast.error(
                  `${created.patientName}: study saved. Some files were not attached; add them in Study details. ${failures.join(" • ")}`,
                );
              }
            }
          }
        }
      } finally {
        controllers.current.delete(job.id);
      }
    },
    [patch],
  );

  // Start queued jobs whenever a slot is free.
  useEffect(() => {
    const active = jobs.filter((j) => j.state === "uploading" || j.state === "indexing" || j.state === "attaching").length;
    let slots = MAX_CONCURRENT_UPLOADS - active;
    if (slots <= 0) return;

    const toStart: UploadJob[] = [];
    for (const job of jobs) {
      if (slots <= 0) break;
      if (job.state === "queued" && !started.current.has(job.id)) {
        started.current.add(job.id);
        toStart.push(job);
        slots--;
      }
    }
    if (toStart.length === 0) return;

    setJobs((prev) =>
      prev.map((j) => (toStart.some((s) => s.id === j.id) ? { ...j, state: "uploading", progress: null } : j)),
    );
    for (const job of toStart) void run(job);
  }, [jobs, run]);

  const enqueue = useCallback((input: UploadCaseWithAttachmentsInput) => {
    const id = `tmp-${nextTempId++}`;
    setJobs((prev) => [
      {
        id,
        status: "UPLOADING",
        state: "queued",
        progress: null,
        error: null,
        input,
        createdAt: new Date().toISOString(),
      },
      ...prev,
    ]);
  }, []);

  const retry = useCallback((id: string) => {
    setJobs((prev) => {
      if (!prev.some((job) => job.id === id && job.state === "error")) return prev;
      started.current.delete(id);
      return prev.map((j) => (
        j.id === id && j.state === "error" ? { ...j, state: "queued", progress: null, error: null } : j
      ));
    });
  }, []);

  const dismiss = useCallback((id: string) => {
    controllers.current.get(id)?.abort();
    started.current.delete(id);
    setJobs((prev) => prev.filter((j) => j.id !== id));
  }, []);

  // Warn before closing the tab while something is still being sent.
  const busy = jobs.some((j) => j.state !== "error");
  useEffect(() => {
    if (!busy) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [busy]);

  return { jobs, enqueue, retry, dismiss };
}
