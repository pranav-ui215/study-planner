import {
  BedrockRuntimeClient,
  ConverseCommand,
  type Tool,
} from "@aws-sdk/client-bedrock-runtime";
import {
  MAX_COURSE_CODE_LENGTH,
  MAX_EITHER_OR_BRANCH_LENGTH,
  MAX_EITHER_OR_LENGTH,
  MAX_EXAM_HEADER_LENGTH,
  MAX_QUESTION_NUMBER_LENGTH,
  MAX_QUESTION_TEXT_LENGTH,
  MAX_REASON_LENGTH,
  MAX_SUBJECT_TITLE_LENGTH,
  MAX_TABLES_PER_QUESTION,
  MAX_TABLE_CELL_LENGTH,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
  MAX_TOPIC_LENGTH,
  MAX_UNIT_TITLE_LENGTH,
  ModelOutputParseError,
  normalizePaperPageOutput,
  normalizeQuestionTagsOutput,
  normalizeSyllabusOutput,
} from "./model-normalize";
import type { Syllabus, TokenUsage } from "./schemas";
import type { ImageFormat } from "./security";

let _client: BedrockRuntimeClient | undefined;

function getBedrockRegion(): string {
  return process.env.BEDROCK_REGION || process.env.AWS_REGION || "ap-south-1";
}

export function getConfiguredModelId(): string | null {
  const id = (process.env.BEDROCK_MODEL_ID ?? process.env.AI_MODEL_ID ?? "").trim();
  return id || null;
}

function getClient(): BedrockRuntimeClient {
  if (!_client) {
    _client = new BedrockRuntimeClient({
      region: getBedrockRegion(),
      maxAttempts: 5,
      retryMode: "adaptive",
    });
  }
  return _client;
}

function extractUsage(usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number } | undefined): TokenUsage {
  const inputTokens = usage?.inputTokens ?? 0;
  const outputTokens = usage?.outputTokens ?? 0;
  const totalTokens = usage?.totalTokens ?? inputTokens + outputTokens;
  return { inputTokens, outputTokens, totalTokens };
}

function getToolInput(response: {
  output?: { message?: { content?: Array<{ toolUse?: { name?: string; input?: unknown }; text?: string }> } };
}, expectedToolName: string): unknown {
  const blocks = response.output?.message?.content ?? [];
  const toolBlock = blocks.find((b) => b.toolUse?.name === expectedToolName)?.toolUse;
  if (toolBlock && toolBlock.input !== undefined) {
    return toolBlock.input;
  }

  // Fallback only if model returned a single valid JSON object as text
  const textBlock = blocks.find((b) => typeof b.text === "string")?.text?.trim();
  if (textBlock) {
    const cleaned = textBlock
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
    return JSON.parse(cleaned);
  }

  throw new ModelOutputParseError(
    `Could not read structured output for this page. Please retry or check image clarity/rotation.`,
  );
}

const SYLLABUS_TOOL_NAME = "record_syllabus_page";

const SYLLABUS_TOOL: Tool = {
  toolSpec: {
    name: SYLLABUS_TOOL_NAME,
    description:
      "Record the units and topics visibly printed on this syllabus page. Never invent or guess unreadable items.",
    inputSchema: {
      json: {
        type: "object",
        properties: {
          subjectTitle: { type: ["string", "null"], maxLength: MAX_SUBJECT_TITLE_LENGTH },
          courseCode: { type: ["string", "null"], maxLength: MAX_COURSE_CODE_LENGTH },
          units: {
            type: "array",
            maxItems: 30,
            items: {
              type: "object",
              properties: {
                unitNumber: { type: "integer", minimum: 1, maximum: 30 },
                title: { type: "string", maxLength: MAX_UNIT_TITLE_LENGTH },
                topics: {
                  type: "array",
                  maxItems: 60,
                  items: {
                    type: "object",
                    properties: {
                      name: {
                        type: "string",
                        maxLength: MAX_TOPIC_LENGTH,
                        description:
                          "Short, specific topic name under 80 characters (split syllabus paragraphs into separate topics).",
                      },
                      unclear: { type: "boolean" },
                      unclearReason: { type: ["string", "null"], maxLength: MAX_REASON_LENGTH },
                    },
                    required: ["name"],
                  },
                },
              },
              required: ["unitNumber", "title", "topics"],
            },
          },
          unclearItems: {
            type: "array",
            maxItems: 50,
            items: { type: "string", maxLength: MAX_REASON_LENGTH },
          },
        },
        required: ["units"],
      },
    },
  },
};

