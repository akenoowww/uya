// Monaco reads its localized messages once during module initialization.
import "monaco-editor/esm/nls.messages.ru.js";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";
import JsonWorker from "monaco-editor/esm/vs/language/json/json.worker.js?worker";
import CssWorker from "monaco-editor/esm/vs/language/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/esm/vs/language/html/html.worker.js?worker";
import TypeScriptWorker from "monaco-editor/esm/vs/language/typescript/ts.worker.js?worker";
import { monacoThemeName, paletteForScheme, resolveColorScheme, subscribeColorScheme } from "./theme";
import type { ResolvedColorScheme } from "./theme";

const workerTypes = new Map([
  ["json", JsonWorker],
  ["css", CssWorker],
  ["scss", CssWorker],
  ["less", CssWorker],
  ["html", HtmlWorker],
  ["handlebars", HtmlWorker],
  ["razor", HtmlWorker],
  ["typescript", TypeScriptWorker],
  ["javascript", TypeScriptWorker],
]);

self.MonacoEnvironment = {
  getWorker(_id, label) {
    const WorkerType = workerTypes.get(label) ?? EditorWorker;
    return new WorkerType();
  },
};

function defineWorkbenchTheme(scheme: ResolvedColorScheme) {
  const p = paletteForScheme(scheme);
  monaco.editor.defineTheme(monacoThemeName(scheme), {
    base: scheme === "light" ? "vs" : "vs-dark",
    inherit: true,
    rules: [],
    colors: {
      focusBorder: p.codeLineNumber,
      "editor.background": p.background,
      "editor.foreground": p.text,
      "editor.lineHighlightBackground": p.surface,
      "editorLineNumber.foreground": p.codeLineNumber,
      "editorLineNumber.activeForeground": p.accent,
      "editor.selectionBackground": p.codeSelection,
      "editor.inactiveSelectionBackground": p.codeSelectionInactive,
      "editorWidget.background": p.panel,
      "editorWidget.border": p.border,
      "editorCursor.foreground": p.accent,
    },
  });
}

defineWorkbenchTheme("dark");
defineWorkbenchTheme("light");
monaco.editor.setTheme(monacoThemeName(resolveColorScheme()));
subscribeColorScheme(({ resolved }) => {
  monaco.editor.setTheme(monacoThemeName(resolved));
});

export { monaco };
