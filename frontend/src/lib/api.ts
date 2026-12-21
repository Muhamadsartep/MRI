import axios, { isAxiosError, type AxiosRequestConfig } from "axios";
import type {
  CaseRecord,
  CaseSummary,
  CaseSigner,
  ExamCatalogItem,
  Modality,
  PaymentStatus,
  ReportTemplate,
  Urgency,
} from "../types/case";
import type { AuthUser, Role } from "../types/role";
import { clinicDay, type DateFilter } from "./dateFilter";
import { requestLoading } from "./loading";

declare module "axios" {
  interface AxiosRequestConfig {
    /** Client-only: skip the global progress indicator. Never serialized as a header. */
    silent?: boolean;
  }
}

export type RequestOptions = Pick<AxiosRequestConfig, "silent" | "signal">;

export const api = axios.create({
  // Same-origin by default: the backend serves this app (and proxies the viewer) on one port. In dev,
  // Vite proxies /api, /health and the viewer paths to the backend. Set VITE_API_URL only for a split deployment.
  baseURL: import.meta.env.VITE_API_URL ?? "",
  timeout: 10_000,
  withCredentials: true, // the session lives in an httpOnly cookie
});

// Wrap the adapter instead of pairing request/response interceptors: an abort, timeout or transport
// error with no response/config still releases its own slot. Requests cancelled before dispatch never start.
api.interceptors.request.use((config) => {
  if (config.silent) return config;
  const adapter = config.adapter ?? axios.defaults.adapter;
  config.adapter = async (request) => {
    const done = requestLoading.begin();
    try {
      return await axios.getAdapter(adapter, request)(request);
    } finally {
      done();
    }
  };
  return config;
}, undefined, { synchronous: true });

let unauthorizedHandler: (() => void) | null = null;

/** Registers what happens when the API says the session is gone (the auth context clears the user). */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

api.interceptors.response.use(
  (res) => res,
  (err: unknown) => {
    // Auth endpoints report their own 401s (wrong password, no session yet) to their callers.
    if (isAxiosError(err) && err.response?.status === 401 && !err.config?.url?.startsWith("/api/auth/")) {
      unauthorizedHandler?.();
    }
    return Promise.reject(err);
  },
);

export async function loginRequest(username: string, password: string): Promise<AuthUser> {
  const res = await api.post<{ user: AuthUser }>("/api/auth/login", { username, password });
  return res.data.user;
}

export async function logoutRequest(): Promise<void> {
  await api.post("/api/auth/logout");
}

/** The signed-in user, or null when there is no valid session. */
export async function fetchMe(options?: RequestOptions): Promise<AuthUser | null> {
  try {
    const res = await api.get<{ user: AuthUser }>("/api/auth/me", options);
    return res.data.user;
  } catch (err) {
    if (isAxiosError(err) && err.response?.status === 401) return null;
    throw err;
  }
}

export type ServiceStatus =
  | { ok: true; details?: Record<string, unknown> }
  | { ok: false; error: string };

export interface HealthResponse {
  status: "ok" | "degraded";
  timestamp: string;
  services: {
    api: ServiceStatus;
    database: ServiceStatus;
    orthanc: ServiceStatus;
  };
}

/** Returns the health payload; a 503 "degraded" response is still a valid payload. */
export async function fetchHealth(options?: RequestOptions): Promise<HealthResponse> {
  const res = await api.get<HealthResponse>("/health", {
    ...options,
    validateStatus: (status) => status === 200 || status === 503,
  });
  return res.data;
}

