import type { InspectorPreview } from "@ide/protocol";

// Only freshly created presentation elements enter the shadow tree. No custom
// elements, navigation, names, event attributes, frames, media loads or forms.
const tags = new Set((
  "address article aside blockquote br caption code dd div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 " +
  "header hr i img kbd li main mark nav ol p pre q s section small span strong sub sup table tbody td tfoot th " +
  "thead time tr u ul a abbr b button label input textarea"
).split(" "));
const attrs = ["class", "id", "alt", "aria-label", "placeholder", "colspan", "rowspan", "width", "height"];
const properties = /^(?:--[\w-]+|(?:align|background|border|box|color|column|display|flex|font|gap|grid|height|inset|justify|letter|line|list|margin|max|min|object|opacity|overflow|padding|place|position|row|text|transform|vertical|white|width|word|z-index|top|bottom|left|right|aspect-ratio)(?:-[a-z-]+)?)$/;
const forbidden = /[\\{};<>@]|\/\*|url\s*\(|image\s*\(|image-set|cross-fade|paint\s*\(|attr\s*\(|expression|anchor\s*\(|element\s*\(/i;

export function allowsPreviewStyle(key: string, value: string) {
  return properties.test(key) && value.length <= 512 && !forbidden.test(value);
}

export function allowsPreviewSelector(selector: string) {
  return selector.length < 256 && !/[:](?:host|has|slotted|part)|[\\{}<@]/i.test(selector);
}

function declarations(input: CSSStyleDeclaration) {
  const safe: string[] = [];
  for (let n = 0; n < Math.min(input.length, 100); n++) {
    const key = input.item(n);
    const value = input.getPropertyValue(key);
    if (!allowsPreviewStyle(key, value)) continue;
    safe.push(key + ":" + value + (input.getPropertyPriority(key) ? "!important" : ""));
  }
  return safe.join(";");
}

function sheetText(text: string, width: number) {
  if (!text || typeof CSSStyleSheet === "undefined" || !CSSStyleSheet.prototype.replaceSync) return "";
  const parsed = new CSSStyleSheet();
  parsed.replaceSync(text);
  const rules: string[] = [];
  function add(rule: CSSRule) {
    if (rule instanceof CSSMediaRule) {
      const match = /^\(\s*(min|max)-width:\s*(\d+)px\s*\)$/.exec(rule.conditionText);
      if (match && (match[1] === "min" ? width >= +match[2] : width <= +match[2])) {
        for (const inner of Array.from(rule.cssRules)) if (inner instanceof CSSStyleRule) add(inner);
      }
    } else if (rule instanceof CSSStyleRule) {
      const selector = rule.selectorText;
      if (rules.length < 1000 && allowsPreviewSelector(selector)) {
        rules.push(selector.replaceAll(":root", "html") + "{" + declarations(rule.style) + "}");
      }
    }
  }
  for (const rule of Array.from(parsed.cssRules)) add(rule);
  return rules.join("\n");
}

export interface ElementSnapshot {
  selector: string;
  html: string;
  styles: string;
  size: string;
  screenshot: () => Promise<File>;
}

function capture(target: HTMLElement, page: HTMLElement, css: string): ElementSnapshot {
  const parts: string[] = [];
  for (let el: HTMLElement | null = target; el && el !== page; el = el.parentElement) {
    if (el.id) {
      parts.unshift("#" + CSS.escape(el.id));
      break;
    }
    let part = el.localName;
    if (el.classList.length) part += "." + CSS.escape(el.classList[0]);
    if (el.parentElement && el.parentElement.children.length > 1) {
      part += ":nth-child(" + (Array.from(el.parentElement.children).indexOf(el) + 1) + ")";
    }
    parts.unshift(part);
  }
  const rect = target.getBoundingClientRect();
  const width = Math.ceil(rect.width);
  const height = Math.ceil(rect.height);
  const html = target.outerHTML.replace(/ tabindex="-1"/g, "").replace(/ src="data:[^"]*"/g, "").slice(0, 6000);
  const computed = getComputedStyle(target);
  const keys = ["display", "position", "color", "background-color", "font", "line-height", "padding", "margin", "border", "border-radius", "gap", "box-shadow"];
  const styles = keys.map((key) => [key, computed.getPropertyValue(key)]).filter(([, value]) => value && value !== "none")
    .map(([key, value]) => key + ": " + value.slice(0, 256) + ";").join("\n");
  return {
    selector: parts.join(" > ").slice(0, 512), html, styles, size: width + " × " + height,
    async screenshot() {
      if (!target.isConnected || !width || !height) throw new Error("Недоступный элемент");
      const scale = Math.min(1, 1440 / width, 1200 / height);
      const root = page.getBoundingClientRect();
      const bounds = target.getBoundingClientRect();
      // Serialize the sanitized, non-interactive tree only. Never capture the desktop.
      const xml = new XMLSerializer();
      const wrapper = document.createElement("div");
      wrapper.style.cssText = "color: black; font: 16px serif; background: white";
      const style = document.createElement("style");
      style.textContent = css;
      wrapper.append(style, page.cloneNode(true));
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height +
        '"><foreignObject x="' + (root.left - bounds.left) + '" y="' + (root.top - bounds.top) +
        '" width="' + root.width + '" height="' + Math.max(root.height, page.scrollHeight) + '">' +
        xml.serializeToString(wrapper) + "</foreignObject></svg>";
      if (svg.length > 3 * 1024 * 1024 || width > 16384 || height > 16384) throw new Error("Слишком большой снимок");
      const image = new Image();
      image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(width * scale);
      canvas.height = Math.ceil(height * scale);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Нет доступа к изображению");
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Не удалось сохранить снимок");
      return new File([blob], "element.png", { type: "image/png" });
    },
  };
}

export function mountPreview(host: HTMLElement, data: InspectorPreview, onPick: (snapshot: ElementSnapshot) => void) {
  // A template's content stays in an inert document. Do not adopt its nodes.
  const source = document.createElement("template");
  source.innerHTML = data.html;
  const shadow = host.attachShadow({ mode: "closed" });
  const page = document.createElement("html");
  const body = document.createElement("body");
  const css: string[] = [];
  let count = 0;
  const images = new Map(data.images.map((img) => [img.src, img.data]));
  const sheets = new Map(data.styles.map((s) => [s.href, s.css]));
  let remaining = 512 * 1024;
  // Repeated references share one RPC asset but each is serialized for a snapshot.
  let imageBudget = 1536 * 1024;
  function copy(src: Node, parent: HTMLElement, depth: number) {
    if (depth > 40 || ++count > 3000) return;
    if (src.nodeType === Node.TEXT_NODE) {
      parent.append(document.createTextNode(src.textContent ?? ""));
      return;
    }
    if (!(src instanceof HTMLElement)) return;
    const tag = src.localName;
    if (tag === "style" || tag === "link") {
      const text = tag === "style" ? src.textContent : sheets.get(src.getAttribute("href") ?? "");
      if (text && remaining >= text.length) {
        remaining -= text.length;
        css.push(sheetText(text, host.clientWidth));
      }
      return;
    }
    if (!tags.has(tag)) return;
    const el = document.createElement(tag);
    for (const attr of attrs) {
      const value = src.getAttribute(attr);
      if (value !== null && value.length <= 512) el.setAttribute(attr, value);
    }
    if (tag === "img") {
      const data = images.get(src.getAttribute("src") ?? "");
      if (data && imageBudget >= data.length && /^data:image\/(?:png|jpeg|gif|webp);base64,/.test(data)) {
        imageBudget -= data.length;
        el.setAttribute("src", data);
      }
    }
    if (tag === "input" || tag === "textarea") {
      el.setAttribute("readonly", "");
      el.setAttribute("autocomplete", "off");
    }
    if (tag === "button") el.setAttribute("type", "button");
    if (src.hasAttribute("style")) el.style.cssText = declarations(src.style);
    parent.append(el);
    for (const child of src.childNodes) {
      if (count >= 3000) break;
      copy(child, el, depth + 1);
    }
  }
  for (const child of source.content.childNodes) {
    if (count >= 3000) break;
    copy(child, body, 0);
  }
  const style = document.createElement("style");
  const sheet = css.join("\n");
  style.textContent = sheet + "\n*{cursor:crosshair!important;user-select:none!important} [data-uya-pick]{outline:2px solid #3178f6!important;outline-offset:-2px!important}";
  page.append(body);
  shadow.append(style, page);
  host.tabIndex = 0;
  host.setAttribute("role", "group");
  host.setAttribute("aria-label", "Выбор элемента страницы");
  host.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown Enter");
  const items = Array.from(body.querySelectorAll<HTMLElement>("*"));
  let current = -1;
  // Provide a single tab stop even when the page contains many controls.
  for (const item of items) if (item.tabIndex >= 0) item.tabIndex = -1;
  let highlight: HTMLElement | null = null;
  host.addEventListener("keydown", (event) => {
    if (!["ArrowUp", "ArrowDown", "Home", "End", "Enter"].includes(event.key) || !items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const last = items.length - 1;
    if (event.key === "Enter" && highlight) {
      highlight.removeAttribute("data-uya-pick");
      onPick(capture(highlight, page, sheet));
      return;
    }
    const step = event.key === "ArrowUp" || event.key === "End" ? -1 : 1;
    if (event.key === "Home" || event.key === "End" || current < 0) current = step < 0 ? 0 : last;
    for (let tries = 0; tries < items.length; tries++) {
      current = (current + step + items.length) % items.length;
      const item = items[current];
      if (!item.getClientRects().length) continue;
      highlight?.removeAttribute("data-uya-pick");
      highlight = item;
      highlight.setAttribute("data-uya-pick", "");
      highlight.scrollIntoView({ block: "nearest", inline: "nearest" });
      break;
    }
  });
  host.addEventListener("blur", () => highlight?.removeAttribute("data-uya-pick"));
  page.addEventListener("pointerover", (event) => {
    highlight?.removeAttribute("data-uya-pick");
    highlight = event.target instanceof HTMLElement ? event.target : null;
    highlight?.setAttribute("data-uya-pick", "");
  });
  page.addEventListener("pointerleave", () => highlight?.removeAttribute("data-uya-pick"));
  page.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!(event.target instanceof HTMLElement)) return;
    highlight?.removeAttribute("data-uya-pick");
    onPick(capture(event.target, page, sheet));
  });
  page.addEventListener("mousedown", (event) => event.preventDefault());
  return !!body.innerText.trim() || !!body.querySelector("img[src],input,button,textarea") || body.offsetHeight > 16;
}
