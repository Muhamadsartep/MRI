import { api, type RequestOptions, type UploadCaseInput } from "./api";

export const MAX_ATTACHMENTS_PER_CASE = 10;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_ACCEPT = ".png,.jpg,.jpeg,.webp,.pdf,image/png,image/jpeg,image/webp,application/pdf";

const attachmentMimeTypes = ["image/png", "image/jpeg", "image/webp", "application/pdf"] as const;
export type AttachmentMimeType = (typeof attachmentMimeTypes)[number];

export interface CaseAttachment {
  id: string;
  caseId: string;
  originalName: string;
  mimeType: AttachmentMimeType;
  sizeBytes: number;
  uploadedById: string | null;
  createdAt: string;
}

/** Extra files belong to the background queue, not the DICOM ZIP request. */
export type UploadCaseWithAttachmentsInput = UploadCaseInput & { attachmentFiles?: readonly File[] };

function isAttachmentMimeType(type: string): type is AttachmentMimeType {
  return (attachmentMimeTypes as readonly string[]).includes(type);
}

export function attachmentFileError(file: File): string | null {
  if (file.size === 0) return "The file is empty.";
  if (file.size > MAX_ATTACHMENT_BYTES) return "The file exceeds the 10 MiB limit.";
  if (!isAttachmentMimeType(file.type) && !/\.(png|jpe?g|webp|pdf)$/i.test(file.name)) {
    return "Choose a PNG, JPEG, WebP or PDF file.";
  }
  return null; // The server verifies the actual content.
}

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function attachmentsPath(caseId: string) {
  return `/api/cases/${encodeURIComponent(caseId)}/attachments`;
}

export async function listAttachments(caseId: string, signal?: AbortSignal): Promise<CaseAttachment[]> {
  const { data } = await api.get<{ items: CaseAttachment[] }>(attachmentsPath(caseId), { signal });
  return data.items;
}

export async function uploadAttachments(
  caseId: string,
  files: readonly File[],
  options?: RequestOptions,
): Promise<CaseAttachment[]> {
  const form = new FormData();
  for (const file of files) form.append("files", file);
  const { data } = await api.post<{ items: CaseAttachment[] }>(attachmentsPath(caseId), form, {
    ...options,
    timeout: 60_000,
  });
  return data.items;
}

export async function fetchAttachmentFile(attachment: CaseAttachment, signal?: AbortSignal): Promise<Blob> {
  const path = `${attachmentsPath(attachment.caseId)}/${encodeURIComponent(attachment.id)}/file`;
  const { data } = await api.get<Blob>(path, { responseType: "blob", signal, timeout: 60_000 });
  const type = data.type.split(";", 1)[0]?.trim() ?? "";
  if (!isAttachmentMimeType(type) || type !== attachment.mimeType) {
    throw new Error("The server did not return the expected image or PDF.");
  }
  if (type === "application/pdf" && await data.slice(0, 5).text() !== "%PDF-") {
    throw new Error("The file is not a valid PDF.");
  }
  return type === data.type ? data : data.slice(0, data.size, type);
}

export async function deleteAttachment(caseId: string, attachmentId: string): Promise<void> {
  await api.delete(`${attachmentsPath(caseId)}/${encodeURIComponent(attachmentId)}`);
}