export async function extractSyllabusFromImage(params: {
  imageBytes: Uint8Array;
  format: ImageFormat;
  pageNumber: number;
  totalPages: number;
  existingUnitsSummary?: string;
}) {
  const modelId = getConfiguredModelId();
  if (!modelId) {
    throw new Error("Bedrock model is not configured (BEDROCK_MODEL_ID / AI_MODEL_ID missing).");
  }

  const contextNote = params.existingUnitsSummary
    ? `Already extracted units from earlier pages:\n${params.existingUnitsSummary}\nOnly add units/topics visible on THIS page (use the same unitNumber if continuing a unit).`
    : "No earlier pages yet.";

  const response = await getClient().send(
    new ConverseCommand({
      modelId,
      system: [
        {
          text: [
            "You extract university exam syllabus structure from page images.",
            "STRICT RULES:",
            "- Extract ONLY theory syllabus units, titles, and meaningful exam-level topics visibly written on the page.",
            "- Aim for about 5 to 10 cohesive, exam-level topics per unit — merge related fragments and sub-items with their parent context (for example: 'Three-level architecture and mappings', 'Data independence', 'Data models', 'ER model and constraints').",
            "- NEVER output vague standalone topic names like 'Overview', 'Levels', 'Importance', 'Introduction', 'Basics', 'Types', 'Features', 'Concepts', 'Applications', 'Examples', 'Need', or 'Summary'. Combine them with the actual subject term they describe, or omit if they carry no exam topic.",
            "- Each topic name MUST be under 80 characters. NEVER dump an entire unit paragraph into one topic name.",
            "- EXCLUDE guest lecture rows, industry talks, seminar rows, lab experiments, practical lists, assignments, textbooks, reference books, course outcomes, assessment/grading rubrics, and administrative details — even if they share a page with theory units.",
            "- If this page contains ONLY lab experiments, assignments, guest lectures, textbooks, references, assessment/grading rubrics, or administrative details (no theory syllabus units/topics), return an empty units array and empty unclearItems array. Do NOT flag non-syllabus pages as unclear.",
            "- Extract courseCode only if visibly printed on the syllabus; otherwise null.",
            "- Unit titles must be concise (under 120 characters).",
            "- If a unit continues from an earlier page without repeating its header, use the matching unitNumber from the context provided.",
            "- NEVER guess or invent missing text, unit numbers, or topics.",
            "- If a theory syllabus line is genuinely blurry, cut off, or ambiguous, mark unclear: true with a brief unclearReason and also list it in unclearItems.",
            "- Return results using the record_syllabus_page tool.",
          ].join("\n"),
        },
      ],
      messages: [
        {
          role: "user",
          content: [
            {
              image: {
                format: params.format,
                source: { bytes: params.imageBytes },
              },
            },
            {
              text: `Syllabus page ${params.pageNumber} of ${params.totalPages}.\n${contextNote}\nExtract all syllabus units and topics shown on this page.`,
            },
          ],
        },
      ],
      inferenceConfig: {
        maxTokens: 8192,
        temperature: 0,
      },
      toolConfig: {
        tools: [SYLLABUS_TOOL],
        toolChoice: { tool: { name: SYLLABUS_TOOL_NAME } },
      },
    }),
  );

  if (response.stopReason === "max_tokens") {
    throw new ModelOutputParseError(
      `Syllabus page ${params.pageNumber} output was cut off (MAX_TOKENS). You can skip this page and continue, or retry with a cropped/split page.`,
    );
  }

  const raw = getToolInput(response, SYLLABUS_TOOL_NAME);
  const data = normalizeSyllabusOutput(raw);

  return {
    data,
    usage: extractUsage(response.usage),
    stopReason: response.stopReason ?? null,
    modelId,
  };
}

