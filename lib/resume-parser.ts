/** Parse resume files (txt, pdf, docx) into plain text for interview context. */

export const RESUME_MAX_CHARS = 6000;

const ALLOWED_EXTENSIONS = new Set(["txt", "pdf", "docx"]);

function truncateWithMeta(
  text: string,
  stoppedEarly = false,
): {
  text: string;
  truncated: boolean;
  originalLength: number;
} {
  if (text.length <= RESUME_MAX_CHARS && !stoppedEarly) {
    return { text, truncated: false, originalLength: text.length };
  }
  return {
    text: text.slice(0, RESUME_MAX_CHARS),
    truncated: true,
    originalLength: text.length,
  };
}

function extensionOf(file: File): string {
  const fromName = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (fromName && ALLOWED_EXTENSIONS.has(fromName)) return fromName;
  const mime = file.type.toLowerCase();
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

async function parseTxt(file: File) {
  return truncateWithMeta(await file.text());
}

async function parsePdf(file: File) {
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
      if (totalChars >= RESUME_MAX_CHARS) {
        if (i < doc.numPages) stoppedEarly = true;
        break;
      }
    }
    return truncateWithMeta(pages.join("\n\n"), stoppedEarly);
  } finally {
    void loadingTask.destroy().catch(() => {});
  }
}

async function parseDocx(file: File) {
  const mammoth = await import("mammoth");
  const buffer = await file.arrayBuffer();
  const result = await mammoth.extractRawText({ arrayBuffer: buffer });
  return truncateWithMeta(result.value);
}

export interface ParseResumeResult {
  text: string;
  fileName: string;
  truncated: boolean;
  originalLength: number;
}

export async function parseResumeFile(file: File): Promise<ParseResumeResult> {
  const ext = extensionOf(file);
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error("Unsupported file type. Use .txt, .pdf, or .docx.");
  }

  let parsed: { text: string; truncated: boolean; originalLength: number };
  switch (ext) {
    case "txt":
      parsed = await parseTxt(file);
      break;
    case "pdf":
      parsed = await parsePdf(file);
      break;
    case "docx":
      parsed = await parseDocx(file);
      break;
    default:
      throw new Error("Unsupported file type. Use .txt, .pdf, or .docx.");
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
