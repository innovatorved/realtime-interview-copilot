/**
 * Deterministic client-side STT vocabulary extractor and provider formatters.
 *
 * Extracts high-signal technical terms, acronyms, camelCase identifiers,
 * product/company names, and domain phrases from the active interview profile
 * without any LLM call, strips PII/secrets and stop words, and formats bounded
 * vocabulary hints for Deepgram (`keyterm` / `keywords`) and OpenAI (`prompt`).
 */

export const MAX_STT_VOCABULARY_TERMS = 50;
export const MAX_STT_TERM_LENGTH = 48;
export const MAX_OPENAI_STT_PROMPT_LENGTH = 500;
export const MAX_DEEPGRAM_QUERY_LENGTH = 1800;

export interface VocabularyProfileInput {
  company?: string | null;
  interviewNotes?: string | null;
  jobDescription?: string | null;
  resumeText?: string | null;
}

export interface ResolveSttVocabularyOptions {
  customVocabulary?: string[] | null;
  autoExtractVocabulary?: boolean;
  profile?: VocabularyProfileInput | null;
  maxTerms?: number;
}

// Common English words and resume/job-description boilerplate that should never
// be boosted as custom STT keyterms.
const STOP_WORDS = new Set([
  "a",
  "about",
  "above",
  "across",
  "after",
  "again",
  "against",
  "all",
  "also",
  "am",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "because",
  "been",
  "before",
  "being",
  "below",
  "between",
  "both",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "doing",
  "done",
  "down",
  "during",
  "each",
  "either",
  "else",
  "etc",
  "even",
  "ever",
  "every",
  "few",
  "for",
  "from",
  "further",
  "get",
  "gets",
  "getting",
  "got",
  "had",
  "has",
  "have",
  "having",
  "he",
  "her",
  "here",
  "hers",
  "herself",
  "him",
  "himself",
  "his",
  "how",
  "however",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "itself",
  "just",
  "keep",
  "know",
  "less",
  "let",
  "like",
  "likely",
  "made",
  "make",
  "many",
  "may",
  "me",
  "might",
  "more",
  "most",
  "much",
  "must",
  "my",
  "myself",
  "need",
  "neither",
  "new",
  "next",
  "no",
  "nor",
  "not",
  "now",
  "of",
  "off",
  "often",
  "on",
  "once",
  "one",
  "only",
  "or",
  "other",
  "our",
  "ours",
  "ourselves",
  "out",
  "over",
  "own",
  "per",
  "please",
  "plus",
  "put",
  "rather",
  "really",
  "same",
  "see",
  "several",
  "she",
  "should",
  "since",
  "so",
  "some",
  "still",
  "such",
  "take",
  "than",
  "that",
  "the",
  "their",
  "theirs",
  "them",
  "themselves",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "to",
  "too",
  "under",
  "until",
  "up",
  "upon",
  "us",
  "use",
  "used",
  "using",
  "very",
  "via",
  "want",
  "was",
  "way",
  "we",
  "well",
  "were",
  "what",
  "when",
  "where",
  "whether",
  "which",
  "while",
  "who",
  "whom",
  "why",
  "will",
  "with",
  "within",
  "without",
  "would",
  "yes",
  "yet",
  "you",
  "your",
  "yours",
  "yourself",
  // Common resume / job description headings & generic terms
  "about",
  "ability",
  "across",
  "additional",
  "agile",
  "application",
  "applications",
  "apply",
  "architecture",
  "area",
  "areas",
  "around",
  "available",
  "bachelor",
  "background",
  "based",
  "benefits",
  "best",
  "bonus",
  "build",
  "building",
  "built",
  "business",
  "candidate",
  "candidates",
  "career",
  "certifications",
  "challenges",
  "code",
  "collaborate",
  "collaboration",
  "communication",
  "company",
  "compensation",
  "complex",
  "computer",
  "contact",
  "core",
  "cover",
  "create",
  "created",
  "cross",
  "culture",
  "current",
  "customer",
  "customers",
  "daily",
  "data",
  "date",
  "degree",
  "deliver",
  "delivered",
  "delivery",
  "department",
  "description",
  "design",
  "designed",
  "develop",
  "developed",
  "developer",
  "development",
  "discuss",
  "discussed",
  "discussing",
  "diverse",
  "driven",
  "duties",
  "education",
  "email",
  "employee",
  "employees",
  "employment",
  "end",
  "engineer",
  "engineering",
  "engineers",
  "ensure",
  "environment",
  "equal",
  "equity",
  "essential",
  "excellent",
  "experience",
  "experienced",
  "expertise",
  "explain",
  "explained",
  "fast",
  "feature",
  "features",
  "field",
  "focus",
  "focused",
  "full",
  "full-time",
  "functional",
  "future",
  "general",
  "global",
  "goal",
  "goals",
  "good",
  "great",
  "group",
  "growth",
  "hands",
  "help",
  "high",
  "hiring",
  "history",
  "hybrid",
  "ideal",
  "impact",
  "implement",
  "implementation",
  "improve",
  "including",
  "individual",
  "industry",
  "information",
  "infrastructure",
  "innovation",
  "internal",
  "interview",
  "interviewer",
  "interviews",
  "january",
  "february",
  "march",
  "april",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "jan",
  "feb",
  "mar",
  "apr",
  "jun",
  "jul",
  "aug",
  "sep",
  "sept",
  "oct",
  "nov",
  "dec",
  "job",
  "join",
  "key",
  "knowledge",
  "languages",
  "large",
  "lead",
  "leader",
  "leadership",
  "leading",
  "learn",
  "learning",
  "level",
  "life",
  "location",
  "looking",
  "maintain",
  "manage",
  "management",
  "manager",
  "master",
  "member",
  "members",
  "mentoring",
  "minimum",
  "mission",
  "mobile",
  "modern",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "month",
  "months",
  "multiple",
  "name",
  "needs",
  "notes",
  "objective",
  "office",
  "online",
  "onsite",
  "open",
  "operations",
  "opportunity",
  "organization",
  "overview",
  "ownership",
  "part",
  "partner",
  "partners",
  "passion",
  "people",
  "performance",
  "person",
  "personal",
  "phone",
  "platform",
  "platforms",
  "position",
  "practice",
  "practices",
  "preferred",
  "present",
  "principal",
  "problem",
  "problems",
  "process",
  "processes",
  "product",
  "production",
  "products",
  "professional",
  "profile",
  "program",
  "programming",
  "project",
  "projects",
  "proven",
  "provide",
  "qualifications",
  "quality",
  "questions",
  "range",
  "real",
  "related",
  "reliable",
  "remote",
  "report",
  "required",
  "requirements",
  "research",
  "responsibilities",
  "responsibility",
  "results",
  "resume",
  "review",
  "role",
  "roles",
  "round",
  "salary",
  "scale",
  "scalable",
  "science",
  "security",
  "seeking",
  "senior",
  "service",
  "services",
  "set",
  "share",
  "skill",
  "skills",
  "software",
  "solution",
  "solutions",
  "solving",
  "staff",
  "stage",
  "stakeholders",
  "standard",
  "standards",
  "start",
  "state",
  "status",
  "strategy",
  "strong",
  "student",
  "success",
  "summary",
  "support",
  "system",
  "systems",
  "task",
  "tasks",
  "team",
  "teams",
  "tech",
  "technical",
  "technologies",
  "technology",
  "test",
  "testing",
  "time",
  "title",
  "today",
  "tools",
  "top",
  "track",
  "training",
  "type",
  "understanding",
  "united",
  "university",
  "update",
  "user",
  "users",
  "value",
  "values",
  "various",
  "version",
  "vision",
  "web",
  "website",
  "week",
  "weeks",
  "what",
  "who",
  "work",
  "worked",
  "working",
  "world",
  "write",
  "writing",
  "written",
  "year",
  "years",
]);

