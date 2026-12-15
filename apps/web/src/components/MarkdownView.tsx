import { createContext, isValidElement, memo, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { ActionIcon, Button, Group, Popover, useMantineColorScheme } from "@mantine/core";
import { useClipboard } from "@mantine/hooks";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeKatex from "rehype-katex";
import { remarkChatMath } from "../remarkChatMath";
import "katex/dist/katex.min.css";
import { ArrowSquareOut, Check, Copy, GitDiff, TerminalWindow, TextAlignLeft } from "@phosphor-icons/react";
import { highlightCode } from "../codeHighlight";
import { extractTargetPath, isShellLanguage, isUnifiedDiff, parseMultiFileUnifiedDiff } from "../patchApply";
import type { MultiFilePatchEntry } from "../patchApply";
import { useWorkbenchState } from "../workbenchContext";
import { ProjectFilePicker } from "./QuickOpenModal";
import { HintTooltip } from "./Tooltip";

export interface ApplyPreviewRequest {
  code: string;
  language?: string;
  suggestedPath?: string;
  multiFiles?: MultiFilePatchEntry[];
}

const FILE_REF_PATTERN = /^([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+\.[A-Za-z0-9]+)(?::(\d+))?$/;

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children);
  return "";
}

function isSafeHttpUrl(href: string | undefined): href is string {
  if (!href) return false;
  try {
    const parsed = new URL(href);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function CodeComparison({ request, preview }: { request: ApplyPreviewRequest; preview: (value: ApplyPreviewRequest) => void }) {
  const root = useWorkbenchState((state) => state.workspace?.path);
  const rpc = useWorkbenchState((state) => state.bridge?.rpc);
  const active = useWorkbenchState((state) => state.uiMode === "classic" ? state.dock.filePath
    : state.rightPanelOpen && state.rightPanelView === "file" ? state.inspectorFilePath : undefined);
  const [opened, setOpened] = useState(false);
  if (!root || !rpc) return null;
  if (request.suggestedPath) {
    return <HintTooltip label={request.multiFiles ? "Сравнить файлы патча с проектом" : "Сравнить с " + request.suggestedPath}>
      <Button size="compact-xs" variant="subtle" color="brand" leftSection={<GitDiff size={13} />}
        onClick={() => preview(request)} aria-label="Просмотреть изменения перед применением">
        Сравнить
      </Button>
    </HintTooltip>;
  }
  return <Popover opened={opened} onChange={setOpened} position="bottom-end" width={380}
    offset={6} withinPortal returnFocus trapFocus middlewares={{ shift: { padding: 10 }, flip: { padding: 10 },
      size: { padding: 10, apply({ availableHeight, elements }) {
        elements.floating.style.setProperty("--file-list-height", Math.max(0, availableHeight - 78) + "px");
      } } }}>
    <Popover.Target>
      <HintTooltip label="Выбрать файл проекта для сравнения">
        <Button size="compact-xs" variant="subtle" color="brand" leftSection={<GitDiff size={13} />}
          onClick={() => setOpened(!opened)} aria-label="Сравнить с файлом проекта">
          Сравнить с…
        </Button>
      </HintTooltip>
    </Popover.Target>
    <Popover.Dropdown p="xs" className="compare-file-picker" aria-label="Файл для сравнения">
      {opened && <ProjectFilePicker key={root} root={root} rpc={rpc} activePath={active ?? undefined}
        placeholder="Выберите файл для сравнения…" onOpenFile={(path) => {
          setOpened(false);
          preview({ ...request, suggestedPath: path });
        }} />}
    </Popover.Dropdown>
  </Popover>;
}

function CodeBlock({
  children,
  onPreviewDiff,
  onRunCommand,
}: {
  children?: ReactNode;
  onPreviewDiff?: (request: ApplyPreviewRequest) => void;
  onRunCommand?: (command: string) => void;
}) {
  const clipboard = useClipboard({ timeout: 1600 });
  const child = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children : null;
  const language = /language-([^\s]+)/.exec(child?.props.className ?? "")?.[1];
  const rawCode = extractText(child ? child.props.children : children).replace(/\n$/, "");
  const { colorScheme } = useMantineColorScheme();
  const [wrap, setWrap] = useState(false);
  const [highlighted, setHighlighted] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setHighlighted(null);
    void highlightCode(rawCode, language).then((html) => {
      if (active && html) setHighlighted(html);
    });
    return () => { active = false; };
  }, [language, rawCode, colorScheme]);

  const shellBlock = isShellLanguage(language);
  const multiFiles = !shellBlock && isUnifiedDiff(language, rawCode) ? parseMultiFileUnifiedDiff(rawCode) : [];
  const suggestedPath = multiFiles[0]?.path ?? extractTargetPath(language, rawCode);

  if (language === "uya-action") {
    return null;
  }

  return (
    <div className="code-block" data-wrap={wrap}>
      <div className="code-block-header">
        <span className="code-block-lang" title={suggestedPath}>
          {multiFiles.length > 1
            ? `${language ?? "diff"} · файлов ${multiFiles.length}`
            : suggestedPath
              ? `${language ?? "код"} · ${suggestedPath}`
              : language ?? "код"}
        </span>
        <Group gap={4} justify="flex-end" style={{ minWidth: 0, marginInlineStart: "auto" }}>
          <HintTooltip label={wrap ? "Отключить перенос строк" : "Переносить длинные строки"}>
            <ActionIcon size="sm" variant="subtle" color="gray" aria-label="Перенос строк" aria-pressed={wrap}
              onClick={() => setWrap(!wrap)}><TextAlignLeft size={14} /></ActionIcon>
          </HintTooltip>
          {shellBlock && onRunCommand && rawCode.trim().length > 0 && (
            <Button
              size="compact-xs"
              variant="subtle"
              color="teal"
              leftSection={<TerminalWindow size={12} weight="duotone" />}
              onClick={() => onRunCommand(rawCode.trim())}
              aria-label="Запустить команду в терминале"
            >
              Запустить
            </Button>
          )}
          {!shellBlock && onPreviewDiff && rawCode.trim().length > 0 && (
            <CodeComparison preview={onPreviewDiff} request={{
              code: rawCode, language, suggestedPath,
              ...(multiFiles.length > 1 ? { multiFiles } : {}),
            }} />
          )}
          <Button
            size="compact-xs"
            variant="subtle"
            color={clipboard.copied ? "teal" : "gray"}
            leftSection={clipboard.copied ? <Check size={12} weight="bold" /> : <Copy size={12} />}
            onClick={() => clipboard.copy(rawCode)}
            aria-label="Копировать код"
          >
            {clipboard.copied ? "Скопировано" : "Копировать"}
          </Button>
        </Group>
      </div>
      {highlighted ? (
        <pre className="code-block-highlighted"><code dangerouslySetInnerHTML={{ __html: highlighted }} /></pre>
      ) : (
        <pre>{children}</pre>
      )}
    </div>
  );
}

