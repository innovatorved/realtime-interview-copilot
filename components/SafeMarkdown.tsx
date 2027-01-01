"use client";

import { Check, Copy } from "lucide-react";
import {
  type ComponentPropsWithoutRef,
  isValidElement,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import ReactMarkdown, {
  type Components,
  type ExtraProps,
  type Options,
} from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import { copyToClipboard } from "@/lib/browser-utils";
import { splitMarkdownBlocks } from "@/lib/markdown-blocks";
import { cn } from "@/lib/utils";

// Tightened schema: disallow raw HTML, images (we don't need them in AI
// responses), and scheme-unsafe URLs. Keeps the common GFM output.
const schema = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter((t) => t !== "img"),
  protocols: {
    ...defaultSchema.protocols,
    href: ["http", "https", "mailto"],
    src: ["http", "https"],
  },
};

function safeUrlTransform(url: string): string {
  const trimmed = (url ?? "").trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    (lower.startsWith("data:") && !lower.startsWith("data:image/"))
  ) {
    return "";
  }
  return trimmed;
}

const LANGUAGE_CLASS_RE = /\blanguage-([^\s]+)/i;
const HLJS_CLASS_RE = /\bhljs\b/;

function extractTextContent(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractTextContent).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractTextContent(node.props.children);
  }
  return "";
}

function extractCodeInfo(children: ReactNode): {
  language: string | null;
  codeText: string;
} {
  const child = Array.isArray(children)
    ? children.find((item) => isValidElement(item))
    : children;

  let language: string | null = null;
  if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
    const className =
      typeof child.props.className === "string" ? child.props.className : "";
    const match = LANGUAGE_CLASS_RE.exec(className);
    if (match?.[1] && HLJS_CLASS_RE.test(className)) {
      language = match[1].toLowerCase();
    }
  }

  const rawText = extractTextContent(children);
  return {
    language,
    codeText: rawText.endsWith("\n") ? rawText.slice(0, -1) : rawText,
  };
}

function CodeBlock({
  children,
  className,
  node: _node,
  ...preProps
}: ComponentPropsWithoutRef<"pre"> & ExtraProps) {
  const announce = useLiveAnnouncement();
  const [copied, setCopied] = useState(false);
  const { language, codeText } = useMemo(
    () => extractCodeInfo(children),
    [children],
  );

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCopy = useCallback(() => {
    if (!codeText) return;
    void copyToClipboard(codeText).then((ok) => {
      if (ok) {
        setCopied(true);
        announce("Code copied to clipboard");
      }
    });
  }, [announce, codeText]);

  const badgeLabel = language ?? "code";

  return (
    <div className="not-prose my-3 overflow-hidden rounded-lg border border-border-subtle bg-surface-inset">
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle bg-surface-raised px-3 py-1.5">
        <span className="select-none font-mono text-[11px] font-medium lowercase text-text-secondary">
          {badgeLabel}
        </span>
        <button
          type="button"
          data-clickable
          onClick={handleCopy}
          disabled={!codeText}
          title="Copy code"
          aria-label={
            copied
              ? "Code copied to clipboard"
              : language
                ? `Copy ${language} code`
                : "Copy code"
          }
          className="inline-flex min-h-6 min-w-6 cursor-pointer items-center gap-1 rounded border border-border-subtle bg-surface-base/80 px-2 py-0.5 font-mono text-[11px] font-medium text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          {copied ? (
            <Check
              className="h-3 w-3 shrink-0 text-accent-text"
              aria-hidden="true"
            />
          ) : (
            <Copy className="h-3 w-3 shrink-0" aria-hidden="true" />
          )}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre
        {...preProps}
        className={cn(
          "custom-scrollbar m-0 overflow-x-auto bg-transparent p-3.5 font-mono text-[12.5px] leading-relaxed text-text-primary",
          className,
        )}
      >
        {children}
      </pre>
    </div>
  );
}

const DEFAULT_COMPONENTS: Components = {
  pre: CodeBlock,
};

type SafeMarkdownProps = Omit<
  Options,
  "remarkPlugins" | "rehypePlugins" | "urlTransform"
> & {
  children: string;
};

const REMARK_PLUGINS: Options["remarkPlugins"] = [remarkGfm];
const REHYPE_PLUGINS: Options["rehypePlugins"] = [
  [rehypeSanitize, schema],
  [rehypeHighlight, { ignoreMissing: true, detect: false }],
];

type MarkdownBlockProps = Omit<SafeMarkdownProps, "children"> & {
  content: string;
};

const MarkdownBlock = memo(function MarkdownBlock({
  content,
  components,
  ...rest
}: MarkdownBlockProps) {
  const mergedComponents = useMemo(
    () =>
      components
        ? { ...DEFAULT_COMPONENTS, ...components }
        : DEFAULT_COMPONENTS,
    [components],
  );

  return (
    <ReactMarkdown
      {...rest}
      components={mergedComponents}
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS}
      urlTransform={safeUrlTransform}
    >
      {content}
    </ReactMarkdown>
  );
});

const SafeMarkdown = memo(function SafeMarkdown({
  children,
  ...rest
}: SafeMarkdownProps) {
  const blocks = useMemo(() => splitMarkdownBlocks(children), [children]);

  if (blocks.length === 0) {
    return null;
  }

  return (
    <>
      {blocks.map((block, index) => (
        <MarkdownBlock key={index} content={block} {...rest} />
      ))}
    </>
  );
});

export default SafeMarkdown;