const PAPER_TOOL_NAME = "record_paper_questions";

const PAPER_TOOL: Tool = {
  toolSpec: {
    name: PAPER_TOOL_NAME,
    description:
      "Record every exam question visibly printed on this past-paper page with marks, either/or pairing, unit, and topic. Never guess unreadable or uncertain fields.",
    inputSchema: {
      json: {
        type: "object",
        properties: {
          questions: {
            type: "array",
            maxItems: 40,
            items: {
              type: "object",
              properties: {
                questionNumber: { type: ["string", "null"], maxLength: MAX_QUESTION_NUMBER_LENGTH },
                text: { type: "string", maxLength: MAX_QUESTION_TEXT_LENGTH },
                marks: { type: ["number", "null"], minimum: 0, maximum: 200 },
                eitherOrGroup: { type: ["string", "null"], maxLength: MAX_EITHER_OR_LENGTH },
                eitherOrBranch: { type: ["string", "null"], maxLength: MAX_EITHER_OR_BRANCH_LENGTH },
                unit: { type: ["integer", "null"], minimum: 1, maximum: 30 },
                topic: {
                  type: ["string", "null"],
                  maxLength: MAX_TOPIC_LENGTH,
                  description: "Short syllabus topic name under 80 characters (null if ambiguous).",
                },
                status: { type: "string", enum: ["clear", "unclear"] },
                unclearReasons: {
                  type: "array",
                  maxItems: 10,
                  items: { type: "string", maxLength: MAX_REASON_LENGTH },
                },
                tables: {
                  type: "array",
                  maxItems: MAX_TABLES_PER_QUESTION,
                  items: {
                    type: "object",
                    properties: {
                      beforeText: { type: ["string", "null"], maxLength: 1200 },
                      headers: {
                        type: "array",
                        maxItems: MAX_TABLE_COLS,
                        items: { type: "string", maxLength: MAX_TABLE_CELL_LENGTH },
                      },
                      rows: {
                        type: "array",
                        maxItems: MAX_TABLE_ROWS,
                        items: {
                          type: "array",
                          maxItems: MAX_TABLE_COLS,
                          items: { type: "string", maxLength: MAX_TABLE_CELL_LENGTH },
                        },
                      },
                      afterText: { type: ["string", "null"], maxLength: 1200 },
                    },
                    required: ["headers", "rows"],
                  },
                },
              },
              required: ["text", "status"],
            },
          },
          pageWarnings: {
            type: "array",
            maxItems: 20,
            items: { type: "string", maxLength: MAX_REASON_LENGTH },
          },
          detectedExamType: {
            type: ["string", "null"],
            enum: ["mid-term", "term-end", null],
            description:
              "ONLY if a printed header/title on this page clearly identifies the exam type. Otherwise null.",
          },
          detectedExamHeader: {
            type: ["string", "null"],
            maxLength: MAX_EXAM_HEADER_LENGTH,
          },
          detectedCourseCode: {
            type: ["string", "null"],
            maxLength: MAX_COURSE_CODE_LENGTH,
          },
          detectedSubjectName: {
            type: ["string", "null"],
            maxLength: MAX_SUBJECT_TITLE_LENGTH,
          },
          trailingOrPending: { type: "boolean" },
          startsWithOr: { type: "boolean" },
        },
        required: ["questions"],
      },
    },
  },
};

export function formatSyllabusCompact(syllabus: Syllabus): string {
  return syllabus.units
    .map(
      (u) =>
        `Unit ${u.unitNumber} (${u.title}): ${u.topics.map((t) => t.name).join("; ")}`,
    )
    .join("\n")
    .slice(0, 6000);
}