/** Extracts the most useful human-readable message from a failed request. */
export function getErrorMessage(err: unknown): string {
  if (isAxiosError(err)) {
    if (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT") return "The request timed out. Try again.";
    if (!err.response) return "Cannot reach the server. Is the backend running?";
    const data: unknown = err.response.data;
    if (data && typeof data === "object" && "error" in data && typeof data.error === "string") {
      const details =
        "details" in data && Array.isArray(data.details)
          ? (data.details as unknown[])
              .map((d) =>
                d && typeof d === "object" && "message" in d && typeof d.message === "string" ? d.message : null,
              )
              .filter((m): m is string => m !== null)
          : [];
      return details.length > 0 ? `${data.error}: ${details.join("; ")}` : data.error;
    }
    return `Request failed (HTTP ${err.response.status})`;
  }
  return err instanceof Error ? err.message : "Unexpected error";
}

export type CaseSortBy = "receivedAt" | "createdAt" | "patientName" | "priority" | "reportStatus" | "billingStatus";
export type CaseSortDir = "asc" | "desc";

export interface CaseListQuery {
  status?: CaseRecord["status"][];
  /** Date window. "all" fetches every date; the default is today (the server also defaults to today). */
  dateFilter?: DateFilter;
  /** Doctors only: "mine" = assigned to me, "all" = mine plus the unassigned pool. */
  scope?: "mine" | "all";
  page?: number;
  pageSize?: number;
  /** Skip fetching case rows when only KPI counts are needed. */
  countsOnly?: boolean;
  search?: string;
  sortBy?: CaseSortBy;
  sortDir?: CaseSortDir;
}

export interface CaseListPage {
  items: CaseSummary[];
  /** Cases matching the filters, across all pages. */
  total: number;
  /** Per-status counts for the date window, search and scope (ignores the status filter). */
  statusCounts: Record<CaseRecord["status"], number>;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** The API resolves Today at request time in Baghdad; explicit range starts use the same calendar. */
function dateParams(filter: DateFilter): Record<string, string | undefined> {
  switch (filter.kind) {
    case "all":
    case "today":
    case "yesterday":
      return { datePreset: filter.kind };
    case "day":
      return { from: filter.day, to: filter.day };
    case "week":
      return { datePreset: "7days" };
    case "month":
      return { from: `${clinicDay().slice(0, 7)}-01` };
    case "range":
      return { from: filter.from, to: filter.to };
  }
}

export async function listCases(query: CaseListQuery = {}, options?: RequestOptions): Promise<CaseListPage> {
  const params = {
    ...dateParams(query.dateFilter ?? { kind: "today" }),
    status: query.status?.length ? query.status.join(",") : undefined,
    scope: query.scope,
    page: query.page,
    pageSize: query.pageSize,
    view: query.countsOnly ? "counts" : "summary",
    search: query.search || undefined,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
  };
  const res = await api.get<CaseListPage>("/api/cases", { ...options, params });
  return res.data;
}

export async function fetchCase(id: string, options?: RequestOptions): Promise<CaseRecord> {
  const res = await api.get<CaseRecord>(`/api/cases/${encodeURIComponent(id)}`, options);
  return res.data;
}

export interface DoctorOption {
  id: string;
  fullName: string;
}

/** Active radiologists, for the "Assigned Radiologist" dropdowns. */
export async function listDoctors(options?: RequestOptions): Promise<DoctorOption[]> {
  const res = await api.get<DoctorOption[]>("/api/doctors", options);
  return res.data;
}

export async function deleteCase(id: string): Promise<void> {
  await api.delete(`/api/cases/${encodeURIComponent(id)}`);
}

export async function listTemplates(options?: RequestOptions): Promise<ReportTemplate[]> {
  const res = await api.get<ReportTemplate[]>("/api/report-templates", options);
  return res.data;
}

export interface TemplateInput {
  title: string;
  modality: Modality;
  content: string;
}

export async function createTemplate(input: TemplateInput): Promise<ReportTemplate> {
  const res = await api.post<ReportTemplate>("/api/report-templates", input);
  return res.data;
}

export async function updateTemplate(id: string, input: TemplateInput): Promise<ReportTemplate> {
  const res = await api.put<ReportTemplate>(`/api/report-templates/${id}`, input);
  return res.data;
}

export async function deleteTemplate(id: string): Promise<void> {
  await api.delete(`/api/report-templates/${id}`);
}

export interface UploadCaseInput {
  file: File;
  patientName: string;
  patientAge?: number;
  patientGender?: string;
  modality: Modality;
  bodyPart: string;
  urgency: Urgency;
  clinicalNotes?: string;
  referringDoctor?: string;
  patientCode?: string;
  patientPhone?: string;
  /** ExamCatalog entry; its default price is used unless `price` is given. */
  examCatalogId?: string;
  /** Manual price override (IQD). */
  price?: number;
  /** Absolute discount (IQD). */
  discount?: number;
  paymentStatus?: PaymentStatus;
  /** Amount collected so far; only used when paymentStatus is PARTIAL. */
  paidAmount?: number;
  /** Assigned radiologist (User id); omit for the unassigned pool. */
  assignedDoctorId?: string;
}

/** `deduplicated`/`merged` is true when the study already existed and was merged into that case. */
export interface ExistingCaseSummary {
  id: string;
  patientName: string;
  accessionNumber: string;
  status: string;
  createdAt: string;
}

export type UploadedCase = CaseRecord & {
  deduplicated?: boolean;
  merged?: boolean;
  existingCase?: ExistingCaseSummary;
};

export async function uploadCase(
  input: UploadCaseInput,
  onProgress: (percent: number) => void,
  signal?: AbortSignal,
): Promise<UploadedCase> {
  const form = new FormData();
  form.append("patientName", input.patientName);
  if (input.patientAge !== undefined) form.append("patientAge", String(input.patientAge));
  if (input.patientGender) form.append("patientGender", input.patientGender);
  form.append("modality", input.modality);
  form.append("bodyPart", input.bodyPart);
  form.append("urgency", input.urgency);
  if (input.clinicalNotes) form.append("clinicalNotes", input.clinicalNotes);
  if (input.referringDoctor) form.append("referringDoctor", input.referringDoctor);
  if (input.patientCode) form.append("patientCode", input.patientCode);
  if (input.patientPhone) form.append("patientPhone", input.patientPhone);
  if (input.examCatalogId) form.append("examCatalogId", input.examCatalogId);
  if (input.assignedDoctorId) form.append("assignedDoctorId", input.assignedDoctorId);
  if (input.price !== undefined) form.append("price", String(input.price));
  if (input.discount !== undefined) form.append("discount", String(input.discount));
  if (input.paymentStatus) form.append("paymentStatus", input.paymentStatus);
  if (input.paymentStatus === "PARTIAL" && input.paidAmount !== undefined) {
    form.append("paidAmount", String(input.paidAmount));
  }
  form.append("file", input.file);

  const res = await api.post<UploadedCase>("/api/cases/upload", form, {
    silent: true, // The background queue already shows real upload-byte progress.
    timeout: 0, // large DICOM archives: no client-side timeout
    signal,
    onUploadProgress: (e) => {
      if (e.total) onProgress(Math.min(100, Math.floor((e.loaded / e.total) * 100)));
    },
  });
  return res.data;
}

export async function signReport(id: string, reportText: string, doctorName: string): Promise<CaseRecord> {
  const res = await api.patch<CaseRecord>(`/api/cases/${id}/report`, { reportText, doctorName });
  return res.data;
}

/** Adds a post-sign-off note to a signed report; resolves to the updated case (with all addenda). */
export async function addAddendum(id: string, text: string): Promise<CaseRecord> {
  const res = await api.post<CaseRecord>(`/api/cases/${encodeURIComponent(id)}/addendums`, { text });
  return res.data;
}

// -- Public report (QR verification, no sign-in) ----------------------------------------------------

export interface PublicReport {
  branding: {
    clinicName: string;
    subtitle: string;
    address: string;
    phone: string;
    logoDataUrl: string | null;
    /** Hospital letterhead: "image" = uploaded header/footer images instead of the built-in header. */
    letterheadMode: "default" | "image";
    headerHeightMm: number;
    footerHeightMm: number;
    /** Public, cache-busted image URLs (`/api/public/branding/header?v=…`), or null when none is uploaded. */
    headerImageUrl: string | null;
    footerImageUrl: string | null;
  };
  patientName: string;
  patientAge: number | null;
  patientSex: string | null;
  patientCode: string | null;
  /** Accession number as printed on the A4 report. */
  accession: string;
  referringDoctor: string | null;
  clinicalHistory: string | null;
  modality: Modality;
  bodyPart: string;
  studyDescription: string | null;
  reportText: string;
  addendums: { text: string; doctorName: string; createdAt: string }[];
  /** Display name stored at signing time (fallback when `signer` is missing). */
  signedBy: string | null;
  /** Signing radiologist with medical title and signature / stamp image; null for reports signed before this existed. */
  /** No user id on the public page: the signature image is addressed by the report token. */
  signer: Omit<CaseSigner, "id"> | null;
  lockedAt: string;
  createdAt: string;
}

export async function fetchPublicReport(token: string, options?: RequestOptions): Promise<PublicReport> {
  const res = await api.get<PublicReport>(`/api/public/reports/${encodeURIComponent(token)}`, options);
  return res.data;
}

// -- Accounting summary -----------------------------------------------------------------------------

/** A payment status, or OUTSTANDING = still owes money (unpaid + partial). */
export type PaymentFilter = PaymentStatus | "OUTSTANDING" | "";

export interface SummaryQuery {
  from?: string;
  to?: string;
  modality?: Modality | "";
  referringDoctor?: string;
  paymentStatus?: PaymentFilter;
}

export interface SummaryCase {
  id: string;
  patientName: string;
  patientCode: string | null;
  modality: Modality;
  bodyPart: string;
  studyDescription: string | null;
  referringDoctor: string | null;
  status: CaseRecord["status"];
  source: CaseRecord["source"];
  price: number;
  discount: number;
  finalPrice: number;
  paymentStatus: PaymentStatus;
  /** Money collected for this case, and what is still owed. */
  paidAmount: number;
  remainingBalance: number;
  createdAt: string;
}

export interface AccountingSummary {
  range: { from: string | null; to: string | null; scope: "today" | "custom" };
  /** True when more than the maximum number of cases matched and the list was cut. */
  truncated: boolean;
  summary: {
    totalCases: number;
    grossAmount: number;
    totalDiscount: number;
    netRevenue: number;
    /** Exact money collected, including the paid part of partially paid cases. */
    paidAmount: number;
    /** netRevenue - paidAmount. */
    remainingBalance: number;
  };
  byModality: {
    modality: Modality;
    cases: number;
    grossAmount: number;
    totalDiscount: number;
    netRevenue: number;
    paidAmount: number;
    remainingBalance: number;
  }[];
  byReferringDoctor: {
    referringDoctor: string;
    cases: number;
    grossAmount: number;
    totalDiscount: number;
    netRevenue: number;
    netCollected: number;
    remainingBalance: number;
  }[];
  cases: SummaryCase[];
}

export async function fetchAccountingSummary(query: SummaryQuery = {}, options?: RequestOptions): Promise<AccountingSummary> {
  const params = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined && v !== ""));
  const res = await api.get<AccountingSummary>("/api/accounting/summary", { ...options, params });
  return res.data;
}

