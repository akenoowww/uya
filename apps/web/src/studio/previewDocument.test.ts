import { expect, test } from "bun:test";
import { allowsPreviewSelector, allowsPreviewStyle } from "./previewDocument";

test("preview CSS permits presentation while preventing resource loads and injected declarations", () => {
  expect(allowsPreviewStyle("grid-template-columns", "repeat(3, 1fr)")).toBeTrue();
  expect(allowsPreviewStyle("background", "linear-gradient(110deg, red, var(--end))")).toBeTrue();
  expect(allowsPreviewStyle("--end", "rgb(1, 2, 3)")).toBeTrue();
  for (const value of [
    "url(https://example.org)", "uRL(/asset)", "-webkit-image-set('a' 1x)", "image-set('x' 1x)",
    "image('x')", "paint(example)", "var(--photo, url(x))", "u\\72l(x)", "u/**/rl(x)",
    "red;} :host { display:block", "expression(alert(1))", "attr(src url)",
  ]) {
    expect(allowsPreviewStyle("background", value)).toBeFalse();
    expect(allowsPreviewStyle("--photo", value)).toBeFalse();
  }
  expect(allowsPreviewStyle("animation", "infinite")).toBeFalse();
  expect(allowsPreviewStyle("pointer-events", "none")).toBeFalse();
});

test("preview selectors stay within the isolated tree", () => {
  expect(allowsPreviewSelector(":root")).toBeTrue();
  expect(allowsPreviewSelector("button > span.icon")).toBeTrue();
  for (const selector of [":host", ":HOST(.header)", ":host-context(main)", ":is(:host, .x)", "::slotted(*)", ":\\68ost", "*:has(*)"]) {
    expect(allowsPreviewSelector(selector)).toBeFalse();
  }
});