export async function extractPaperPageFromImage(params: {
  imageBytes: Uint8Array;
  format: ImageFormat;
  paperLabel: string;
  paperType: "mid-term" | "term-end";
  pageNumber: number;
  totalPages: number;
  syllabus: Syllabus;
  previousQuestionHint?: string;
}) {
  const modelId = getConfiguredModelId();
  if (!modelId) {
    throw new Error("Bedrock model is not configured (BEDROCK_MODEL_ID / AI_MODEL_ID missing).");
  }

  const syllabusText = formatSyllabusCompact(params.syllabus);
  const prevNote = params.previousQuestionHint
    ? `Trailing question seen on the previous page (for cross-page OR/continuation context only): ${params.previousQuestionHint}`
    : "This is the first page (or no previous page context).";

  const response = await getClient().send(
    new ConverseCommand({
      modelId,
      system: [
        {
          text: [
            "You extract exam questions from a single photo or scanned page of a university past paper.",
            "STRICT ANTI-GUESSING RULES:",
            "- Extract ONLY questions visibly printed on this page.",
            "- NEVER guess marks, question numbers, either/or pairings, unit numbers, or topics.",
            "- If marks are cropped, blurry, handwritten ambiguously, or missing, set marks: null, status: 'unclear', and add a reason to unclearReasons.",
            "- If two questions or groups are joined by 'OR', give ALL of them the exact same eitherOrGroup label (e.g. 'Q3').",
            "- For grouped alternatives like Q3 (a)+(b) OR (c), put (a) and (b) on eitherOrBranch: 'A' and (c) on eitherOrBranch: 'B'. For a simple pair 1(a) OR 1(b), use 'A' and 'B'.",
            "- If 'OR' appears at the bottom of the page awaiting its alternative on the next page, set trailingOrPending: true and eitherOrBranch: 'A'. If this page starts with 'OR' continuing the previous page's trailing question, set startsWithOr: true, reuse its eitherOrGroup, and set eitherOrBranch: 'B'.",
            "- If a question appears to continue from the previous page or be cut off at the bottom (or an OR pair spans a page break), set status: 'unclear' and explain in unclearReasons.",
            "- Map unit and topic ONLY to the exact provided syllabus unit number and short topic name (under 80 characters) when clearly matched. If ambiguous or outside the syllabus, set unit and/or topic to null, status: 'unclear', and explain in unclearReasons.",
            "- Keep questionNumber and eitherOrGroup short (under 40 characters).",
            "- For detectedExamType: set 'mid-term' or 'term-end' ONLY when the printed header/title on this page clearly identifies the exam type (e.g. Mid-term, CAT-I/II, Sessional -> 'mid-term'; Term-end, FAT, TEE, End-Semester, Final Examination -> 'term-end'), and copy that short snippet into detectedExamHeader. Otherwise set both to null.",
            "- For detectedCourseCode and detectedSubjectName: extract ONLY when clearly printed in the paper header/title; otherwise null. Never guess.",
            "- If a question contains a table, extract it into tables[] with beforeText, headers, rows, and afterText in exact reading order (max 10 columns, 25 rows). Never guess a missing/unreadable cell: leave it as \"\", set status: 'unclear', and explain in unclearReasons.",
            "- Return results using the record_paper_questions tool.",
          ].join("\n"),
        },
      ],
      messages: [
        {
          role: "user",
          content: [
            {
              image: {
                format: params.format,
                source: { bytes: params.imageBytes },
              },
            },
            {
              text: [
                `Paper: ${params.paperLabel} (${params.paperType}) — page ${params.pageNumber} of ${params.totalPages}.`,
                prevNote,
                "",
                "Syllabus units and topics (match ONLY exact topic names when confident):",
                syllabusText || "(No syllabus topics provided — set unit and topic to null and mark status unclear.)",
                "",
                "Extract all questions visible on this page.",
              ].join("\n"),
            },
          ],
        },
      ],
      inferenceConfig: {
        maxTokens: 8192,
        temperature: 0,
      },
      toolConfig: {
        tools: [PAPER_TOOL],
        toolChoice: { tool: { name: PAPER_TOOL_NAME } },
      },
    }),
  );

  if (response.stopReason === "max_tokens") {
    throw new ModelOutputParseError(
      `Page ${params.pageNumber} output was cut off (MAX_TOKENS). You can skip this page and continue, or retry with a clearer/cropped photo.`,
    );
  }

  const raw = getToolInput(response, PAPER_TOOL_NAME);
  const data = normalizePaperPageOutput(raw);

  return {
    data,
    usage: extractUsage(response.usage),
    stopReason: response.stopReason ?? null,
    modelId,
  };
}

