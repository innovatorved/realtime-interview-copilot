/** Parse resume and supporting document files (txt, md, pdf, docx) into plain text for interview context. */

import { MAX_SUPPORTING_DOC_CHARS } from "@/lib/types";

export const RESUME_MAX_CHARS = 6000;
export const SUPPORTING_DOC_MAX_CHARS = MAX_SUPPORTING_DOC_CHARS;

const RESUME_ALLOWED_EXTENSIONS = new Set(["txt", "pdf", "docx"]);
const SUPPORTING_DOC_ALLOWED_EXTENSIONS = new Set(["txt", "md", "pdf", "docx"]);

function truncateWithMeta(
  text: string,
  maxChars: number,
  stoppedEarly = false,
): {
  text: string;
  truncated: boolean;
  originalLength: number;
} {
  if (text.length <= maxChars && !stoppedEarly) {
    return { text, truncated: false, originalLength: text.length };
  }
  return {
    text: text.slice(0, maxChars),
    truncated: true,
    originalLength: text.length,
  };
}

function extensionOf(file: File, allowedExtensions: Set<string>): string {
  const fromName = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (fromName && allowedExtensions.has(fromName)) return fromName;
  const mime = file.type.toLowerCase();
  if (
    (mime === "text/markdown" || mime === "text/x-markdown") &&
    allowedExtensions.has("md")
  ) {
    return "md";
  }
  if (mime === "text/plain") return "txt";
  if (mime === "application/pdf") return "pdf";
  if (
    mime ===
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return "docx";
  }
  return fromName;
}

async function parseTextFile(file: File, maxChars: number) {
  return truncateWithMeta(await file.text(), maxChars);
}

async function parsePdf(file: File, maxChars: number) {
  const pdfjs = await import("pdfjs-dist");
  if (typeof window !== "undefined") {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url,
    ).toString();
  }
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: buffer });
  try {
    const doc = await loadingTask.promise;
    const pages: string[] = [];
    let totalChars = 0;
    let stoppedEarly = false;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ");
      if (text.trim()) {
        pages.push(text);
        totalChars += text.length + 2;
      }
      if (totalChars >= maxChars) {
        if (i < doc.numPages) stoppedEarly = true;
        break;
      }
    }
    return truncateWithMeta(pages.join("\n\n"), maxChars, stoppedEarly);
  } finally {
    void loadingTask.destroy().catch(() => {});
  }
}

async function parseDocx(file: File, maxChars: number) {
  const mammoth = await import("mammoth");
  const buffer = await file.arrayBuffer();
  const result = await mammoth.extractRawText({ arrayBuffer: buffer });
  return truncateWithMeta(result.value, maxChars);
}

export interface ParseResumeResult {
  text: string;
  fileName: string;
  truncated: boolean;
  originalLength: number;
}

async function parseDocumentFile(
  file: File,
  options: {
    allowedExtensions: Set<string>;
    maxChars: number;
    unsupportedMessage: string;
  },
): Promise<ParseResumeResult> {
  const ext = extensionOf(file, options.allowedExtensions);
  if (!options.allowedExtensions.has(ext)) {
    throw new Error(options.unsupportedMessage);
  }

  let parsed: { text: string; truncated: boolean; originalLength: number };
  switch (ext) {
    case "txt":
    case "md":
      parsed = await parseTextFile(file, options.maxChars);
      break;
    case "pdf":
      parsed = await parsePdf(file, options.maxChars);
      break;
    case "docx":
      parsed = await parseDocx(file, options.maxChars);
      break;
    default:
      throw new Error(options.unsupportedMessage);
  }

  if (!parsed.text.trim()) {
    throw new Error("Could not extract text from that file.");
  }

  return {
    text: parsed.text,
    fileName: file.name,
    truncated: parsed.truncated,
    originalLength: parsed.originalLength,
  };
}

export async function parseResumeFile(file: File): Promise<ParseResumeResult> {
  return parseDocumentFile(file, {
    allowedExtensions: RESUME_ALLOWED_EXTENSIONS,
    maxChars: RESUME_MAX_CHARS,
    unsupportedMessage: "Unsupported file type. Use .txt, .pdf, or .docx.",
  });
}

export async function parseSupportingDocumentFile(
  file: File,
  options?: { maxChars?: number },
): Promise<ParseResumeResult> {
  const maxChars = Math.max(
    1,
    Math.min(
      SUPPORTING_DOC_MAX_CHARS,
      options?.maxChars ?? SUPPORTING_DOC_MAX_CHARS,
    ),
  );
  return parseDocumentFile(file, {
    allowedExtensions: SUPPORTING_DOC_ALLOWED_EXTENSIONS,
    maxChars,
    unsupportedMessage: "Unsupported file type. Use .txt, .md, .pdf, or .docx.",
  });
}
