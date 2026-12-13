import { useEffect, useRef, useState } from "react";
import { ActionIcon, Button, Group, Modal, Popover, Stack, Text, VisuallyHidden } from "@mantine/core";
import { useClipboard } from "@mantine/hooks";
import { ArrowUpRight, Check, Copy, DownloadSimple, Eye, Globe, Paperclip, TrayArrowDown } from "@phosphor-icons/react";
import { VoiceInput } from "../studio/VoiceInput";
import { formatShortcut } from "../shortcuts";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { MarkdownView } from "./MarkdownView";

export function DesktopLink() {
  return (
    <a className="desktop-link" href="https://github.com/akenoowww/uya/releases/latest" target="_blank" rel="noopener noreferrer">
      Скачать Uya <ArrowUpRight size={14} aria-hidden="true" />
    </a>
  );
}

export function BrowserGuide() {
  return (
    <Popover width="min(310px, 90vw)" position="bottom-end" shadow="md" withArrow>
      <Popover.Target>
        <button type="button" className="browser-guide" aria-label="О режиме черновиков">
          <Globe size={16} /><span>В браузере</span>
        </button>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="xs">
          <Text fw={600} size="sm">Режим черновиков</Text>
          <Text size="sm">Соберите запрос из шаблона и текстовых файлов, затем скопируйте его или скачайте файл Markdown.</Text>
          <Text size="sm" c="dimmed">Черновики хранятся в памяти этой вкладки до её обновления или закрытия. Для работы с проектами и моделями откройте Uya на компьютере.</Text>
          <DesktopLink />
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

function downloadDraft(text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.download = "uya-draft.md";
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function BrowserDraftBar() {
  const { attachNativeFiles } = useWorkbench();
  const draft = useWorkbenchState((state) => state.composer);
  const count = useWorkbenchState((state) => Object.keys(state.agentDrafts).length);
  const previousCount = useRef(count);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const added = count > previousCount.current;
    previousCount.current = count;
    setSaved(added);
    if (!added) return;
    const timer = setTimeout(() => setSaved(false), 2400);
    return () => clearTimeout(timer);
  }, [count]);
  const clipboard = useClipboard({ timeout: 1700 });
  const [preview, setPreview] = useState(false);
  const empty = !draft.trim();
  return <>
    <div className="unified-composer-bar draft-bar">
      <div className="composer-choices">
        <button type="button" className="composer-select-trigger" onClick={() => void attachNativeFiles()}
          aria-label="Вставить текст из файла" title="Добавить текст или код из файла в черновик">
          <Paperclip size={17} /><span className="draft-button-label">Добавить файл</span>
        </button>
        <button type="button" className="composer-select-trigger" disabled={empty} onClick={() => setPreview(true)}
          aria-label="Предпросмотр Markdown" title="Предпросмотр Markdown и экспорт">
          <Eye size={17} /><span className="draft-button-label">Просмотр</span>
        </button>
      </div>
      <div className="composer-actions">
        <VoiceInput />
        <ActionIcon size={30} disabled={empty} onClick={() => clipboard.copy(draft)} aria-label="Скопировать текст" title="Скопировать текст">
          {clipboard.copied ? <Check size={17} color="var(--uya-positive)" /> : <Copy size={17} />}
        </ActionIcon>
        <Button type="submit" className="draft-store" color="brand" disabled={empty}
          title={`Сохранить до обновления вкладки и открыть новый черновик (${formatShortcut("save-draft")})`} aria-label="Сохранить черновик">
          {saved && empty ? <Check size={17} weight="bold" /> : <TrayArrowDown size={17} weight="bold" />}
          <span className="draft-save-label">{saved && empty ? "Сохранено" : "Сохранить"}</span>
        </Button>
      </div>
    </div>
    <VisuallyHidden role="status">{saved && empty && "Черновик сохранён до обновления вкладки"}</VisuallyHidden>
    <Modal opened={preview} onClose={() => setPreview(false)} title="Предпросмотр Markdown" size="42rem"
      closeButtonProps={{ "aria-label": "Закрыть предпросмотр" }}>
      <div className="draft-preview"><MarkdownView text={draft} /></div>
      <Group justify="flex-end" gap="xs" pt="md">
        <Button variant="default" leftSection={<DownloadSimple size={16} />} onClick={() => downloadDraft(draft)}>
          Скачать .md
        </Button>
        <Button leftSection={clipboard.copied ? <Check size={16} /> : <Copy size={16} />} onClick={() => clipboard.copy(draft)}>
          {clipboard.copied ? "Скопировано" : "Скопировать"}
        </Button>
      </Group>
      {clipboard.error && <Text size="xs" c="red" role="alert">Буфер обмена недоступен. Скачайте файл или скопируйте текст вручную.</Text>}
    </Modal>
    {!preview && clipboard.error && <Text size="xs" c="red" role="alert">Буфер обмена недоступен. Скопируйте текст вручную.</Text>}
  </>;
}