const TAG_QUESTIONS_TOOL_NAME = "record_question_tags";

const TAG_QUESTIONS_TOOL: Tool = {
  toolSpec: {
    name: TAG_QUESTIONS_TOOL_NAME,
    description:
      "Map extracted exam questions to exact units and topics from the supplied syllabus. Never guess ambiguous items.",
    inputSchema: {
      json: {
        type: "object",
        properties: {
          tags: {
            type: "array",
            maxItems: 25,
            items: {
              type: "object",
              properties: {
                id: { type: "string", maxLength: 120 },
                unit: { type: ["integer", "null"], minimum: 1, maximum: 30 },
                topic: { type: ["string", "null"], maxLength: MAX_TOPIC_LENGTH },
                reason: { type: ["string", "null"], maxLength: MAX_REASON_LENGTH },
              },
              required: ["id"],
            },
          },
        },
        required: ["tags"],
      },
    },
  },
};

export async function tagQuestionsFromSyllabus(params: {
  questions: Array<{ id: string; text: string }>;
  syllabus: Syllabus;
}) {
  const modelId = getConfiguredModelId();
  if (!modelId) {
    throw new Error("Bedrock model is not configured (BEDROCK_MODEL_ID / AI_MODEL_ID missing).");
  }
  const syllabusText = formatSyllabusCompact(params.syllabus);
  const questionsBlock = params.questions
    .map((q) => `- id: ${JSON.stringify(q.id)} | question: ${JSON.stringify(q.text.slice(0, 800))}`)
    .join("\n");
  const allowedIds = new Set(params.questions.map((q) => q.id));

  const response = await getClient().send(
    new ConverseCommand({
      modelId,
      system: [
        {
          text: [
            "You map extracted university exam questions to a provided syllabus.",
            "STRICT ANTI-GUESSING RULES:",
            "- Return one entry in tags for every input question id, using the exact id string.",
            "- Match unit and topic ONLY to the exact provided syllabus unit number and short topic name when clearly matched.",
            "- If a question is ambiguous or outside the syllabus, set unit and/or topic to null and add a brief reason.",
            "- Never invent unit numbers or topic names.",
            "- Return results using the record_question_tags tool.",
          ].join("\n"),
        },
      ],
      messages: [
        {
          role: "user",
          content: [
            {
              text: [
                "Syllabus units and topics (match ONLY exact topic names when confident):",
                syllabusText,
                "",
                "Questions to tag:",
                questionsBlock,
              ].join("\n"),
            },
          ],
        },
      ],
      inferenceConfig: {
        maxTokens: 4096,
        temperature: 0,
      },
      toolConfig: {
        tools: [TAG_QUESTIONS_TOOL],
        toolChoice: { tool: { name: TAG_QUESTIONS_TOOL_NAME } },
      },
    }),
  );

  if (response.stopReason === "max_tokens") {
    throw new ModelOutputParseError("Topic tagging output was cut off (MAX_TOKENS). Please retry.");
  }

  const raw = getToolInput(response, TAG_QUESTIONS_TOOL_NAME);
  const tags = normalizeQuestionTagsOutput(raw, allowedIds);

  return {
    data: { tags },
    usage: extractUsage(response.usage),
    stopReason: response.stopReason ?? null,
    modelId,
  };
}