// -- Admin: system health & backup --------------------------------------------------------------------

type Probe<T> = ({ ok: true; latencyMs: number } & T) | { ok: false; error: string };

export interface SystemStats {
  defaultCredentialsActive: boolean | null;
  generatedAt: string;
  database: Probe<{ version: string; sizeBytes: number | null }>;
  orthanc: Probe<{
    version: string | null;
    studies: number;
    series: number;
    instances: number;
    reportedDiskBytes: number | null;
  }>;
  storage: {
    path: string;
    exists: boolean;
    bytes: number | null;
    files: number;
    /** The scan ran out of time, so `bytes` is a lower bound. */
    partial: boolean;
    effectiveBytes: number | null;
  };
  disk: { path: string; freeBytes: number; totalBytes: number } | null;
  app: {
    startedAt: string;
    uptimeSeconds: number;
    node: string;
    platform: string;
    memoryRssBytes: number;
    environment: "production" | "development";
  };
}

export async function fetchSystemStats(options?: RequestOptions): Promise<SystemStats> {
  const res = await api.get<SystemStats>("/api/admin/system-stats", options);
  return res.data;
}

/** Plain link: the browser streams the JSON snapshot straight to disk (the session cookie authorises it). */
export function backupDownloadUrl(): string {
  return `${api.defaults.baseURL ?? ""}/api/admin/backup`;
}

