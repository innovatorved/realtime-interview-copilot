"use client";

import { memo, useMemo } from "react";
import ReactMarkdown, { type Options } from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { splitMarkdownBlocks } from "@/lib/markdown-blocks";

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

type SafeMarkdownProps = Omit<
  Options,
  "remarkPlugins" | "rehypePlugins" | "urlTransform"
> & {
  children: string;
};

const REMARK_PLUGINS: Options["remarkPlugins"] = [remarkGfm];
const REHYPE_PLUGINS: Options["rehypePlugins"] = [[rehypeSanitize, schema]];

type MarkdownBlockProps = Omit<SafeMarkdownProps, "children"> & {
  content: string;
};

const MarkdownBlock = memo(function MarkdownBlock({
  content,
  ...rest
}: MarkdownBlockProps) {
  return (
    <ReactMarkdown
      {...rest}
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
