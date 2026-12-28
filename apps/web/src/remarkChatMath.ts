import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import type {} from "remark-parse";
import type { Processor } from "unified";

export function remarkChatMath(this: Processor) {
  const syntax = math();
  const inline = syntax.text?.["$".charCodeAt(0)];
  if (inline && !Array.isArray(inline)) {
    // A price must not consume the next opening dollar or part of a code span.
    // Reject the match here so Markdown can still parse what follows the price.
    const tokenize = inline.tokenize;
    inline.tokenize = function (effects, ok, nok) {
      const start = this.now();
      return tokenize.call(this, effects, (next) => {
        const raw = this.sliceSerialize({ start, end: this.now() });
        if (!raw.startsWith("$$")) {
          const beforeNumber = next !== null && next >= 48 && next <= 57;
          const unevenPadding = /^\$\s/.test(raw) !== /\s\$$/.test(raw);
          if (beforeNumber || unevenPadding || raw.includes("`")) return nok(next);
        }
        return ok(next);
      }, nok);
    };
  }

  // The Markdown math extension treats single-line $$…$$ as inline math.
  const mdast = mathFromMarkdown();
  const exit = mdast.exit!.mathText;
  mdast.exit!.mathText = function (token) {
    exit.call(this, token);
    if (!this.sliceSerialize(token).startsWith("$$")) return;
    const parent = this.stack.at(-1);
    const node = parent && "children" in parent ? parent.children.at(-1) : undefined;
    if (node?.type === "inlineMath" && node.data) {
      node.data.hProperties = { className: ["math-display"] };
    }
  };

  const data = this.data();
  (data.micromarkExtensions ??= []).push(syntax);
  (data.fromMarkdownExtensions ??= []).push(mdast);
}