/** Plain link: streams a verified DB (pg_dump -Fc) + DATA_DIR (.tar.gz) archive with manifest.json. */
export function backupArchiveDownloadUrl(): string {
  return `${api.defaults.baseURL ?? ""}/api/admin/backup/archive`;
}

export function snapshotDownloadUrl(snapshotId: string): string {
  return `${api.defaults.baseURL ?? ""}/api/admin/nas-backup/snapshots/${encodeURIComponent(snapshotId)}/download`;
}

// -- Admin: automated NAS & snapshot backup -----------------------------------------------------------

export interface NasBackupStep {
  name: string;
  ok: boolean;
  detail: string;
}

export interface NasBackupLast {
  lastRunAt: string | null;
  finishedAt: string | null;
  lastSuccessAt: string | null;
  status: "SUCCESS" | "FAILED" | null;
  durationMs: number | null;
  dbBackupSizeBytes: number | null;
  totalBackupSizeBytes: number | null;
  snapshotId: string | null;
  digestSha256: string | null;
  orthancIncluded: boolean;
  targetDir: string | null;
  triggeredBy: string | null;
  error: string | null;
  steps: NasBackupStep[];
}

export interface NasBackupStatus {
  configured: boolean;
  targetMode: "nas" | "local" | null;
  targetDir: string | null;
  cron: string;
  scheduleActive: boolean;
  nextRunAt: string | null;
  retentionCount: number;
  retentionDays: number;
  orthancMode: "auto" | "always" | "off";
  mirrorDelete: boolean;
  running: boolean;
  runningSince: string | null;
  runningTriggeredBy: string | null;
  target?: {
    state: "disabled" | "checking" | "ready" | "unmounted" | "unreachable";
    mounted: boolean | null;
    reachable: boolean | null;
    checkedAt: string | null;
    error: string | null;
  };
  last: NasBackupLast | null;
}

