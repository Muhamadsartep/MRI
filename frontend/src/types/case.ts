export const MODALITIES = ["MRI", "CT", "XRAY"] as const;
export const URGENCIES = ["ROUTINE", "STAT"] as const;
export const STATUSES = ["PENDING", "REPORTED", "PRINTED"] as const;

export type Modality = (typeof MODALITIES)[number];
export type Urgency = (typeof URGENCIES)[number];
export type CaseStatus = (typeof STATUSES)[number];
export type PaymentStatus = "PAID" | "UNPAID" | "PARTIAL";
export type CaseSource = "DICOM_PUSH" | "ZIP_UPLOAD";

export interface ExamCatalogItem {
  id: string;
  name: string;
  modality: Modality;
  /** IQD */
  defaultPrice: number;
  active: boolean;
  createdAt: string;
}

/** A note appended by a doctor after the report was signed and locked. */
export interface CaseAddendum {
  id: string;
  caseId: string;
  text: string;
  doctorId: string | null;
  doctorName: string;
  createdAt: string;
}

/** The radiologist who signed a report, as shown on the A4 print and the public QR page. */
export interface CaseSigner {
  id: string;
  fullName: string;
  medicalTitle: string | null;
  /** Unauthenticated image URL (cache-busted); null when no signature / stamp was uploaded. */
  signatureUrl: string | null;
}

export interface CaseRecord {
  id: string;
  patientName: string;
  patientAge: number | null;
  patientGender: string | null;
  modality: Modality;
  bodyPart: string;
  urgency: Urgency;
  status: CaseStatus;
  orthancStudyId: string | null;
  studyInstanceUid: string | null;
  clinicalNotes: string | null;
  reportText: string | null;
  doctorName: string | null;
  referringDoctor: string | null;
  price: number;
  discount: number;
  finalPrice: number;
  paymentStatus: PaymentStatus;
  /** Amount collected so far (IQD): finalPrice when PAID, 0 when UNPAID, in between when PARTIAL. */
  paidAmount: number;
  /** "DICOM_PUSH" = arrived automatically from the scanner via Orthanc; "ZIP_UPLOAD" = uploaded by staff. */
  source: CaseSource;
  studyDescription: string | null;
  seriesCount: number | null;
  instanceCount: number | null;
  patientCode: string | null;
  patientPhone: string | null;
  examCatalogId: string | null;
  /** Assigned radiologist (User id); null = unassigned pool. */
  assignedDoctorId: string | null;
  createdAt: string;
  reportedAt: string | null;
  /** Set once the report is printed/released; the text can no longer be edited. */
  lockedAt: string | null;
  /** Key of the public QR verification page (/report/:token). */
  reportToken: string | null;
  /** Oldest first. Present on full case lists / details, not on summaries. */
  addendums?: CaseAddendum[];
  /** Number of supporting files (internal worklist/details only). */
  attachmentCount?: number;
  /** Who signed the report (null while pending, or for old reports whose signer can't be identified). */
  signer?: CaseSigner | null;
  ohifUrl: string | null;
}

export type CaseSummary = Pick<CaseRecord,
  "id" | "patientName" | "patientAge" | "patientGender" | "modality" | "bodyPart" | "urgency" | "status" |
  "referringDoctor" | "patientCode" | "patientPhone" | "source" |
  "studyDescription" | "seriesCount" | "instanceCount" | "examCatalogId" |
  "price" | "discount" | "finalPrice" | "paymentStatus" | "paidAmount" |
  "createdAt" | "lockedAt" | "reportToken" | "assignedDoctorId" | "attachmentCount"
>;

export interface ReportTemplate {
  id: string;
  title: string;
  modality: Modality;
  content: string;
}