const SHORT_TECH_WHITELIST = new Set([
  "go",
  "c#",
  "c++",
  "f#",
  "r",
  "ai",
  "ml",
  "db",
  "io",
  "ip",
  "os",
  "qa",
  "ui",
  "ux",
  "s3",
  "k8s",
  "ci",
  "cd",
  "js",
  "ts",
  "py",
  "rb",
  "rs",
  "vm",
  "ci/cd",
]);

// Patterns for PII, URLs, and API keys/secrets that must never leak to STT.
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]+/g;
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const URL_RE = /\b(?:https?:\/\/|wss?:\/\/|www\.)[^\s<>"')]+/gi;
const PHONE_RE =
  /(?:^|[\s(,;:])(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{3,4}[\s.-]\d{3,4}(?:\s*(?:ext\.?|x)\s*\d{1,5})?(?=$|[\s),;:.!?])/gi;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const SECRET_TOKEN_RE =
  /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{12,}|pk_(?:live|test)_[A-Za-z0-9_-]{12,}|rk_(?:live|test)_[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*)?|[a-f0-9]{32,})\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;

const SINGLE_TERM_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SINGLE_TERM_URL_RE = /^(?:https?:\/\/|wss?:\/\/|www\.)/i;
const SINGLE_TERM_PHONE_RE = /^\+?\d[\d\s().-]{6,}\d$/;
const SINGLE_TERM_SECRET_RE =
  /^(?:sk-[A-Za-z0-9_-]{12,}|pk_(?:live|test)_[A-Za-z0-9_-]{12,}|rk_(?:live|test)_[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.|[a-f0-9]{32,})$/i;

const LEADING_TRIM_RE = /^[\s"'`“”‘’([{<:;,.!?*•·–—-]+/;
const TRAILING_TRIM_RE = /[\s"'`“”‘’)\]}>:;,.!?*•·–—-]+$/;

/**
 * Remove emails, phone numbers, URLs, SSNs, API keys, and control characters
 * from free-form profile text before candidate term extraction.
 */
export function stripSensitiveContent(text: string): string {
  return text
    .replace(CONTROL_CHARS_RE, " ")
    .replace(BEARER_RE, " ")
    .replace(EMAIL_RE, " ")
    .replace(URL_RE, " ")
    .replace(SSN_RE, " ")
    .replace(SECRET_TOKEN_RE, " ")
    .replace(PHONE_RE, " ");
}

function looksLikeSecretOrPii(term: string): boolean {
  if (SINGLE_TERM_EMAIL_RE.test(term)) return true;
  if (SINGLE_TERM_URL_RE.test(term)) return true;
  if (SINGLE_TERM_PHONE_RE.test(term)) return true;
  if (SINGLE_TERM_SECRET_RE.test(term)) return true;
  const digits = term.replace(/\D/g, "");
  if (digits.length >= 7 && digits.length / term.length > 0.6) return true;
  return false;
}

/**
 * Sanitize a single candidate or manual vocabulary term.
 * Returns `null` if the term is empty, sensitive (PII/secret), pure numbers,
 * or a common stop word.
 */
export function sanitizeVocabularyTerm(
  raw: string,
  options?: { allowStopWords?: boolean },
): string | null {
  if (typeof raw !== "string") return null;
  let cleaned = raw.replace(CONTROL_CHARS_RE, " ").replace(/\s+/g, " ").trim();

  // Preserve leading dot for `.NET` / `.js` style tokens, and trailing `+`/`#` for `C++`/`C#`.
  if (!/^\.[A-Za-z]/.test(cleaned)) {
    cleaned = cleaned.replace(LEADING_TRIM_RE, "");
  }
  if (!/[+#]$/.test(cleaned)) {
    cleaned = cleaned.replace(TRAILING_TRIM_RE, "");
  }
  cleaned = cleaned.trim();

  if (!cleaned) return null;
  if (cleaned.length > MAX_STT_TERM_LENGTH) {
    cleaned = cleaned.slice(0, MAX_STT_TERM_LENGTH).trim();
  }
  if (!cleaned) return null;

  // Must contain at least one letter.
  if (!/[A-Za-z]/.test(cleaned)) return null;

  if (looksLikeSecretOrPii(cleaned)) return null;

  const lower = cleaned.toLowerCase();
  if (cleaned.length < 2 && !SHORT_TECH_WHITELIST.has(lower)) {
    return null;
  }

  if (!options?.allowStopWords && STOP_WORDS.has(lower)) {
    return null;
  }

  return cleaned;
}

/**
 * Deduplicate (case-insensitively), sanitize, and cap a list of terms.
 */
export function normalizeVocabularyTerms(
  terms: Iterable<string>,
  maxTerms = MAX_STT_VOCABULARY_TERMS,
): string[] {
  const limit = Math.max(0, Math.min(maxTerms, MAX_STT_VOCABULARY_TERMS));
  if (limit === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of terms) {
    const clean = sanitizeVocabularyTerm(raw);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

function isCamelOrMixedCase(token: string): boolean {
  // e.g. gRPC, GraphQL, PostgreSQL, TypeScript, iOS, macOS, PyTorch, OpenTelemetry
  return (
    /[a-z][A-Z]/.test(token) ||
    /^[A-Z]{2,}[a-z]+[A-Z]/.test(token) ||
    /^[a-z]+[A-Z][A-Za-z0-9]*$/.test(token)
  );
}

function isUppercaseAcronym(token: string): boolean {
  // e.g. AWS, SQL, RBAC, OIDC, CI/CD, K8S, GRPC, HTTP/2
  if (token.length < 2 || token.length > 10) return false;
  if (!/^[A-Z0-9][A-Z0-9/+.-]*$/.test(token)) return false;
  const letters = token.replace(/[^A-Z]/g, "");
  return letters.length >= 2;
}

function isTechSymbolToken(token: string): boolean {
  // e.g. Node.js, Next.js, C++, C#, .NET, OAuth2, k8s, S3, EC2, Vue.js, HTTP/2
  return (
    /^(?:[A-Za-z][A-Za-z0-9]*(?:\.(?:js|ts|py|go|rs|net|io|ai))|\.[A-Z][A-Za-z0-9]+|[A-Za-z][A-Za-z0-9]*[+#]{1,2}|[A-Za-z]{1,6}\d+[A-Za-z0-9]*|[A-Za-z]{2,6}\/[A-Za-z0-9]{1,6})$/i.test(
      token,
    ) && /[A-Za-z]/.test(token)
  );
}

function isCapitalizedWord(token: string): boolean {
  return /^[A-Z][a-z][A-Za-z0-9'-]{1,}$/.test(token);
}

function casingSpecificityScore(term: string): number {
  let score = 0;
  if (isCamelOrMixedCase(term)) score += 4;
  if (isTechSymbolToken(term)) score += 3;
  if (isUppercaseAcronym(term)) score += 2;
  if (/[A-Z]/.test(term)) score += 1;
  return score;
}

interface CandidateEntry {
  term: string;
  score: number;
  count: number;
  firstOrder: number;
  sources: Set<string>;
}

function addCandidate(
  map: Map<string, CandidateEntry>,
  raw: string,
  baseWeight: number,
  source: string,
  orderRef: { next: number },
): void {
  const clean = sanitizeVocabularyTerm(raw);
  if (!clean) return;
  const key = clean.toLowerCase();

  // Reject multi-word phrases where every word is a stop word.
  if (clean.includes(" ")) {
    const words = clean.split(" ");
    if (words.length > 3) return;
    if (words.every((w) => STOP_WORDS.has(w.toLowerCase()))) return;
  }

  const existing = map.get(key);
  if (existing) {
    existing.count += 1;
    // Diminishing returns for repeated mentions, bonus for cross-source corroboration.
    const repeatBoost = existing.count <= 4 ? baseWeight * 0.35 : 0;
    const crossSourceBoost = existing.sources.has(source) ? 0 : 3;
    existing.sources.add(source);
    existing.score += repeatBoost + crossSourceBoost;
    if (casingSpecificityScore(clean) > casingSpecificityScore(existing.term)) {
      existing.term = clean;
    }
    return;
  }

  map.set(key, {
    term: clean,
    score: baseWeight,
    count: 1,
    firstOrder: orderRef.next++,
    sources: new Set([source]),
  });
}

function extractCandidatesFromText(
  text: string,
  source: string,
  sourceWeight: number,
  map: Map<string, CandidateEntry>,
  orderRef: { next: number },
): void {
  const safeText = stripSensitiveContent(text);
  if (!safeText.trim()) return;

  // Split into clause/sentence segments (including commas and colons) so
  // comma-separated lists like "Idempotency, gRPC" are not merged into bigrams.
  const segments = safeText.split(/(?:[\r\n]+|[.!?,:]+\s+|[;•·|]+)/);

  for (const segment of segments) {
    const trimmed = segment.trim();
    if (!trimmed) continue;

    // Match technical tokens including C++, C#, .NET, Node.js, CI/CD, OAuth2, hyphenated identifiers.
    const rawTokens = (
      trimmed.match(
        /(?:\.[A-Za-z][A-Za-z0-9]*|[A-Za-z0-9][A-Za-z0-9_+#./'-]*)/g,
      ) ?? []
    )
      .map((t) => t.replace(/[.,;:!?]+$/, ""))
      .filter(Boolean);

    for (let i = 0; i < rawTokens.length; i++) {
      const token = rawTokens[i];
      const lower = token.toLowerCase();

      if (isCamelOrMixedCase(token)) {
        addCandidate(map, token, sourceWeight + 6, source, orderRef);
      } else if (isTechSymbolToken(token) && !STOP_WORDS.has(lower)) {
        addCandidate(map, token, sourceWeight + 5.5, source, orderRef);
      } else if (isUppercaseAcronym(token) && !STOP_WORDS.has(lower)) {
        addCandidate(map, token, sourceWeight + 5, source, orderRef);
      } else if (isCapitalizedWord(token) && !STOP_WORDS.has(lower)) {
        // Mid-sentence capitalized words are strong proper-noun/product signals;
        // sentence-initial capitalized words get a lower score so generic verbs/nouns
        // don't outrank true technical terms unless repeated.
        const positionWeight = i === 0 ? 1.5 : 3.5;
        addCandidate(
          map,
          token,
          sourceWeight + positionWeight,
          source,
          orderRef,
        );
      } else if (SHORT_TECH_WHITELIST.has(lower)) {
        addCandidate(map, token, sourceWeight + 3, source, orderRef);
      }

      // Detect 2-word capitalized technical/product phrases (e.g. "Apache Kafka",
      // "Cloudflare Workers", "Tailwind CSS", "Stripe Billing").
      if (i + 1 < rawTokens.length) {
        const next = rawTokens[i + 1];
        const tokenQualifies =
          (isCapitalizedWord(token) ||
            isCamelOrMixedCase(token) ||
            isUppercaseAcronym(token)) &&
          !STOP_WORDS.has(lower);
        const nextQualifies =
          (isCapitalizedWord(next) ||
            isCamelOrMixedCase(next) ||
            isUppercaseAcronym(next)) &&
          !STOP_WORDS.has(next.toLowerCase());
        if (tokenQualifies && nextQualifies) {
          const phrase = `${token} ${next}`;
          if (phrase.length <= MAX_STT_TERM_LENGTH) {
            addCandidate(map, phrase, sourceWeight + 4.5, source, orderRef);
          }
        }
      }
    }
  }
}

/**
 * Deterministically extract high-signal STT vocabulary terms from an active
 * interview profile (`company`, `interviewNotes`, `jobDescription`, `resumeText`).
 */
export function extractProfileVocabulary(
  profile: VocabularyProfileInput | null | undefined,
  options?: { maxTerms?: number },
): string[] {
  const limit = Math.max(
    0,
    Math.min(
      options?.maxTerms ?? MAX_STT_VOCABULARY_TERMS,
      MAX_STT_VOCABULARY_TERMS,
    ),
  );
  if (!profile || limit === 0) return [];

  const result: string[] = [];
  const seen = new Set<string>();

  // 1. Always prioritize active profile company name first.
  if (typeof profile.company === "string" && profile.company.trim()) {
    const safeCompany = stripSensitiveContent(profile.company);
    const cleanedCompany = sanitizeVocabularyTerm(safeCompany, {
      allowStopWords: false,
    });
    if (cleanedCompany) {
      seen.add(cleanedCompany.toLowerCase());
      result.push(cleanedCompany);
      if (result.length >= limit) return result;
    }
  }

  // 2. Extract and rank terms from interviewNotes > jobDescription > resumeText.
  const candidates = new Map<string, CandidateEntry>();
  const orderRef = { next: 0 };

  if (profile.interviewNotes) {
    extractCandidatesFromText(
      profile.interviewNotes,
      "notes",
      6,
      candidates,
      orderRef,
    );
  }
  if (profile.jobDescription) {
    extractCandidatesFromText(
      profile.jobDescription,
      "jd",
      4,
      candidates,
      orderRef,
    );
  }
  if (profile.resumeText) {
    extractCandidatesFromText(
      profile.resumeText,
      "resume",
      2.5,
      candidates,
      orderRef,
    );
  }

  const ranked = Array.from(candidates.values()).sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.count !== a.count) return b.count - a.count;
    return a.firstOrder - b.firstOrder;
  });

  for (const entry of ranked) {
    const key = entry.term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry.term);
    if (result.length >= limit) break;
  }

  return result;
}

/**
 * Merge manual custom vocabulary terms with auto-extracted profile terms.
 * Priority: manual terms first -> active profile company -> ranked extracted terms.
 */
export function resolveSttVocabulary({
  customVocabulary,
  autoExtractVocabulary = true,
  profile,
  maxTerms = MAX_STT_VOCABULARY_TERMS,
}: ResolveSttVocabularyOptions): string[] {
  const limit = Math.max(0, Math.min(maxTerms, MAX_STT_VOCABULARY_TERMS));
  if (limit === 0) return [];

  const manual = Array.isArray(customVocabulary)
    ? normalizeVocabularyTerms(customVocabulary, limit)
    : [];

  if (!autoExtractVocabulary || !profile || manual.length >= limit) {
    return manual.slice(0, limit);
  }

  const extracted = extractProfileVocabulary(profile, { maxTerms: limit });
  return normalizeVocabularyTerms([...manual, ...extracted], limit);
}

/**
 * Format a concise OpenAI STT prompt hint bounded to `maxLength` characters
 * (default 500) without truncating mid-term.
 */
export function formatOpenAiSttPrompt(
  terms: string[],
  maxLength = MAX_OPENAI_STT_PROMPT_LENGTH,
): string | undefined {
  const normalized = normalizeVocabularyTerms(terms);
  if (normalized.length === 0 || maxLength <= 0) return undefined;

  const prefix = "Key terms: ";
  if (prefix.length >= maxLength) return undefined;

  const included: string[] = [];
  let currentLength = prefix.length;

  for (const term of normalized) {
    const sep = included.length > 0 ? ", " : "";
    if (currentLength + sep.length + term.length > maxLength) {
      break;
    }
    included.push(term);
    currentLength += sep.length + term.length;
  }

  if (included.length === 0) return undefined;
  return `${prefix}${included.join(", ")}`;
}

/**
 * Deepgram Nova-3 uses `keyterm` query params; Nova-2 and legacy models use `keywords`.
 */
export function getDeepgramVocabularyParamName(
  model?: string,
): "keyterm" | "keywords" {
  const normalized = (model ?? "").trim().toLowerCase();
  if (
    !normalized ||
    normalized.startsWith("nova-3") ||
    normalized.includes("nova-3")
  ) {
    return "keyterm";
  }
  return "keywords";
}

/**
 * Append repeated `keyterm` (Nova-3) or `keywords` (Nova-2) query parameters
 * while keeping the serialized query string within `maxQueryLength`.
 */
export function appendDeepgramVocabularyParams(
  params: URLSearchParams,
  model: string | undefined,
  terms: string[] | undefined,
  maxQueryLength = MAX_DEEPGRAM_QUERY_LENGTH,
): void {
  if (!Array.isArray(terms) || terms.length === 0) return;
  const normalized = normalizeVocabularyTerms(terms);
  if (normalized.length === 0) return;

  const paramName = getDeepgramVocabularyParamName(model);
  let currentLength = params.toString().length;

  for (const term of normalized) {
    const encodedPair = `${paramName}=${encodeURIComponent(term)}`;
    const sepLen = currentLength > 0 ? 1 : 0;
    if (currentLength + sepLen + encodedPair.length > maxQueryLength) {
      break;
    }
    params.append(paramName, term);
    currentLength += sepLen + encodedPair.length;
  }
}