export interface BackupSnapshotSummary {
  id: string;
  createdAt: string;
  triggeredBy: string;
  totalFiles: number;
  totalSizeBytes: number;
  dbSizeBytes: number;
  dataSizeBytes: number;
  digestSha256: string;
  orthancIncluded: boolean;
  orthancStorageSynced: boolean;
}

export interface BackupHistoryResponse {
  configured: boolean;
  targetMode: "nas" | "local" | null;
  targetDir: string | null;
  retentionCount: number;
  snapshots: BackupSnapshotSummary[];
  runs: NasBackupLast[];
  snapshotScanError: string | null;
}

export async function fetchNasBackupStatus(options?: RequestOptions): Promise<NasBackupStatus> {
  const res = await api.get<NasBackupStatus>("/api/admin/nas-backup/status", options);
  return res.data;
}

export async function fetchBackupHistory(options?: RequestOptions): Promise<BackupHistoryResponse> {
  const res = await api.get<BackupHistoryResponse>("/api/admin/nas-backup/history", options);
  return res.data;
}

/** Starts a backup in the background (202). Rejects with 409 when one is already running. */
export async function runNasBackupNow(): Promise<NasBackupStatus> {
  const res = await api.post<NasBackupStatus>("/api/admin/nas-backup/run");
  return res.data;
}

export interface AccountingRow {
  doctorName: string;
  mriCount: number;
  ctCount: number;
  xrayCount: number;
  totalCases: number;
  totalAmount: number;
}

export async function fetchAccounting(options?: RequestOptions): Promise<AccountingRow[]> {
  const res = await api.get<AccountingRow[]>("/api/accounting", options);
  return res.data;
}

/** URL of the raw DICOM study (ZIP) download; a plain link so the browser streams it to disk. */
export function studyDownloadUrl(caseId: string): string {
  return `${api.defaults.baseURL ?? ""}/api/cases/${encodeURIComponent(caseId)}/download`;
}

/** Billing / identity corrections staff may make on any case (null clears a text field). */
export interface UpdateCaseInput {
  paymentStatus?: PaymentStatus;
  /** Amount collected so far; only used when the (new) payment status is PARTIAL. */
  paidAmount?: number;
  discount?: number;
  price?: number;
  referringDoctor?: string | null;
  patientCode?: string | null;
  patientPhone?: string | null;
  examCatalogId?: string | null;
  /** null = back to the unassigned pool. */
  assignedDoctorId?: string | null;
}

export async function updateCase(id: string, input: UpdateCaseInput): Promise<CaseRecord> {
  const res = await api.patch<CaseRecord>(`/api/cases/${encodeURIComponent(id)}`, input);
  return res.data;
}