interface MarkdownActions {
  onOpenUrl?: (url: string) => void;
  onOpenFile?: (path: string, line?: number) => void;
  onPreviewDiff?: (request: ApplyPreviewRequest) => void;
  onRunCommand?: (command: string) => void;
}

const Actions = createContext<MarkdownActions>({});

// Keep component types stable during streaming, palette changes and timer ticks.
// Recreating the renderers would close an open picker and reset wrapping on every render.
const renderers: Components = {
  a: function MarkdownLink({ href, children }) {
    const { onOpenUrl } = useContext(Actions);
    if (!isSafeHttpUrl(href) || !onOpenUrl) return <span className="markdown-link">{children}</span>;
    return <button type="button" className="markdown-link-btn" title={href} onClick={() => onOpenUrl(href)}>
      <span>{children}</span>
      <ArrowSquareOut size={11} aria-hidden="true" />
    </button>;
  },
  code: function MarkdownCode({ className, children }) {
    const { onOpenFile } = useContext(Actions);
    const fileRef = !className && onOpenFile ? FILE_REF_PATTERN.exec(extractText(children).trim()) : null;
    if (fileRef?.[1] && !fileRef[1].startsWith("http")) {
      const filePath = fileRef[1];
      const line = fileRef[2] ? Number(fileRef[2]) : undefined;
      return <button type="button" className="markdown-file-ref"
        title={`Открыть ${filePath}${line ? ` (строка ${line})` : ""}`}
        onClick={() => onOpenFile?.(filePath, line)}>
        <code>{children}</code>
      </button>;
    }
    return <code className={className}>{children}</code>;
  },
  pre: function MarkdownPre({ children }) {
    const { onPreviewDiff, onRunCommand } = useContext(Actions);
    return <CodeBlock onPreviewDiff={onPreviewDiff} onRunCommand={onRunCommand}>{children}</CodeBlock>;
  },
};

const MessageBody = memo(function MessageBody({ text }: { text: string }) {
  return <Markdown
    remarkPlugins={[remarkGfm, remarkChatMath]}
    rehypePlugins={[[rehypeKatex, { trust: false, maxSize: 10, strict: "ignore" }]]}
    skipHtml disallowedElements={["img"]} components={renderers}
  >
    {text}
  </Markdown>;
});

export function MarkdownView({ text, ...actions }: { text: string } & MarkdownActions) {
  return (
    <div className="markdown">
      <Actions.Provider value={actions}><MessageBody text={text} /></Actions.Provider>
    </div>
  );
}
