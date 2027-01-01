export enum FLAGS {
  COPILOT = "copilot",
  SUMMARIZER = "summarizer",
}

export interface HistoryData {
  data: string;
  tag: string;
}

export interface SavedNote {
  id: string;
  userId: string;
  content: string;
  tag: string;
  createdAt: string;
}

export interface PaginationInfo {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface NotesResponse {
  notes: SavedNote[];
  pagination: PaginationInfo;
}

export const SUPPORTING_DOC_CATEGORIES = [
  "STAR Stories",
  "Company Brief",
  "Playbook",
  "Project Notes",
  "Other",
] as const;

export type SupportingDocCategory = (typeof SUPPORTING_DOC_CATEGORIES)[number];

export interface SupportingDocument {
  id: string;
  title: string;
  fileName: string;
  category: SupportingDocCategory;
  content: string;
  enabled: boolean;
}

export const MAX_SUPPORTING_DOCS = 5;
export const MAX_SUPPORTING_DOC_CHARS = 4000;
export const MAX_SUPPORTING_DOCS_TOTAL_CHARS = 16000;
export const MAX_SUPPORTING_DOC_TITLE_CHARS = 120;

export interface UserInterviewContext {
  interviewNotes: string | null;
  resumeText: string | null;
  resumeFileName: string | null;
  jobDescription: string | null;
  supportingDocs?: SupportingDocument[];
  updatedAt: string | Date | null;
}

export interface InterviewProfile extends UserInterviewContext {
  id: string;
  name: string;
  company: string | null;
  stage: string | null;
  supportingDocs?: SupportingDocument[];
  isActive: boolean;
  createdAt: string | Date;
}

export const MAX_INTERVIEW_PROFILES = 20;

export const INTERVIEW_STAGE_OPTIONS = [
  "Recruiter Screen",
  "Hiring Manager",
  "Technical",
  "System Design",
  "Behavioral",
  "Final Round",
] as const;

export interface TranscriptionWord {
  word: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
  confidence?: number;
  speaker?: number;
}

export type AudioChannel = "system" | "mic";
export type SpeakerRole = "interviewer" | "candidate";

export interface TranscriptionSegment {
  id: string;
  text: string;
  words: TranscriptionWord[];
  startTime: number;
  endTime: number;
  confidence?: number;
  speaker?: number;
  audioChannel?: AudioChannel;
  speakerRole?: SpeakerRole;
  isFinal: boolean;
  timestamp: string;
}

type AnnouncementKind = "banner" | "popup" | "toast";
export type AnnouncementSeverity =
  | "info"
  | "success"
  | "warning"
  | "error"
  | "announcement";

export interface AppAnnouncement {
  id: string;
  kind: AnnouncementKind;
  severity: AnnouncementSeverity;
  title: string | null;
  body: string;
  ctaLabel: string | null;
  ctaUrl: string | null;
  audience: "all" | "users";
  status: "active" | "paused" | "archived";
  dismissable: boolean;
  belowAppVersion?: string | null;
  targetPlatform?: string | null;
  startsAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ActiveAnnouncementsResponse {
  announcements: AppAnnouncement[];
}
