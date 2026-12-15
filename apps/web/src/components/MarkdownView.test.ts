import { expect, test } from "bun:test";
import { MantineProvider } from "@mantine/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownView } from "./MarkdownView";

function render(text: string) {
  return renderToStaticMarkup(createElement(MantineProvider, null, createElement(MarkdownView, { text })));
}

test("a streamed fraction becomes inline math when the closing dollar arrives", () => {
  const start = "Ответ: $\\frac{5}";
  expect(render(start)).toContain(start);
  const html = render(start + "{14}$.");
  expect(html).toContain("<mfrac><mn>5</mn><mn>14</mn></mfrac>");
  expect(html).toContain('class="mfrac"');
  expect(html).not.toContain('class="katex-display"');
  expect(html).not.toContain("$\\frac");
});

test("double dollars render display math on one line or across lines", () => {
  for (const text of ["$$x^2$$", "$$\nx^2\n$$"]) {
    const html = render(text);
    expect(html).toContain('class="katex-display"');
    expect(html).toContain("<msup>");
    expect(html).not.toContain('class="code-block"');
  }
});

test("prices, escaped dollars and code stay literal alongside math", () => {
  const html = render("Цена $5 или $10 за **набор**. Пример: `$z$`. Доля $x$. \\$y\\$\n\n```tex\n$\\frac{5}{14}$\n```");
  expect(html).toContain("Цена $5 или $10 за <strong>набор</strong>");
  expect(html).toContain("<mi>x</mi>");
  expect(html).toContain("$y$");
  expect(html).toContain("$z$</code>");
  expect(html).toContain('class="code-block"');
  expect(html).toContain("$\\frac{5}{14}$");
  expect(html.match(/class="katex"/g)).toHaveLength(1);
});

test("invalid or untrusted TeX cannot break the next formula or insert active content", () => {
  const html = render("$\\frac{5}$ и $\\href{https://example.org}{link}$ и $\\includegraphics{image.png}$ и $x$");
  expect(html).toContain('class="katex-error"');
  expect(html).toContain("<mi>x</mi>");
  expect(html).not.toContain("href=");
  expect(html).not.toContain("<img");
});