/** Other studies of the same patient (matched on patient code, or name + phone), newest first. */
export async function listPriors(id: string, options?: RequestOptions): Promise<CaseRecord[]> {
  const res = await api.get<CaseRecord[]>(`/api/cases/${encodeURIComponent(id)}/priors`, options);
  return res.data;
}

// -- Exam catalog ---------------------------------------------------------------------------------

export interface ExamInput {
  name: string;
  modality: Modality;
  defaultPrice: number;
  active: boolean;
}

/** Active exams (everyone signed in); admins can ask for deactivated ones too. */
export async function listExams(includeInactive = false, options?: RequestOptions): Promise<ExamCatalogItem[]> {
  const res = await api.get<ExamCatalogItem[]>("/api/exam-catalog", {
    ...options,
    params: includeInactive ? { includeInactive: "true" } : undefined,
  });
  return res.data;
}

export async function createExam(input: ExamInput): Promise<ExamCatalogItem> {
  const res = await api.post<ExamCatalogItem>("/api/exam-catalog", input);
  return res.data;
}

export async function updateExam(id: string, input: Partial<ExamInput>): Promise<ExamCatalogItem> {
  const res = await api.patch<ExamCatalogItem>(`/api/exam-catalog/${encodeURIComponent(id)}`, input);
  return res.data;
}

export async function deleteExam(id: string): Promise<void> {
  await api.delete(`/api/exam-catalog/${encodeURIComponent(id)}`);
}

export async function markPrinted(id: string): Promise<CaseRecord> {
  const res = await api.patch<CaseRecord>(`/api/cases/${id}/print`);
  return res.data;
}

// -- User management (admin) ----------------------------------------------------------------------

export interface ManagedUser {
  id: string;
  username: string;
  fullName: string;
  role: Role;
  active: boolean;
  createdAt: string;
  /** Printed under the signature; set by an administrator. */
  medicalTitle: string | null;
  /** Signature / stamp image URL, or null. */
  signatureUrl: string | null;
}

export interface CreateUserInput {
  username: string;
  fullName: string;
  role: Role;
  password: string;
}

export interface UpdateUserInput {
  fullName?: string;
  role?: Role;
  active?: boolean;
  /** null / empty clears the title. */
  medicalTitle?: string | null;
  /** Admin-initiated password reset. */
  password?: string;
}

/** Largest signature / stamp image the server accepts. */
export const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;

export interface SignatureResult {
  id: string;
  medicalTitle: string | null;
  signatureUrl: string | null;
}

/** Uploads (or replaces) a PNG/JPG signature / stamp. Admins: any radiologist. Radiologists: their own. */
export async function uploadSignature(userId: string, file: File): Promise<SignatureResult> {
  const form = new FormData();
  form.append("file", file);
  const res = await api.post<SignatureResult>(`/api/users/${encodeURIComponent(userId)}/signature`, form, {
    timeout: 30_000,
  });
  return res.data;
}

export async function deleteSignature(userId: string): Promise<SignatureResult> {
  const res = await api.delete<SignatureResult>(`/api/users/${encodeURIComponent(userId)}/signature`);
  return res.data;
}

export async function listUsers(): Promise<ManagedUser[]> {
  const res = await api.get<ManagedUser[]>("/api/users");
  return res.data;
}

export async function createUser(input: CreateUserInput): Promise<ManagedUser> {
  const res = await api.post<ManagedUser>("/api/users", input);
  return res.data;
}

export async function updateUser(id: string, input: UpdateUserInput): Promise<ManagedUser> {
  const res = await api.patch<ManagedUser>(`/api/users/${encodeURIComponent(id)}`, input);
  return res.data;
}

// -- Audit trail (admin) --------------------------------------------------------------------------

export interface AuditEntry {
  id: string;
  userId: string | null;
  userName: string;
  userRole: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  /** JSON-encoded context, or null. */
  details: string | null;
  ipAddress: string | null;
  createdAt: string;
}

export interface AuditPage {
  items: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
  /** Every action available for filtering. */
  actions: string[];
}

export interface AuditQuery {
  page: number;
  pageSize: number;
  action?: string;
  user?: string;
}

export async function listAuditLogs(query: AuditQuery, options?: RequestOptions): Promise<AuditPage> {
  const res = await api.get<AuditPage>("/api/audit-logs", { ...options, params: query });
  return res.data;
}
