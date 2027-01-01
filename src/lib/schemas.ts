import { z } from "zod";

export const UPLOAD_LIMITS = {
  syllabusMaxFileBytes: 4 * 1024 * 1024, // 4 MB
  syllabusMaxPages: 15,
  maxPapers: 5,
  maxTotalPaperPages: 20,
  paperMaxFileBytes: 10 * 1024 * 1024, // 10 MB original file in browser before compression
  apiMaxImageBytes: 1.5 * 1024 * 1024, // 1.5 MB per single API request (well under Amplify 6 MB cap)
  maxImageDimensionPx: 1600,
  allowedMimeTypes: ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const,
} as const;

export const ExamModeSchema = z.enum(["mid-term", "term-end"]);
export type ExamMode = z.infer<typeof ExamModeSchema>;

export const PaperTypeSchema = z.enum(["mid-term", "term-end"]);
export type PaperType = z.infer<typeof PaperTypeSchema>;

export const TokenUsageSchema = z.object({
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

export const SyllabusTopicSchema = z.object({
  name: z.string().min(1).max(200),
  unclear: z.boolean().default(false),
  unclearReason: z.string().max(300).nullable().default(null),
});
export type SyllabusTopic = z.infer<typeof SyllabusTopicSchema>;

export const SyllabusUnitSchema = z.object({
  unitNumber: z.number().int().min(1).max(30),
  title: z.string().min(1).max(200),
  topics: z.array(SyllabusTopicSchema).max(60),
});
export type SyllabusUnit = z.infer<typeof SyllabusUnitSchema>;

export const SyllabusSchema = z.object({
  subjectTitle: z.string().max(200).nullable().default(null),
  courseCode: z.string().max(40).nullable().optional().default(null),
  units: z.array(SyllabusUnitSchema).max(30),
  unclearItems: z.array(z.string().max(300)).max(50).default([]),
});
export type Syllabus = z.infer<typeof SyllabusSchema>;

export const ModelSyllabusOutputSchema = z.object({
  subjectTitle: z.string().max(200).nullable().optional(),
  courseCode: z.string().max(40).nullable().optional(),
  units: z
    .array(
      z.object({
        unitNumber: z.number().int().min(1).max(30),
        title: z.string().min(1).max(200),
        topics: z
          .array(
            z.object({
              name: z.string().min(1).max(200),
              unclear: z.boolean().optional(),
              unclearReason: z.string().max(300).nullable().optional(),
            }),
          )
          .max(60),
      }),
    )
    .max(30),
  unclearItems: z.array(z.string().max(300)).max(50).optional(),
});

export const QuestionTableSchema = z.object({
  beforeText: z.string().max(1500).nullable().optional().default(null),
  headers: z.array(z.string().max(160)).min(1).max(10),
  rows: z.array(z.array(z.string().max(240))).max(25),
  afterText: z.string().max(1500).nullable().optional().default(null),
});
export type QuestionTable = z.infer<typeof QuestionTableSchema>;

export const ModelQuestionOutputSchema = z.object({
  questionNumber: z.string().max(40).nullable().optional(),
  text: z.string().min(1).max(2000),
  marks: z.number().min(0).max(200).nullable().optional(),
  eitherOrGroup: z.string().max(40).nullable().optional(),
  eitherOrBranch: z.string().max(20).nullable().optional(),
  unit: z.number().int().min(1).max(30).nullable().optional(),
  topic: z.string().max(200).nullable().optional(),
  status: z.enum(["clear", "unclear"]),
  unclearReasons: z.array(z.string().max(300)).max(10).optional(),
  tables: z.array(QuestionTableSchema).max(3).optional(),
});

export const ModelPaperPageOutputSchema = z.object({
  questions: z.array(ModelQuestionOutputSchema).max(40),
  pageWarnings: z.array(z.string().max(300)).max(20).optional(),
  detectedExamType: z.enum(["mid-term", "term-end"]).nullable().optional(),
  detectedExamHeader: z.string().max(120).nullable().optional(),
  detectedCourseCode: z.string().max(40).nullable().optional(),
  detectedSubjectName: z.string().max(150).nullable().optional(),
  trailingOrPending: z.boolean().optional(),
  startsWithOr: z.boolean().optional(),
});

export const TagQuestionsRequestSchema = z.object({
  syllabus: SyllabusSchema,
  questions: z
    .array(
      z.object({
        id: z.string().min(1).max(120),
        text: z.string().min(1).max(2000),
      }),
    )
    .min(1)
    .max(25),
});

export interface QuestionRecord {
  id: string;
  paperId: string;
  paperLabel: string;
  paperType: PaperType;
  pageNumber: number;
  questionNumber: string | null;
  text: string;
  marks: number | null;
  eitherOrGroup: string | null;
  eitherOrBranch?: string | null;
  unit: number | null;
  topic: string | null;
  status: "clear" | "unclear";
  unclearReasons: string[];
  extractedWithoutSyllabus?: boolean;
  tables?: QuestionTable[];
}

export interface PaperPageItem {
  pageNumber: number;
  dataUrl: string;
  rotation: number; // 0, 90, 180, 270
  fileName: string;
  extracted: boolean;
  skipped?: boolean;
  error: string | null;
}

export interface PaperItem {
  id: string;
  label: string;
  paperType: PaperType;
  pages: PaperPageItem[];
  detectedPaperType?: PaperType | null;
  detectedHeaderText?: string | null;
  headerMismatchDismissed?: boolean;
  detectedCourseCode?: string | null;
  detectedSubjectName?: string | null;
  subjectMismatchChoice?: "keep" | null;
}

export function topicKey(unit: number | null, topic: string | null): string {
  const u = unit === null ? "unassigned" : String(unit);
  const t = (topic ?? "").trim().toLowerCase() || "unassigned";
  return `${u}::${t}`;
}
