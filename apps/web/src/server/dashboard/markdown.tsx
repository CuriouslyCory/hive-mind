import type { ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { ScrollRegion } from "../../components/dashboard/scroll-region";

export const ALLOWED_LINK_PROTOCOLS = ["http:", "https:", "mailto:"] as const;

export function safeLinkUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return "";
  }
  return (ALLOWED_LINK_PROTOCOLS as readonly string[]).includes(url.protocol) ? url.href : "";
}

const schema = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter((name) => name !== "img"),
  protocols: { href: ALLOWED_LINK_PROTOCOLS.map((protocol) => protocol.slice(0, -1)) },
};

interface HastNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  value?: string;
}

function imagesAsText() {
  const visit = (node: HastNode) => {
    if (!node.children) return;
    node.children = node.children.map((child) => {
      if (child.type === "element" && child.tagName === "img") {
        const alt = child.properties?.alt;
        return {
          type: "text",
          value: typeof alt === "string" && alt.length > 0 ? `[image: ${alt}]` : "[image]",
        };
      }
      visit(child);
      return child;
    });
  };
  return (tree: HastNode) => visit(tree);
}

type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;
const HEADING_TAGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

function headingComponents(offset: number): Components {
  const components: Components = {};
  HEADING_TAGS.forEach((tag, index) => {
    const level = Math.min(index + 1 + offset, 6) as HeadingLevel;
    const Tag = HEADING_TAGS[level - 1] ?? "h6";
    components[tag] = ({ children }) => <Tag>{children}</Tag>;
  });
  return components;
}

const baseComponents: Components = {
  a: ({ href, children }) =>
    href ? (
      <a href={href} rel="noopener noreferrer nofollow">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  pre: ({ children }) => (
    <ScrollRegion label="Code block" className="markdown-scroll">
      <pre>{children}</pre>
    </ScrollRegion>
  ),
  table: ({ children }) => (
    <ScrollRegion label="Table" className="markdown-scroll">
      <table>{children}</table>
    </ScrollRegion>
  ),
  input: ({ type, checked }) =>
    type === "checkbox" ? (
      <>
        <span className="task-check" aria-hidden="true">
          {checked ? "☑" : "☐"}
        </span>
        <span className="hm-sr-only">{checked ? "Done:" : "Not done:"}</span>
      </>
    ) : null,
};

export interface SafeMarkdownProps {
  source: string;
  headingOffset?: number;
}

export function SafeMarkdown({ source, headingOffset = 2 }: SafeMarkdownProps): ReactNode {
  return (
    <div className="markdown">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[imagesAsText, [rehypeSanitize, schema]]}
        urlTransform={safeLinkUrl}
        components={{ ...headingComponents(headingOffset), ...baseComponents }}
      >
        {source}
      </Markdown>
    </div>
  );
}
