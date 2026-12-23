/**
 * A model's reply as formatted text.
 *
 * Raw HTML is never rendered (react-markdown's default). Images are shown as
 * links: loading one would let a reply send data out through its address.
 */

import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const COMPONENTS: Components = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
  img: ({ src, alt }) => (
    <a href={typeof src === "string" ? src : undefined} target="_blank" rel="noopener noreferrer">
      {alt || "Image"}
    </a>
  ),
  table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
};

export function Markdown({ text }: { text: string }) {
  return (
    <div className="reply">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>{text}</ReactMarkdown>
    </div>
  );
}
